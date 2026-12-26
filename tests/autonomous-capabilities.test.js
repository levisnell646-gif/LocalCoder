const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ProjectMemoryStore } = require("../src/agent/project-memory");
const { searchWeb, stripHtml } = require("../src/agent/research-tools");
const { ToolExecutor, normalizeSpawnCwd, buildNpmSpawnSpec } = require("../src/agent/tool-executor");
const { AgentRuntime, proposeExplicitTestExpectationCorrection, normalizeExplicitExactContent, buildAutonomousAcceptanceEvidence, isTestPath, requestExplicitlyAllowsTestEdits, requestExplicitlyRequestsTestCoverage, requestExplicitlyForbidsAllTestEdits, proposalHasTestChanges, mergeSupplementalTestChanges, recordTaskObservation, findCommonJsProposalBindingErrors, findUnauthorizedExistingTestEdits, filterChangesByPath, filterUnchangedChanges } = require("../src/agent/agent-runtime");
const { AgentEngine } = require("../src/agent/agent-engine");
const { verifyAcceptanceEvidence } = require("../src/agent/orchestrator");
const { createObjectiveDraft, establishObjective } = require("../src/agent/objective-engine");

test("project memory persists per workspace and refuses credential-like content", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-memory-"));
  const workspaceA = path.join(base, "workspace-a");
  const workspaceB = path.join(base, "workspace-b");
  const directory = path.join(base, "memory");
  await fs.mkdir(workspaceA, { recursive: true });
  await fs.mkdir(workspaceB, { recursive: true });
  try {
    const first = new ProjectMemoryStore(directory, workspaceA);
    const second = new ProjectMemoryStore(directory, workspaceB);
    await first.remember("This project uses CommonJS modules.", "README.md", ["architecture"]);
    assert.equal((await first.search("CommonJS")).length, 1);
    assert.equal((await second.search("CommonJS")).length, 0);
    await assert.rejects(first.remember("api_key: abc123"), /cannot store credentials/i);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("web search parses public result titles, URLs, and snippets from provider HTML", async () => {
  const html = '<a class="result__a" href="https://example.com/docs">Example &amp; Docs</a>' +
    '<a class="result__snippet">Current documentation &amp; examples</a>';
  const result = await searchWeb("example docs", {
    fetchImpl: async (url, options) => {
      assert.match(url, /^https:\/\/html\.duckduckgo\.com\/html\/\?q=/);
      assert.equal(options.redirect, "error");
      return { ok: true, status: 200, text: async () => html };
    }
  });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].title, "Example & Docs");
  assert.equal(result.results[0].url, "https://example.com/docs");
  assert.match(result.results[0].snippet, /Current documentation/);
  assert.equal(stripHtml("<script>x</script><b>safe &amp; sound</b>"), "safe & sound");
});

test("normalizes extended Windows workspace paths before spawning child processes", () => {
  const extended = "\\\\?\\C:\\LocalCoder";
  assert.equal(normalizeSpawnCwd(extended), process.platform === "win32" ? "C:\\LocalCoder" : extended);
  assert.equal(normalizeSpawnCwd("C:\\LocalCoder"), "C:\\LocalCoder");
});

test("Windows npm commands use Node and npm-cli directly without a shell", () => {
  const env = { PATH: "C:\\portable;C:\\other" };
  const existing = new Set(["C:\\portable\\node.exe", "C:\\portable\\node_modules\\npm\\bin\\npm-cli.js"]);
  const spec = buildNpmSpawnSpec(["run", "check"], {
    platform: "win32", execPath: "C:\\Electron\\electron.exe", env,
    existsSync: candidate => existing.has(candidate)
  });
  assert.equal(spec.program, "C:\\portable\\node.exe");
  assert.equal(spec.args[0], "C:\\portable\\node_modules\\npm\\bin\\npm-cli.js");
  assert.deepEqual(spec.args.slice(1), ["run", "check"]);
  assert.equal(spec.shell, false);
});

test("autonomous acceptance evidence requires matching verified read-back content", () => {
  const objective = {
    originalRequest: "Create a file named generated.md containing the phrase AUTONOMOUS FILE CONTENT.",
    acceptanceCriteria: [{ id: "AC-1", description: "generated.md exists and contains the requested phrase", verification: "Read the file back and check the phrase." }]
  };
  const good = [{ type: "tool_result", tool: "read_back_after_apply", result: { path: "generated.md", content: "AUTONOMOUS FILE CONTENT", verified: true } }];
  const bad = [{ type: "tool_result", tool: "read_back_after_apply", result: { path: "generated.md", content: "WRONG CONTENT", verified: true } }];
  assert.deepEqual(buildAutonomousAcceptanceEvidence(objective, good, []), [{ criterionId: "AC-1", status: "passed", evidence: "AUTONOMOUS FILE CONTENT" }]);
  assert.deepEqual(buildAutonomousAcceptanceEvidence(objective, bad, []), []);
});

test("autonomous behavior evidence must match relevant passing test names and source exports", () => {
  const objective = {
    originalRequest: "Fix clamp in src/clamp.js to keep values within the minimum and maximum bounds and preserve its existing exported API.",
    acceptanceCriteria: [
      { id: "AC-1", description: "The clamp function returns a value that is greater than or equal to the minimum bound and less than or equal to the maximum bound.", verification: "Run tests that cover values below the minimum, within range, and above the maximum." },
      { id: "AC-2", description: "When the input value is less than the minimum bound, the clamp function returns the minimum bound.", verification: "Check the below-minimum test result." },
      { id: "AC-3", description: "When the input value is greater than the maximum bound, the clamp function returns the maximum bound.", verification: "Check the above-maximum test result." },
      { id: "AC-4", description: "The clamp function is exported with the same name and parameters as before.", verification: "Check the export in src/clamp.js." },
      { id: "AC-5", description: "The existing test suite passes without any test failures.", verification: "Run the existing test suite and check for zero test failures." },
    ]
  };
  const output = [
    "âœ” returns the minimum for a lower value (1ms)",
    "âœ” keeps an in-range value (1ms)",
    "âœ” returns the maximum for an upper value (1ms)"
  ].join("\n");
  const source = "function clamp(value, min, max) { return Math.min(max, Math.max(value, min)); }\nmodule.exports = { clamp };\n";
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "src/clamp.js", content: source, verified: true } },
    { type: "tool_result", tool: "autonomous_test", result: { command: "npm test", passed: true, exitCode: 0, output } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output }];
  const evidence = buildAutonomousAcceptanceEvidence(objective, observations, checks);
  const verified = verifyAcceptanceEvidence(objective, evidence, checks, observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(verified.complete, true);
  assert.deepEqual(verified.criteria.map(item => item.status), ["passed", "passed", "passed", "passed", "passed"]);
  const unrelated = [{ command: "npm test", passed: true, exitCode: 0, output: "âœ” unrelated module loads (1ms)\\nâ„¹ tests 1\\nâ„¹ pass 1" }];
  const weakEvidence = buildAutonomousAcceptanceEvidence(objective, observations, unrelated);
  assert.equal(weakEvidence.some(item => ["AC-1", "AC-2", "AC-3"].includes(item.criterionId)), false);
});

test("autonomous acceptance evidence recognizes real Unicode Node test output", () => {
  const objective = {
    originalRequest: "Fix clamp in clamp.js so values below min return min, values above max return max, and in-range values stay unchanged.",
    acceptanceCriteria: [
      { id: "below", description: "Values below the minimum return the minimum.", verification: "Passing test covers below minimum." },
      { id: "above", description: "Values above the maximum return the maximum.", verification: "Passing test covers above maximum." },
      { id: "range", description: "Values between minimum and maximum are unchanged.", verification: "Passing test covers values between bounds." },
      { id: "suite", description: "The existing test suite is executed successfully.", verification: "The test suite passes." }
    ]
  };
  const observations = [{ type: "tool_result", tool: "read_back_after_apply", result: { verified: true, path: "clamp.js", content: "function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }\nmodule.exports = { clamp };" } }];
  const checks = [{ command: "npm test", passed: true, output: "\u2714 clamps values below the minimum (1ms)\n\u2714 clamps values above the maximum (1ms)\n\u2714 preserves values between the minimum and maximum (1ms)\n\u2139 tests 3\n\u2139 pass 3\n\u2139 fail 0" }];
  const evidence = buildAutonomousAcceptanceEvidence(objective, observations, checks);
  assert.deepEqual(evidence.map(item => item.criterionId).sort(), ["above", "below", "range", "suite"]);
  const { verifyAcceptanceEvidence } = require("../src/agent/orchestrator");
  const verified = verifyAcceptanceEvidence(objective, evidence, checks, observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(verified.complete, true);
});

test("autonomous mode protects existing tests unless the user explicitly requests test edits", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-test-guard-"));
  try {
    await fs.mkdir(path.join(base, "tests"));
    await fs.writeFile(path.join(base, "tests", "existing.test.js"), "assert.equal(1, 1);\n");
    assert.equal(isTestPath("tests/existing.test.js"), true);
    assert.equal(isTestPath("src/feature.js"), false);
    const changes = [{ path: "tests/existing.test.js" }, { path: "src/feature.js" }, { path: "tests/new.test.js" }];
    assert.deepEqual(await findUnauthorizedExistingTestEdits(base, "Fix the implementation and run existing tests.", changes), ["tests/existing.test.js"]);
    assert.deepEqual(await findUnauthorizedExistingTestEdits(base, "Fix the implementation and add a regression test.", changes), []);
    assert.equal(requestExplicitlyAllowsTestEdits("In sum.test.js, change the incorrect expected value. Do not modify sum.js."), true);
    assert.equal(requestExplicitlyAllowsTestEdits("Do not modify tests; fix the implementation."), false);
    assert.deepEqual(filterChangesByPath(changes, ["tests/existing.test.js"]).map(item => item.path), ["src/feature.js", "tests/new.test.js"]);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("supplemental coverage gate recognizes explicit requests but respects negative constraints", () => {
  assert.equal(requestExplicitlyRequestsTestCoverage("Add regression tests for empty and mixed inputs."), true);
  assert.equal(requestExplicitlyRequestsTestCoverage("Update the test cases to cover cancellation."), true);
  assert.equal(requestExplicitlyRequestsTestCoverage("Fix the implementation and run the tests."), false);
  assert.equal(requestExplicitlyRequestsTestCoverage("Add a parser; do not modify tests."), false);
  assert.equal(proposalHasTestChanges({ changes: [{ path: "src/parser.js" }] }), false);
  assert.equal(proposalHasTestChanges({ changes: [{ path: "test/parser.test.js" }] }), true);
});

test("explicit no-test-edit constraints include new test files", () => {
  assert.equal(requestExplicitlyForbidsAllTestEdits("Do not modify tests while fixing the implementation."), true);
  assert.equal(requestExplicitlyForbidsAllTestEdits("Do not modify existing test cases."), true);
  assert.equal(requestExplicitlyForbidsAllTestEdits("Fix the implementation and keep existing tests passing."), false);
});

test("deterministic exact-expectation edits require one matching assertion inside a test file", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-exact-assertion-"));
  try {
    const before = 'const test = require("node:test");\nconst assert = require("node:assert/strict");\ntest("sums", () => assert.equal(sum([2, 3, 4]), 8));\ntest("empty", () => assert.equal(sum([]), 0));\n';
    await fs.writeFile(path.join(base, "sum.test.js"), before);
    const request = "In sum.test.js, change the incorrect expected value 8 to 9 for sum([2, 3, 4]). Do not modify sum.js.";
    const proposal = await proposeExplicitTestExpectationCorrection(base, request);
    assert.equal(proposal.changes.length, 1);
    assert.equal(proposal.changes[0].path, "sum.test.js");
    assert.match(proposal.changes[0].content, /sum\(\[2, 3, 4\]\), 9\)/);
    assert.match(proposal.changes[0].content, /sum\(\[\]\), 0\)/);
    await fs.writeFile(path.join(base, "sum.test.js"), before + 'test("duplicate", () => assert.equal(sum([2, 3, 4]), 8));\n');
    assert.equal(await proposeExplicitTestExpectationCorrection(base, request), null);
    assert.equal(await proposeExplicitTestExpectationCorrection(base, "Change expected value 8 to 9 for sum([2, 3, 4]); do not modify tests."), null);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("supplemental test proposals cannot replace implementation changes or add non-test files", () => {
  const primary = { summary: "Implement", changes: [
    { path: "src/stats.js", content: "implementation-v1" },
    { path: "test/stats.test.js", content: "old-test-proposal" }
  ] };
  const supplemental = { changes: [
    { path: "src/stats.js", content: "implementation-v2" },
    { path: "test/stats.test.js", content: "new-coverage" },
    { path: "src/other.js", content: "unrelated" }
  ] };
  const merged = mergeSupplementalTestChanges(primary, supplemental);
  assert.deepEqual(merged.changes, [
    { path: "src/stats.js", content: "implementation-v1" },
    { path: "test/stats.test.js", content: "new-coverage" }
  ]);
  assert.equal(merged.summary, "Implement");
});

test("coverage observations support both live TaskState instances and persisted snapshots", () => {
  const observed = { type: "coverage", summary: "requested coverage pass" };
  const snapshot = { observations: [] };
  assert.equal(recordTaskObservation(snapshot, observed), true);
  assert.deepEqual(snapshot.observations, [observed]);
  const live = { observations: [], recordObservation(value) { this.observations.push(value); } };
  assert.equal(recordTaskObservation(live, observed), true);
  assert.deepEqual(live.observations, [observed]);
  assert.equal(recordTaskObservation(null, observed), false);
});

test("CommonJS proposal validation rejects missing local exports and mismatched staged imports", () => {
  const valid = [
    { path: "stats.js", content: "function sum(values) { return values.length; }\nfunction average(values) { return values.length; }\nmodule.exports = { sum, average };" },
    { path: "index.js", content: 'const { sum, average } = require("./stats");\nmodule.exports = { sum, average };' },
    { path: "stats.test.js", content: 'const { average } = require("./");\n' }
  ];
  assert.deepEqual(findCommonJsProposalBindingErrors(valid), []);
  const missingImplementation = [
    { path: "stats.js", content: "function sum(values) { return values.length; }\nmodule.exports = { sum, average };" },
    { path: "index.js", content: 'const { sum, average } = require("./stats");\nmodule.exports = { sum, average };' }
  ];
  assert.ok(findCommonJsProposalBindingErrors(missingImplementation).some(message => /stats\.js exports average but has no local declaration/i.test(message)));
  const missingPublicBinding = [
    { path: "stats.js", content: "function average(values) { return values.length; }\nmodule.exports = { average };" },
    { path: "index.js", content: 'const { sum } = require("./stats");\nmodule.exports = { sum, average };' }
  ];
  assert.ok(findCommonJsProposalBindingErrors(missingPublicBinding).some(message => /index\.js exports average but has no local declaration/i.test(message)));
});

test("autonomous repair stops unchanged file proposals and keeps only real changes", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-noop-proposal-"));
  try {
    await fs.writeFile(path.join(base, "same.js"), "same\n");
    const changes = await filterUnchangedChanges(base, [
      { path: "same.js", content: "same\n" },
      { path: "change.js", content: "new\n" }
    ]);
    assert.deepEqual(changes, [{ path: "change.js", content: "new\n" }]);
    assert.deepEqual(await filterUnchangedChanges(base, [{ path: "same.js", content: "same\n" }]), []);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});
test("autonomous behavior evidence distinguishes positive, zero, and negative results", () => {
  const objective = {
    originalRequest: "Fix isPositive in src/sign.js so positive numbers return true and zero or negative numbers return false.",
    acceptanceCriteria: [{
      id: "AC-1",
      description: "isPositive returns true for positive numbers and false for zero or negative numbers.",
      verification: "Check passing tests for positive, zero, and negative inputs."
    }]
  };
  const output = [
    "âœ” returns true for a positive number (1ms)",
    "âœ” returns false for zero (1ms)",
    "âœ” returns false for a negative number (1ms)"
  ].join("\n");
  const source = "function isPositive(value) { return value > 0; }\nmodule.exports = { isPositive };\n";
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "src/sign.js", content: source, verified: true } },
    { type: "tool_result", tool: "autonomous_test", result: { command: "npm test", passed: true, exitCode: 0, output } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output }];
  const evidence = buildAutonomousAcceptanceEvidence(objective, observations, checks);
  const verified = verifyAcceptanceEvidence(objective, evidence, checks, observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(verified.complete, true);
  assert.equal(verified.criteria[0].evidenceObserved, true);
});
test("autonomous evidence distinguishes file test criteria and accepts a later passing repair run", () => {
  const objective = {
    originalRequest: "Update sample.js so it exports the number 2, and update sample.test.js to expect 2. Run the project's tests.",
    acceptanceCriteria: [
      { id: "1", description: "sample.js exports the number 2", verification: "Check the file content of sample.js to ensure it exports the number 2" },
      { id: "2", description: "sample.test.js expects the number 2", verification: "Check the file content of sample.test.js to ensure it has a test that expects the number 2" },
      { id: "3", description: "the project's tests run without errors and pass", verification: "Run the project's test command and ensure all tests pass without errors" }
    ]
  };
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: {
      path: "sample.js", content: "module.exports = 2;\n", verified: true
    } },
    { type: "tool_result", tool: "read_back_after_apply", result: {
      path: "sample.test.js", content: "assert.equal(require('./sample'), 2);\n", verified: true
    } }
  ];
  const checks = [
    { command: "npm test", passed: false, exitCode: 1, output: "âœ– sample exports expected value" },
    { command: "npm test", passed: true, exitCode: 0, output: "âœ” sample exports expected value\nâ„¹ tests 1\nâ„¹ pass 1" }
  ];
  assert.deepEqual(buildAutonomousAcceptanceEvidence(objective, observations, checks), [
    { criterionId: "1", status: "passed", evidence: "module.exports = 2;" },
    { criterionId: "2", status: "passed", evidence: "assert.equal(require('./sample'), 2);" },
    { criterionId: "3", status: "passed", evidence: "â„¹ tests 1" }
  ]);
});

test("autonomous acceptance evidence grounds requested test cases in verified test source", () => {
  const objective = {
    originalRequest: "Add average and tests for empty, positive, and mixed-sign inputs.",
    acceptanceCriteria: [
      { id: "empty", description: "Tests exist for empty input to average.", verification: "A passing test covers empty arrays." },
      { id: "positive", description: "Tests cover all-positive numeric input.", verification: "A passing assertion exercises positive values." },
      { id: "mixed", description: "Tests cover mixed-sign input with positive and negative values.", verification: "A passing test exercises both signs." },
      { id: "zero", description: "Average of an empty array returns zero.", verification: "Check average([]) returns 0." }
    ]
  };
  const source = [
    'test("average handles empty array", () => assert.equal(average([]), 0));',
    'test("average handles all positive numbers", () => assert.equal(average([1, 2, 3]), 2));',
    'test("average handles mixed signs", () => assert.equal(average([-1, 0, 1]), 0));'
  ].join("\n");
  const observations = [{ type: "tool_result", tool: "read_back_after_apply", result: { path: "stats.test.js", content: source, verified: true } }];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "âœ” average handles empty array\nâœ” average handles all positive numbers\nâœ” average handles mixed signs\nâ„¹ tests 3\nâ„¹ pass 3" }];
  const evidence = buildAutonomousAcceptanceEvidence(objective, observations, checks);
  assert.deepEqual(evidence.map(item => item.criterionId), ["empty", "positive", "mixed", "zero"]);
  assert.ok(evidence.every(item => JSON.stringify(source).includes(item.evidence)), JSON.stringify(evidence));
  const verification = verifyAcceptanceEvidence(objective, evidence, checks, observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(verification.complete, true, JSON.stringify(verification));
  const failing = buildAutonomousAcceptanceEvidence(objective, observations, [{ command: "npm test", passed: false, exitCode: 1, output: "failure" }]);
  assert.deepEqual(failing, []);
});

test("autonomous evidence uses unchanged test source and an apply audit for no-test-edit requests", () => {
  const objective = {
    originalRequest: "Fix loadProfile and do not modify tests.",
    acceptanceCriteria: [
      { id: "behavior", description: "loadProfile returns the fetched profile and propagates fetch failures.", verification: "Run the existing tests for both behaviors." },
      { id: "protected", description: "No test files are modified during the fix.", verification: "Verify that no test file was changed." }
    ]
  };
  const observations = [
    { type: "tool_result", tool: "read_file", result: { path: "profile.test.js", content: 'test("returns the fetched profile", async () => { assert.deepEqual(await loadProfile("p-1", fetchProfile), expected); });\ntest("propagates fetch failures", async () => { await assert.rejects(loadProfile("p-2", rejectFetch), /offline/); });' } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "profile.js", content: "async function loadProfile(id, fetchProfile) { return fetchProfile(id); }", verified: true } },
    { type: "tool_result", tool: "test_write_audit", result: { changed: false, paths: [], summary: "No test file paths were applied." } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "âœ” returns the fetched profile\nâœ” propagates fetch failures\nâ„¹ tests 2" }];
  const evidence = buildAutonomousAcceptanceEvidence(objective, observations, checks);
  assert.deepEqual(evidence.map(item => item.criterionId), ["behavior", "protected"]);
  assert.equal(verifyAcceptanceEvidence(objective, evidence, checks, observations, { proposalRequired: true, proposalPresent: true }).complete, true);
});

test("autonomous evidence verifies a protected implementation and preserved test case from write/read audits", () => {
  const objective = {
    originalRequest: "Change the expected value in sum.test.js. Do not modify sum.js. Preserve the empty-list test.",
    acceptanceCriteria: [
      { id: "implementation", description: "sum.js remains unmodified.", verification: "Confirm sum.js contents are unchanged." },
      { id: "behavior", description: "sum.js remains unchanged in content and behavior.", verification: "Ensure the passed sum test confirms its behavior." },
      { id: "empty", description: "The empty-list test case remains unchanged.", verification: "Compare the empty-list assertion before and after." }
    ]
  };
  const oldTest = 'const { sum } = require("./sum");\ntest("sums three values", () => assert.equal(sum([2, 3, 4]), 8));\ntest("sums an empty list", () => assert.equal(sum([]), 0));';
  const newTest = 'const { sum } = require("./sum");\ntest("sums three values", () => assert.equal(sum([2, 3, 4]), 9));\ntest("sums an empty list", () => assert.equal(sum([]), 0));';
  const observations = [
    { type: "tool_result", tool: "read_file", result: { path: "sum.js", content: "function sum(values) { return values.reduce((a, b) => a + b, 0); }" } },
    { type: "tool_result", tool: "read_file", result: { path: "sum.test.js", content: oldTest } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "sum.test.js", content: newTest, verified: true } },
    { type: "tool_result", tool: "file_write_audit", result: { appliedPaths: ["sum.test.js"], readPaths: ["sum.js", "sum.test.js"] } }
  ];
  const check = { command: "npm test", passed: true, exitCode: 0, output: "\u2714 sums three values\n\u2714 sums an empty list\n\u2139 tests 2" }; const evidence = buildAutonomousAcceptanceEvidence(objective, observations, [check]);
  assert.deepEqual(evidence.map(item => item.criterionId), ["implementation", "behavior", "empty"]);
  assert.equal(verifyAcceptanceEvidence(objective, evidence, [check], observations, { proposalRequired: true, proposalPresent: true }).complete, true);
});

test("autonomous acceptance evidence verifies CommonJS re-exports against the imported workspace module", () => {
  const objective = {
    originalRequest: "Re-export average from stats.js in index.js.",
    acceptanceCriteria: [{ id: "re-export", description: "index.js re-exports average from stats.js.", verification: "Check the binding and public export." }]
  };
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "stats.js", content: "function average(values) { return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0; }\nmodule.exports = { average };", verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "index.js", content: 'const { average } = require("./stats");\nmodule.exports = { average };', verified: true } }
  ];
  const evidence = buildAutonomousAcceptanceEvidence(objective, observations, []);
  assert.deepEqual(evidence, [{ criterionId: "re-export", status: "passed", evidence: 'const { average } = require(\\"./stats\\");' }]);
  const broken = observations.map(item => item.result.path === "index.js"
    ? { ...item, result: { ...item.result, content: 'module.exports = { average };', verified: true } }
    : item);
  assert.deepEqual(buildAutonomousAcceptanceEvidence(objective, broken, []), []);
});

test("exact-content verifier rejects extra trailing whitespace after an exact request", () => {
  const objective = {
    originalRequest: "Create a file named exact.txt containing exactly:\n\nExact body.",
    acceptanceCriteria: [{ id: "AC-1", description: "exact.txt contains the exact requested content", verification: "Read the file back and compare exact contents." }]
  };
  const readBack = content => [{ type: "tool_result", tool: "read_back_after_apply", result: { path: "exact.txt", content, verified: true } }];
  assert.equal(buildAutonomousAcceptanceEvidence(objective, readBack("Exact body."), []).length, 1);
  assert.equal(buildAutonomousAcceptanceEvidence(objective, readBack("Exact body.\n"), []).length, 0);
});

test("exact-content normalization removes only outer whitespace from a matching proposal", () => {
  const objective = { originalRequest: "Create a file named exact.txt containing exactly:\n\nExact body." };
  const proposal = { changes: [{ path: "exact.txt", content: "Exact body.\n" }] };
  assert.deepEqual(normalizeExplicitExactContent(objective, proposal), ["exact.txt"]);
  assert.equal(proposal.changes[0].content, "Exact body.");
  const wrong = { changes: [{ path: "exact.txt", content: "Wrong body.\n" }] };
  assert.deepEqual(normalizeExplicitExactContent(objective, wrong), []);
  assert.equal(wrong.changes[0].content, "Wrong body.\n");
});
test("autonomous command mode permits fixed test commands but rejects arbitrary npm scripts", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-autonomous-policy-"));
  try {
    const executor = new ToolExecutor({ root: base, autonomous: true });
    assert.equal(await executor.requestCommandApproval("npm test", "test"), true);
    assert.equal(await executor.requestCommandApproval("npm run check", "test"), true);
    await assert.rejects(executor.requestCommandApproval("npm run build", "project-script", { script: "build" }), /only runs test\/check/i);
    await assert.rejects(executor.requestCommandApproval("node script.js", "test"), /does not permit/i);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("autonomous agent creates a real file, verifies read-back, records memory, and can undo it", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-autonomous-run-"));
  const workspace = path.join(base, "workspace");
  const appData = path.join(base, "app-data");
  await fs.mkdir(workspace, { recursive: true });
  const engine = new AgentEngine({ recoveryDirectory: path.join(appData, "recovery") });
  const draft = createObjectiveDraft("Create a file named generated.md containing the phrase AUTONOMOUS FILE CONTENT.");
  let responseCalls = 0;
  const modelAdapter = {
    async analyzeObjective(input) {
      return establishObjective(input, {
        canonicalObjective: "Create generated.md with the requested content.",
        requirements: ["Create generated.md"],
        constraints: ["Only modify the selected workspace"],
        exclusions: [],
        ambiguities: [],
        acceptanceCriteria: [{
          id: "file-created",
          description: "generated.md exists and contains the requested phrase",
          verification: "Read the file back from the selected workspace"
        }]
      });
    },
    async respond() {
      responseCalls += 1;
      if (!this.staged) {
        this.staged = true;
        return {
          type: "tool_call",
          tool: "propose_changes",
          arguments: {
            summary: "Create the requested test file",
            changes: [{ path: "generated.md", content: "# Test\nAUTONOMOUS FILE CONTENT\n" }]
          }
        };
      }
      return {
        type: "final",
        summary: "The file proposal is complete.",
        acceptanceEvidence: [{
          criterionId: "file-created",
          status: "passed",
          evidence: "AUTONOMOUS FILE CONTENT"
        }]
      };
    }
  };
  try {
    const runtime = new AgentRuntime({
      root: workspace,
      modelAdapter,
      autonomous: true,
      taskDirectory: path.join(appData, "tasks"),
      memoryDirectory: path.join(appData, "project-memory"),
      proposalEngine: engine
    });
    const result = await runtime.run(draft.originalRequest);
    assert.equal(result.status, "completed");
    assert.equal(responseCalls, 1, "autonomous mode should hand off immediately after staging instead of asking the model to repeat tools");
    assert.deepEqual(result.autonomous.applied, ["generated.md"]);
    assert.equal(result.autonomous.readBackVerified, 1);
    assert.equal(await fs.readFile(path.join(workspace, "generated.md"), "utf8"), "# Test\nAUTONOMOUS FILE CONTENT\n");
    assert.equal(result.autonomous.recoverySnapshots.length, 1);
    const memory = new ProjectMemoryStore(path.join(appData, "project-memory"), workspace);
    assert.ok((await memory.search("generated.md")).length > 0);

    const restored = await engine.recoveryStore.restore(result.autonomous.recoverySnapshots[0], workspace);
    assert.deepEqual(restored.restored, ["generated.md"]);
    await assert.rejects(fs.access(path.join(workspace, "generated.md")));
    await engine.recoveryStore.restore(restored.inverseSnapshotId, workspace);
    assert.equal(await fs.readFile(path.join(workspace, "generated.md"), "utf8"), "# Test\nAUTONOMOUS FILE CONTENT\n");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("recovery refuses to overwrite a file changed after its snapshot", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-recovery-conflict-"));
  const workspace = path.join(base, "workspace");
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(workspace, "file.txt"), "before");
  const engine = new AgentEngine({ recoveryDirectory: path.join(base, "recovery") });
  engine.pending.set("conflict-snapshot", {
    root: workspace,
    expiresAt: Date.now() + 60000,
    snapshots: [{ path: "file.txt", displayPath: "file.txt", content: "agent version", originalHash: require("node:crypto").createHash("sha256").update("before").digest("hex"), originalContent: "before" }]
  });
  try {
    const applied = await engine.apply("conflict-snapshot");
    await fs.writeFile(path.join(workspace, "file.txt"), "a later user change");
    await assert.rejects(engine.recoveryStore.restore(applied.recoverySnapshot.id, workspace), /changed after the snapshot/i);
    assert.equal(await fs.readFile(path.join(workspace, "file.txt"), "utf8"), "a later user change");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});
