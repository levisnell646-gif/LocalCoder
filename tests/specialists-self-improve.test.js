const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  SpecialistCoordinator,
  SPECIALIST_ROLES,
  validateSpecialistResult,
  buildSpecialistMessages
} = require("../src/agent/specialists");
const {
  SelfImprovementEvaluator,
  analyzeSource,
  validateCandidateChanges,
  isProtectedSelfModificationPath
} = require("../src/agent/self-improvement");

test("specialist coordinator runs roles sequentially with isolated contexts and shared structured results", async () => {
  const calls = [];
  const model = {
    async chat(messages, options) {
      calls.push({ messages, options });
      const index = calls.length;
      return JSON.stringify({ summary: "Result " + index, findings: ["finding " + index], recommendation: "next step " + index, confidence: "high" });
    }
  };
  const coordinator = new SpecialistCoordinator({ model });
  const shared = await coordinator.runSequence(["architect", "programmer", "reviewer"], {
    task: "Add a safe helper.",
    input: { files: ["src/app.js"], constraint: "Do not modify tests" }
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(shared.results.map(result => result.role), ["architect", "programmer", "reviewer"]);
  assert.equal(shared.results[0].title, "Architect");
  for (const call of calls) {
    assert.equal(call.messages.length, 2, "each role gets a fresh two-message context");
    assert.equal(call.options.format.additionalProperties, false);
  }
  assert.match(calls[0].messages[0].content, /Architect specialist/);
  assert.match(calls[1].messages[0].content, /Programmer specialist/);
  assert.match(calls[1].messages[1].content, /Result 1/);
  assert.match(calls[2].messages[1].content, /Result 2/);
  assert.equal(calls[0].messages[1].content.includes("Result 1"), false);
  assert.equal(Object.keys(SPECIALIST_ROLES).includes("debugger"), true);
  assert.match(buildSpecialistMessages("debugger", { task: "x", input: { failedChecks: ["boom"] } })[0].content, /Debugger specialist/);
  assert.throws(() => validateSpecialistResult('{"summary":"x","findings":"not-array","recommendation":"y","confidence":"high"}'), /findings array/);
  assert.throws(() => validateSpecialistResult('{"summary":"x","findings":[],"recommendation":"y","confidence":"certain"}'), /confidence/);
  await assert.rejects(coordinator.runSequence(["unknown_role"], { task: "x" }), /Unknown specialist role/);
});

test("self-improvement blocks protected paths and requires isolated passing checks plus approval", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-self-improve-"));
  try {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.mkdir(path.join(root, "tests"), { recursive: true });
    await fs.mkdir(path.join(root, "src", "permissions"), { recursive: true });
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "fixture", private: true }));
    await fs.writeFile(path.join(root, "src", "app.js"), "module.exports = { value: 1 };\n");
    await fs.writeFile(path.join(root, "tests", "app.test.js"), "const test = require('node:test'); test('ok', () => {});\n");
    await fs.writeFile(path.join(root, "src", "permissions", "guard.js"), "module.exports = {};\n");

    const candidate = [{ path: "src/app.js", content: "module.exports = { value: 2 };\n" }];
    assert.equal(isProtectedSelfModificationPath("tests/app.test.js"), true);
    assert.equal(isProtectedSelfModificationPath("src/permissions/guard.js"), true);
    assert.equal(isProtectedSelfModificationPath("src/agent/app.js"), false);
    assert.throws(() => validateCandidateChanges([{ path: "../escape.js", content: "x" }]), /safe relative project path/);
    assert.throws(() => validateCandidateChanges([{ path: "tests/app.test.js", content: "x" }]), /must not modify/);
    assert.throws(() => validateCandidateChanges([{ path: "src/permissions/guard.js", content: "x" }]), /must not modify/);
    assert.throws(() => validateCandidateChanges([{ path: "scripts/benchmark-suite.js", content: "x" }]), /must not modify/);

    let evaluateInCopy = null;
    const evaluator = new SelfImprovementEvaluator({
      projectRoot: root,
      runChecks: async copyRoot => {
        evaluateInCopy = await fs.readFile(path.join(copyRoot, "src", "app.js"), "utf8");
        return [{ command: "fixture-check", passed: true, exitCode: 0, output: "ok" }];
      },
      runBenchmark: async () => ({ passed: true, score: 1 })
    });
    const evaluation = await evaluator.evaluateCandidate({ candidateChanges: candidate, baseline: { checks: [{ command: "fixture-check", passed: true }] } });
    assert.equal(evaluation.accepted, true);
    assert.equal(evaluation.isolatedCopy, true);
    assert.equal(evaluation.activeProjectModified, false);
    assert.equal(evaluation.approvalRequired, true);
    assert.match(evaluateInCopy, /value: 2/, "candidate is evaluated in the disposable copy");
    assert.match(await fs.readFile(path.join(root, "src", "app.js"), "utf8"), /value: 1/, "active installation is unchanged before approval");

    const rejectedEvaluator = new SelfImprovementEvaluator({
      projectRoot: root,
      runChecks: async () => [{ command: "fixture-check", passed: false, exitCode: 1, output: "failed" }]
    });
    const rejected = await rejectedEvaluator.evaluateCandidate({ candidateChanges: candidate });
    assert.equal(rejected.accepted, false);
    await assert.rejects(async () => evaluator.requestApproval(rejected), /passed isolated evaluation/);
    await assert.rejects(evaluator.applyToActive(rejected.evaluationId, "any-token", candidate), /human approval token/);

    const approval = evaluator.requestApproval(evaluation);
    await assert.rejects(evaluator.applyToActive(evaluation.evaluationId, "wrong-token", candidate), /human approval token/);
    await assert.rejects(evaluator.applyToActive(evaluation.evaluationId, approval.approvalToken, [{ path: "src/other.js", content: "x" }]), /do not match the files/);
    const applied = await evaluator.applyToActive(evaluation.evaluationId, approval.approvalToken, candidate);
    assert.deepEqual(applied.applied, ["src/app.js"]);
    assert.match(await fs.readFile(path.join(root, "src", "app.js"), "utf8"), /value: 2/);
    assert.equal(await fs.readFile(path.join(applied.backupDirectory, "src", "app.js"), "utf8"), "module.exports = { value: 1 };\n");
    await assert.rejects(evaluator.applyToActive(evaluation.evaluationId, approval.approvalToken, candidate), /human approval token/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("source self-analysis reports size, marker, and coverage weaknesses deterministically", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-self-analysis-"));
  try {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.mkdir(path.join(root, "tests"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "big.js"), "// TODO: split this\nfunction lonelyHelper() { return 1; }\n" + "// filler\n".repeat(850) + "module.exports = { lonelyHelper };\n");
    await fs.writeFile(path.join(root, "src", "tested.js"), "function testedFn() { return 2; }\nmodule.exports = { testedFn };\n");
    await fs.writeFile(path.join(root, "tests", "tested.test.js"), "const test = require('node:test'); test('testedFn works', () => {});\n");
    const report = await analyzeSource(root);
    assert.equal(report.sourceJsFiles, 2);
    assert.ok(report.todoCount >= 1);
    assert.ok(report.largestFiles[0].lines > 800);
    assert.ok(report.weaknesses.some(item => item.kind === "large-file" && item.path === "src/big.js"));
    assert.ok(report.weaknesses.some(item => item.kind === "unfinished-marker" && item.path === "src/big.js"));
    assert.ok(report.weaknesses.some(item => item.kind === "unmentioned-function" && item.detail.includes("lonelyHelper")));
    assert.equal(report.weaknesses.some(item => item.detail.includes("testedFn")), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
