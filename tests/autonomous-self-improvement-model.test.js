const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("path");
const os = require("os");
const {
  AutonomousSelfImprovementLoop,
  generateCandidateFromWeakness,
  isImprovementCandidatePath,
  buildCandidatePrompt,
  extractCandidateFromModel
} = require("../src/agent/autonomous-self-improvement");
const { SelfImprovementEvaluator } = require("../src/agent/self-improvement");

function makeTempProject() {
  const root = path.join(os.tmpdir(), "localcoder-self-imp-model-" + cryptoRandom());
  return root;
}
function cryptoRandom() {
  return require("node:crypto").randomBytes(6).toString("hex");
}

function fakeModel(candidateContent) {
  return {
    chat: async (messages, options) => {
      assert.ok(Array.isArray(messages));
      assert.ok(options.format);
      return JSON.stringify({
        path: "src/agent/weakness-fix.js",
        summary: "Address recorded weakness with a focused improvement",
        content: candidateContent,
        reasoning: "Resolves the recorded weakness while preserving exports."
      });
    }
  };
}

async function writeFileTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, "utf8");
  }
}

// A source file large enough (>800 lines) to trigger the large-file weakness
// detected by analyzeSource, so runCycle has at least one candidate to evaluate.
function largeFileContent() {
  const lines = ["module.exports = {};"];
  for (let i = 0; i < 900; i += 1) {
    lines.push("const unused" + i + " = " + i + ";");
  }
  return lines.join("\n");
}

test("isImprovementCandidatePath accepts src/agent files and rejects protected paths", () => {
  assert.equal(isImprovementCandidatePath("src/agent/planner.js"), true);
  assert.equal(isImprovementCandidatePath("tests/foo.test.js"), false);
  assert.equal(isImprovementCandidatePath("scripts/foo.js"), false);
  assert.equal(isImprovementCandidatePath("src/permissions/foo.js"), false);
  assert.equal(isImprovementCandidatePath("src/agent/self-improvement.js"), false);
  assert.equal(isImprovementCandidatePath("src/agent/acceptance-verifier.js"), false);
});

test("generateCandidateFromWeakness produces a structural placeholder", () => {
  const cand = generateCandidateFromWeakness(
    { kind: "large-file", path: "src/agent/agent-runtime.js", detail: "1500 lines; consider splitting" },
    "/tmp"
  );
  assert.equal(cand.kind, "large-file");
  assert.equal(cand.path, "src/agent/agent-runtime.js");
  assert.equal(cand.detail, "1500 lines; consider splitting");
  assert.equal(cand.needsModelInput, true);
});

test("buildCandidatePrompt includes the weakness and target file content", () => {
  const prompt = buildCandidatePrompt(
    { kind: "large-file", path: "src/agent/x.js", detail: "too large" },
    "module.exports = { sum: (a, b) => a + b };",
    "src/agent/x.js"
  );
  assert.ok(prompt.includes("too large"));
  assert.ok(prompt.includes("src/agent/x.js"));
  assert.ok(prompt.includes("module.exports"));
  assert.ok(prompt.includes("JSON object"));
});

test("extractCandidateFromModel validates and normalizes a candidate", () => {
  const candidate = extractCandidateFromModel(JSON.stringify({
    path: "src/agent/fix.js",
    summary: "fix",
    content: "module.exports = {};",
    reasoning: "resolves weakness"
  }));
  assert.equal(candidate.path, "src/agent/fix.js");
  assert.equal(candidate.summary, "fix");
  assert.equal(candidate.content, "module.exports = {};");
  assert.equal(candidate.reasoning, "resolves weakness");
});

test("extractCandidateFromModel rejects malformed candidates", () => {
  assert.throws(() => extractCandidateFromModel("not json"), /not valid JSON/);
  assert.throws(() => extractCandidateFromModel(JSON.stringify({ path: "x" })), /missing a summary/);
  assert.throws(() => extractCandidateFromModel(JSON.stringify({ path: "x", summary: "y" })), /missing content/);
});

test("runCycle evaluates a model-generated candidate, compares to baseline, and issues an approval token when accepted", async () => {
  const root = makeTempProject();
  await writeFileTree(root, {
    "package.json": JSON.stringify({ name: "tmp", version: "0.0.0", scripts: { test: "node --test" } }),
    "src/agent/weakness-fix.js": "module.exports = { value: 1 };",
    "src/agent/large-file.js": largeFileContent()
  });
  try {
    const fixedChecks = [{ command: "node --test", passed: true, exitCode: 0, output: "ok" }];
    const loop = new AutonomousSelfImprovementLoop({
      projectRoot: root,
      model: fakeModel("module.exports = { value: 2, fixed: true };"),
      runChecks: async () => fixedChecks
    });
    const cycle = await loop.runCycle({ maxCandidates: 3 });
    assert.equal(cycle.activeProjectModified, false);
    assert.equal(cycle.modelUsed, true);
    const result = cycle.results[0];
    assert.ok(result.evaluated);
    assert.equal(result.accepted, true);
    assert.equal(result.status, "approved_pending_human");
    assert.ok(result.approvalToken);
    assert.ok(result.evaluationId);
    assert.equal(cycle.candidatesAccepted, 1);
    // Summary stats.
    const summary = loop.getSummary();
    assert.equal(summary.total, 1);
    assert.equal(summary.accepted, 1);
    assert.equal(summary.rejected, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("runCycle rejects a candidate that fails checks (regression / non-passing)", async () => {
  const root = makeTempProject();
  await writeFileTree(root, {
    "package.json": JSON.stringify({ name: "tmp", version: "0.0.0", scripts: { test: "node --test" } }),
    "src/agent/weakness-fix.js": "module.exports = { value: 1 };",
    "src/agent/large-file.js": largeFileContent()
  });
  try {
    const loop = new AutonomousSelfImprovementLoop({
      projectRoot: root,
      model: fakeModel("module.exports = { broken: true };"),
      runChecks: async () => [{ command: "node --test", passed: false, exitCode: 1, output: "fail" }]
    });
    const cycle = await loop.runCycle({ maxCandidates: 3 });
    const result = cycle.results[0];
    assert.ok(result.evaluated);
    assert.equal(result.accepted, false);
    assert.equal(result.status, "rejected");
    assert.equal(result.approvalToken, undefined);
    assert.equal(cycle.candidatesAccepted, 0);
    const summary = loop.getSummary();
    assert.equal(summary.rejected, 1);
    assert.equal(summary.accepted, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("runCycle rejects a candidate targeting a protected path", async () => {
  const root = makeTempProject();
  await writeFileTree(root, {
    "package.json": JSON.stringify({ name: "tmp", version: "0.0.0", scripts: { test: "node --test" } }),
    "src/agent/weakness-fix.js": "module.exports = { value: 1 };",
    "src/agent/large-file.js": largeFileContent()
  });
  try {
    const protectedModel = {
      chat: async () => JSON.stringify({
        path: "src/agent/self-improvement.js",
        summary: "should be rejected",
        content: "module.exports = { tampered: true };",
        reasoning: "bypass"
      })
    };
    const loop = new AutonomousSelfImprovementLoop({
      projectRoot: root,
      model: protectedModel,
      runChecks: async () => [{ command: "node --test", passed: true }]
    });
    const cycle = await loop.runCycle({ maxCandidates: 3 });
    const result = cycle.results[0];
    assert.equal(result.accepted, false);
    assert.equal(result.status, "rejected");
    assert.ok(/protected/.test(result.reason));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("runCycle reports pending_model_input when no model is configured", async () => {
  const root = makeTempProject();
  await writeFileTree(root, {
    "package.json": JSON.stringify({ name: "tmp", version: "0.0.0", scripts: { test: "node --test" } }),
    "src/agent/weakness-fix.js": "module.exports = { value: 1 };",
    "src/agent/large-file.js": largeFileContent()
  });
  try {
    const loop = new AutonomousSelfImprovementLoop({ projectRoot: root });
    const cycle = await loop.runCycle({ maxCandidates: 3, requireModel: true });
    const result = cycle.results[0];
    assert.equal(result.status, "pending_model_input");
    assert.equal(result.evaluated, false);
    assert.equal(cycle.modelUsed, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("evaluateProposedCandidate evaluates an external candidate and issues an approval token when accepted", async () => {
  const root = makeTempProject();
  await writeFileTree(root, {
    "package.json": JSON.stringify({ name: "tmp", version: "0.0.0", scripts: { test: "node --test" } }),
    "src/agent/weakness-fix.js": "module.exports = { value: 1 };"
  });
  try {
    const loop = new AutonomousSelfImprovementLoop({
      projectRoot: root,
      runChecks: async () => [{ command: "node --test", passed: true }]
    });
    const result = await loop.evaluateProposedCandidate({
      candidateChanges: [{ path: "src/agent/weakness-fix.js", content: "module.exports = { value: 2 }; " }]
    });
    assert.equal(result.status, "approved_pending_human");
    assert.ok(result.approvalToken);
    assert.ok(result.evaluationId);
    assert.equal(result.activeProjectModified, false);
    assert.equal(result.accepted, true);

    // applyApprovedCandidate with a wrong token must fail.
    await assert.rejects(
      loop.applyApprovedCandidate({ evaluationId: result.evaluationId, approvalToken: "wrong-token", candidateChanges: [{ path: "x", content: "y" }] }),
      /valid, unused human approval token/
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
