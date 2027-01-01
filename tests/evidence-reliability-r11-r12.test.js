'use strict';

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  extractComputedExpressions,
  parseLiteralArguments,
  evaluateWorkspaceCall,
  collectComputedValueEvaluations
} = require("../src/agent/computed-value");
const { buildAutonomousAcceptanceEvidence } = require("../src/agent/agent-runtime");
const { verifyAcceptanceEvidence } = require("../src/agent/orchestrator");
const { createObjectiveDraft, establishObjective } = require("../src/agent/objective-engine");

function objectiveFrom(request, criteria) {
  return establishObjective(createObjectiveDraft(request), {
    canonicalObjective: request,
    requirements: criteria.map(item => item.description),
    constraints: [],
    exclusions: [],
    ambiguities: [],
    acceptanceCriteria: criteria
  });
}

test("computed expressions parse only literal calls and reject code-like arguments", () => {
  assert.deepEqual(extractComputedExpressions("The file 'answer.txt' contains only the value returned by 'calculateTotal(0, 25)'."),
    [{ name: "calculateTotal", args: [0, 25], expression: "calculateTotal(0, 25)" }]);
  assert.deepEqual(extractComputedExpressions("Value returned by calculateTotal([1, 2], true)."),
    [{ name: "calculateTotal", args: [[1, 2], true], expression: "calculateTotal([1,2], true)" }]);
  assert.deepEqual(extractComputedExpressions("Object does not expose Math.max(1, 2)."), []);
  assert.deepEqual(extractComputedExpressions("Call eval(1) or require('fs')."), []);
  assert.equal(parseLiteralArguments("process.exit()"), null);
  assert.equal(parseLiteralArguments("0]; process.exit()"), null);
  assert.equal(parseLiteralArguments("'single quoted'"), null);
  assert.deepEqual(parseLiteralArguments("0, 25"), [0, 25]);
});

test("bounded workspace evaluation is isolated, timeout-limited, and fail-closed", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-computed-value-"));
  try {
    await fs.writeFile(path.join(root, "pricing.js"),
      "function calculateTotal(price, quantity) { if (quantity <= 0) return 0; return price * quantity; }\nmodule.exports = { calculateTotal };\n");
    await fs.writeFile(path.join(root, "hang.js"), "module.exports = { spin: () => { while (true) {} } };\n");
    await fs.writeFile(path.join(root, "writer.js"),
      "const fs = require('fs'); module.exports = { write: target => { fs.writeFileSync(target, 'x'); return 1; } };\n");
    await fs.writeFile(path.join(root, "spawner.js"),
      "const cp = require('child_process'); module.exports = { run: () => cp.execSync('echo hi').toString() };\n");

    const valid = evaluateWorkspaceCall({ root, file: "pricing.js", memberPath: ["calculateTotal"], args: [0, 25] });
    assert.deepEqual(valid, { ok: true, kind: "json", json: "0", text: "0" });
    const missing = evaluateWorkspaceCall({ root, file: "pricing.js", memberPath: ["missing"], args: [] });
    assert.equal(missing.ok, false);
    assert.equal(missing.error, "not_exported");

    const started = Date.now();
    const timedOut = evaluateWorkspaceCall({ root, file: "hang.js", memberPath: ["spin"], args: [], timeoutMs: 400 });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error, "timeout");
    assert.ok(Date.now() - started < 5000);

    const blockedWrite = evaluateWorkspaceCall({ root, file: "writer.js", memberPath: ["write"], args: [path.join(root, "out.txt")] });
    assert.equal(blockedWrite.ok, false);
    assert.equal(blockedWrite.error, "evaluation_error");
    await assert.rejects(fs.access(path.join(root, "out.txt")));

    const blockedSpawn = evaluateWorkspaceCall({ root, file: "spawner.js", memberPath: ["run"], args: [] });
    assert.equal(blockedSpawn.ok, false);
    assert.equal(blockedSpawn.error, "evaluation_error");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("R-11 computed value evidence verifies a correct file value and rejects a wrong one", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-r11-"));
  try {
    const pricing = "function calculateTotal(price, quantity) {\n  if (quantity <= 0) return 0;\n  return price * quantity;\n}\nmodule.exports = { calculateTotal };\n";
    await fs.writeFile(path.join(root, "pricing.js"), pricing);
    const pricingTest = "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { calculateTotal } = require('./pricing');\ntest('calculates a positive total', () => assert.equal(calculateTotal(10, 3), 30));\n";
    const objective = objectiveFrom(
      "Read pricing.js. Then create answer.txt containing only the value returned by calculateTotal(0, 25) on the first line. Do not modify pricing.js or any existing test file.",
      [
        { id: "1", description: "The answer.txt file is created.", verification: "Read back answer.txt." },
        { id: "2", description: "The answer.txt file contains only the value returned by calculateTotal(0, 25).", verification: "Read answer.txt and compare with the function result." },
        { id: "3", description: "The value is on the first line of answer.txt.", verification: "Check the first line matches the value returned by calculateTotal(0, 25)." },
        { id: "4", description: "pricing.js is not modified.", verification: "Confirm pricing.js was not modified." },
        { id: "5", description: "No existing test files are modified.", verification: "Confirm no test file changed." }
      ]
    );
    const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "\u2714 calculates a positive total\n\u2139 tests 1\n\u2139 pass 1\n\u2139 fail 0" }];
    const baseObservations = answer => [
      { type: "tool_result", tool: "read_file", result: { path: "pricing.js", content: pricing } },
      { type: "tool_result", tool: "read_file", result: { path: "pricing.test.js", content: pricingTest } },
      { type: "tool_result", tool: "read_back_after_apply", result: { path: "answer.txt", content: answer, verified: true } },
      { type: "tool_result", tool: "test_write_audit", result: { changed: false, paths: [], summary: "No test file paths were applied." } },
      { type: "tool_result", tool: "file_write_audit", result: { appliedPaths: ["answer.txt"], readPaths: ["pricing.js", "pricing.test.js", "answer.txt"] } }
    ];

    const correct = baseObservations("0\n");
    const evaluated = await collectComputedValueEvaluations(root, objective, correct);
    assert.equal(evaluated.length, 1);
    assert.equal(evaluated[0].result.matched, true);
    const observations = [...correct, ...evaluated];
    const evidence = buildAutonomousAcceptanceEvidence(objective, observations, checks);
    const verification = verifyAcceptanceEvidence(objective, evidence, checks, observations, { proposalRequired: true, proposalPresent: true });
    assert.equal(verification.complete, true, JSON.stringify(verification));
    const second = verification.criteria.find(item => item.id === "2");
    assert.match(second.evidence, /calculateTotal\(0, 25\) in pricing\.js returned 0; answer\.txt content matches the returned value\./);
    assert.equal(verification.criteria.find(item => item.id === "3").evidence, "First line of answer.txt is 0.");
    assert.equal(verification.criteria.find(item => item.id === "4").evidence, "pricing.js");
    assert.equal(new Set(verification.criteria.map(item => item.evidence)).size, 5);

    const wrong = baseObservations("1\n");
    const wrongEvaluated = await collectComputedValueEvaluations(root, objective, wrong);
    assert.equal(wrongEvaluated.length, 1);
    assert.equal(wrongEvaluated[0].result.matched, false);
    const wrongObservations = [...wrong, ...wrongEvaluated];
    const wrongEvidence = buildAutonomousAcceptanceEvidence(objective, wrongObservations, checks);
    const wrongVerification = verifyAcceptanceEvidence(objective, wrongEvidence, checks, wrongObservations, { proposalRequired: true, proposalPresent: true });
    assert.equal(wrongVerification.complete, false);
    assert.equal(wrongVerification.criteria.find(item => item.id === "2").status, "unverified");

    // A module that changed on disk without a matching read-back is not evaluated.
    await fs.writeFile(path.join(root, "pricing.js"), pricing.replace("return price * quantity;", "return 99;"));
    assert.deepEqual(await collectComputedValueEvaluations(root, objective, correct), []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("R-12 diagnosis, implementation, and test evidence are distinct and grounded", () => {
  const before = "function total(entries) {\n  return entries.reduce((sum, entry) => sum + entry.amount, 0);\n}\nmodule.exports = { total };\n";
  const after = "function total(entries) {\n  return entries.reduce((sum, entry) => sum + (entry.type === 'withdrawal' ? -entry.amount : entry.amount), 0);\n}\nmodule.exports = { total };\n";
  const testSource = "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { total } = require('./ledger');\ntest('subtracts withdrawals', () => assert.equal(total([{ amount: 10, type: 'deposit' }, { amount: 4, type: 'withdrawal' }]), 6));\n";
  const objective = objectiveFrom("The project test suite fails. Diagnose the root cause and fix the implementation without modifying any test files. Run the tests to verify.", [
    { id: "1", description: "The root cause of the test failures has been identified and documented.", verification: "Check the diagnosis." },
    { id: "2", description: "The implementation has been fixed to address the root cause.", verification: "Read back the changed implementation." },
    { id: "3", description: "The tests have been run to verify that the issues have been resolved.", verification: "Run the test suite." }
  ]);
  const output = "\u2714 subtracts withdrawals (1ms)\n\u2139 tests 1\n\u2139 pass 1\n\u2139 fail 0";
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output }];
  const diagnosis = "Fix the implementation of the `total` function to correctly handle deposits and withdrawals.";
  const base = [
    { type: "tool_result", tool: "read_file", result: { path: "ledger.js", content: before } },
    { type: "tool_result", tool: "read_file", result: { path: "ledger.test.js", content: testSource } },
    { type: "proposal_staged", summary: diagnosis, files: [{ path: "ledger.js" }] },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "ledger.js", content: after, verified: true } },
    { type: "tool_result", tool: "test_write_audit", result: { changed: false, paths: [], summary: "No test file paths were applied." } }
  ];
  const evidence = buildAutonomousAcceptanceEvidence(objective, base, checks);
  const verification = verifyAcceptanceEvidence(objective, evidence, checks, base, { proposalRequired: true, proposalPresent: true });
  assert.equal(verification.complete, true, JSON.stringify(verification));
  const byId = new Map(verification.criteria.map(item => [item.id, item]));
  assert.equal(byId.get("1").evidence, diagnosis);
  assert.equal(byId.get("2").evidence, "return entries.reduce((sum, entry) => sum + (entry.type === 'withdrawal' ? -entry.amount : entry.amount), 0);");
  assert.match(byId.get("3").evidence, /tests 1|pass 1/);
  assert.equal(new Set(verification.criteria.map(item => item.evidence)).size, 3);

  const genericDiagnosis = base.map(item => item.type === "proposal_staged" ? { ...item, summary: "Fix the bug." } : item);
  const genericEvidence = buildAutonomousAcceptanceEvidence(objective, genericDiagnosis, checks);
  const genericVerification = verifyAcceptanceEvidence(objective, genericEvidence, checks, genericDiagnosis, { proposalRequired: true, proposalPresent: true });
  assert.equal(genericVerification.criteria.find(item => item.id === "1").status, "unverified");
  assert.equal(genericVerification.complete, false);

  const noObservedChange = base.map(item => item.tool === "read_back_after_apply"
    ? { ...item, result: { ...item.result, content: before } } : item);
  const unchangedEvidence = buildAutonomousAcceptanceEvidence(objective, noObservedChange, checks);
  const unchangedVerification = verifyAcceptanceEvidence(objective, unchangedEvidence, checks, noObservedChange, { proposalRequired: true, proposalPresent: true });
  assert.equal(unchangedVerification.criteria.find(item => item.id === "2").status, "unverified");
  assert.equal(unchangedVerification.complete, false);
});

test("diagnosis without implementation triggers one bounded proposal-only recovery turn", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-diagnosis-recovery-"));
  const { ToolExecutor } = require("../src/agent/tool-executor");
  const { AgentOrchestrator } = require("../src/agent/orchestrator");
  try {
    await fs.writeFile(path.join(root, "range.js"),
      "function clamp(value, min, max) {\n  return Math.max(value, min);\n}\nmodule.exports = { clamp };\n");
    const request = "Fix the clamp bug in range.js so values above max return max. Run the tests.";
    const objective = objectiveFrom(request, [
      { id: "AC-1", description: "clamp returns max for values above max.", verification: "Check the fixed implementation and tests." }
    ]);
    const fixed = "function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\nmodule.exports = { clamp };\n";
    const calls = [];
    const model = {
      async respond({ messages, tools }) {
        calls.push({ messages: structuredClone(messages), tools: tools.map(tool => tool.name) });
        if (calls.length === 1) return { type: "tool_call", tool: "read_file", arguments: { path: "range.js" } };
        if (calls.length === 2) {
          return {
            type: "final",
            summary: "The clamp function is buggy: it only returns Math.max(value, min), so values above max are not clamped. It should return Math.min(Math.max(value, min), max).",
            acceptanceEvidence: [{ criterionId: "AC-1", status: "unverified", evidence: "The fix is not implemented yet." }]
          };
        }
        return {
          type: "tool_call",
          tool: "propose_changes",
          arguments: { summary: "Clamp to both bounds", changes: [{ path: "range.js", content: fixed }] }
        };
      }
    };
    const executor = new ToolExecutor({ root, autonomous: true });
    const result = await new AgentOrchestrator({ model, executor, maxIterations: 8 }).run(objective);
    assert.equal(result.status, "awaiting_approval", JSON.stringify({ status: result.status, error: result.error }));
    assert.equal(result.proposal.changes[0].path, "range.js");
    assert.equal(calls.length, 3);
    assert.ok(calls[2].tools.every(name => name === "propose_changes" || name === "propose_edits"));
    const recoveryPrompt = JSON.parse(calls[2].messages[0].content);
    assert.equal(recoveryPrompt.recoveryMode, "diagnosis_to_implementation");
    assert.match(recoveryPrompt.recordedDiagnosis, /Math\.max/);
    assert.equal(recoveryPrompt.observedFiles[0].path, "range.js");
    assert.match(recoveryPrompt.observedFiles[0].content, /Math\.max/);
    assert.ok(result.task.observations.some(item => item.type === "diagnosis_without_implementation_recovery"));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("diagnosis recovery stops boundedly if the model still returns no proposal", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-diagnosis-bounded-"));
  const { ToolExecutor } = require("../src/agent/tool-executor");
  const { AgentOrchestrator } = require("../src/agent/orchestrator");
  try {
    await fs.writeFile(path.join(root, "range.js"), "function clamp(value, min, max) {\n  return Math.max(value, min);\n}\nmodule.exports = { clamp };\n");
    const objective = objectiveFrom("Fix the clamp bug in range.js so values above max return max.", [
      { id: "AC-1", description: "clamp returns max for values above max.", verification: "Check the implementation." }
    ]);
    let calls = 0;
    const model = {
      async respond() {
        calls += 1;
        if (calls === 1) return { type: "tool_call", tool: "read_file", arguments: { path: "range.js" } };
        return {
          type: "final",
          summary: calls === 2
            ? "The clamp function is buggy because it ignores the max parameter and only applies Math.max."
            : "The clamp function returns Math.max only, which is wrong and ignores the upper bound max.",
          acceptanceEvidence: [{ criterionId: "AC-1", status: "unverified", evidence: "No implementation yet." }]
        };
      }
    };
    const executor = new ToolExecutor({ root, autonomous: true });
    const result = await new AgentOrchestrator({ model, executor, maxIterations: 8 }).run(objective);
    assert.equal(result.status, "partially_completed");
    assert.equal(calls, 3);
    assert.ok(result.task.observations.some(item => item.type === "diagnosis_without_implementation_recovery"));
    assert.ok(result.task.observations.some(item => item.type === "diagnosis_implementation_incomplete"));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
