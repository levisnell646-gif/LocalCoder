const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { parseModelJson } = require("../src/agent/response-parser");
const { normalizeToolArguments, canonicalToolSignature } = require("../src/agent/tool-arguments");
const { diagnoseTestOutput, buildRepairDiagnosis, classifyErrorText } = require("../src/agent/test-diagnostics");
const { applyPlanProgress, nextRunnableSteps, summarizePlan, createInitialPlan } = require("../src/agent/planner");
const { extractExports, buildFileIndexIncremental } = require("../src/agent/project-index");
const { ProjectMemoryStore } = require("../src/agent/project-memory");
const { ToolExecutor } = require("../src/agent/tool-executor");
const { AgentOrchestrator, verifyAcceptanceEvidence } = require("../src/agent/orchestrator");
const { buildAutonomousAcceptanceEvidence } = require("../src/agent/agent-runtime");
const { createObjectiveDraft, establishObjective } = require("../src/agent/objective-engine");

function objective(request = "Summarize the project.") {
  return establishObjective(createObjectiveDraft(request), {
    canonicalObjective: request,
    requirements: ["Summarize the project"],
    constraints: [],
    exclusions: [],
    ambiguities: [],
    acceptanceCriteria: [{ id: "AC-1", description: "The project is summarized from inspected files.", verification: "Read files and report inspected paths." }]
  });
}

test("response parser recovers conservative JSON variants and still fails closed on garbage", () => {
  assert.deepEqual(parseModelJson("```json\n{\"ok\":true}\n```"), { ok: true });
  assert.deepEqual(parseModelJson("Here is the answer:\n{\"ok\":true}\nThanks."), { ok: true });
  assert.deepEqual(parseModelJson('{"a": [1, 2,], "b": 3,}'), { a: [1, 2], b: 3 });
  assert.deepEqual(parseModelJson('{"text": "line one\nline two"}'), { text: "line one\nline two" });
  assert.deepEqual(parseModelJson('{\u201Ckey\u201D: \u201Cvalue\u201D}'), { key: "value" });
  assert.deepEqual(parseModelJson('{"text": "smart \u201Cquotes\u201D stay inside"}'), { text: "smart \u201Cquotes\u201D stay inside" });
  assert.throws(() => parseModelJson("not valid json at all"), /did not return valid JSON/);
  assert.throws(() => parseModelJson(42), /no text/);
});

test("tool argument normalization maps aliases, coerces integers, and canonicalizes signatures", () => {
  const range = normalizeToolArguments("read_file_range", { file_path: "src/a.js", start_line: "2", end_line: "9" });
  assert.deepEqual(range, { path: "src/a.js", startLine: 2, endLine: 9 });
  assert.deepEqual(normalizeToolArguments("propose_changes", null), {});
  const proposal = normalizeToolArguments("propose_changes", {
    summary_text: "Update",
    files: JSON.stringify([{ filename: "a.js", contents: "let a = 1;\n" }])
  });
  assert.equal(proposal.summary, "Update");
  assert.deepEqual(proposal.changes, [{ path: "a.js", content: "let a = 1;\n" }]);
  const edits = normalizeToolArguments("propose_edits", {
    summary: "Fix",
    changes: [{ file: "a.js", edits: [{ old_string: "a", new_string: "b", occurrences: "2" }] }]
  });
  assert.deepEqual(edits.changes[0], { path: "a.js", edits: [{ find: "a", replace: "b", expectedOccurrences: 2 }] });
  assert.equal(
    canonicalToolSignature("search_files", { query: "alpha", path: "src" }),
    canonicalToolSignature("search_files", { path: "src", query: "alpha" })
  );
  assert.notEqual(
    canonicalToolSignature("search_files", { query: "alpha" }),
    canonicalToolSignature("search_files", { query: "beta" })
  );
});

test("test diagnostics parses Node, pytest, and generic failures with targeted guidance", () => {
  const nodeOutput = [
    "✖ clamps values above the maximum (1.2ms)",
    "  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
    "  actual: 8",
    "  expected: 5",
    "  at TestContext.<anonymous> (C:\\proj\\clamp.test.js:4:10)",
    "ℹ tests 3",
    "ℹ pass 2",
    "ℹ fail 1"
  ].join("\n");
  const node = diagnoseTestOutput({ command: "npm test", output: nodeOutput, exitCode: 1 });
  assert.equal(node.runner, "node-test");
  assert.equal(node.failureCount, 1);
  assert.equal(node.failures[0].title, "clamps values above the maximum");
  assert.match(node.failures[0].location, /clamp\.test\.js:4:10/);
  assert.ok(node.errorKinds.includes("assertion-mismatch"));
  assert.match(node.guidance.join(" "), /Do not change existing tests/);

  const pytest = diagnoseTestOutput({ command: "pytest", output: "FAILED tests/test_math.py::test_add - AssertionError: 3 != 4\n", exitCode: 1 });
  assert.equal(pytest.runner, "pytest");
  assert.equal(pytest.failures[0].title, "tests/test_math.py::test_add");
  assert.ok(classifyErrorText("ReferenceError: x is not defined").includes("reference-error"));
  const syntax = diagnoseTestOutput({ command: "node --check", output: "SyntaxError: Unexpected token '}'", exitCode: 1 });
  assert.ok(syntax.errorKinds.includes("syntax-error"));

  const diagnosis = buildRepairDiagnosis(node, { attempt: 2, previousSignature: node.failureSignature });
  assert.match(diagnosis, /Automatic failure diagnosis/);
  assert.match(diagnosis, /Alternative strategy required/);
  const firstAttempt = buildRepairDiagnosis(node, { attempt: 1, previousSignature: null });
  assert.doesNotMatch(firstAttempt, /Alternative strategy required/);
});

test("plan progress tracks investigation, criteria, verification, and next runnable steps", () => {
  const plan = createInitialPlan(objective());
  const initial = summarizePlan(plan);
  assert.equal(initial.completed, 0);
  assert.equal(initial.next[0].id, "STEP-INVESTIGATE");

  const investigating = applyPlanProgress(plan, { investigationStarted: true });
  assert.equal(investigating.find(step => step.id === "STEP-INVESTIGATE").status, "in_progress");
  assert.deepEqual(nextRunnableSteps(investigating).map(step => step.id), ["STEP-INVESTIGATE"]);

  const passed = applyPlanProgress(plan, {
    criteriaStatuses: { "AC-1": "passed" },
    investigationComplete: true,
    proposalStaged: true,
    verified: true
  });
  assert.equal(passed.find(step => step.id === "STEP-INVESTIGATE").status, "completed");
  assert.equal(passed.find(step => step.requirementIds.includes("AC-1")).status, "completed");
  assert.equal(passed.find(step => step.id === "STEP-VERIFY").status, "completed");
  assert.match(summarizePlan(passed).text, /All 3 steps completed/);
});

test("project index extracts exports and reuses unchanged entries incrementally", () => {
  assert.deepEqual(
    extractExports("math.js", "function add(a, b) { return a + b; }\nfunction sub() {}\nmodule.exports = { add, sub: sub };\n").sort(),
    ["add", "sub"]
  );
  assert.deepEqual(extractExports("math.mjs", "export function mul() {}\nexport const pi = 3.14;\nexport { mul as times };\n").sort(), ["mul", "pi", "times"]);
  const files = [
    { path: "a.js", content: "function alpha() {}\nmodule.exports = { alpha };\n" },
    { path: "b.js", content: "const a = require(\"./a\");\n" }
  ];
  const first = buildFileIndexIncremental(files, []);
  assert.equal(first.stats.reindexed, 2);
  assert.equal(first.index[0].exports[0], "alpha");
  assert.equal(first.index[0].symbols.find(symbol => symbol.name === "alpha").exported, true);
  const second = buildFileIndexIncremental(files, first.index);
  assert.deepEqual(second.stats, { reused: 2, reindexed: 0, removed: 0 });
  const changed = [files[0], { path: "b.js", content: "const a = require(\"./a\");\nconst x = 1;\n" }];
  const third = buildFileIndexIncremental(changed, first.index);
  assert.deepEqual(third.stats, { reused: 1, reindexed: 1, removed: 0 });
  const removed = buildFileIndexIncremental([files[0]], first.index);
  assert.equal(removed.stats.removed, 1);
});

test("tool executor recovers aliased arguments and reuses its incremental index", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-tool-recovery-"));
  try {
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(path.join(root, "src", "a.js"), "function alpha() { return 1; }\nmodule.exports = { alpha };\n");
    const executor = new ToolExecutor({ root });
    const range = await executor.execute("read_file_range", { file_path: "src/a.js", start_line: "1", end_line: "1" });
    assert.match(range.content, /function alpha/);
    const firstSymbols = await executor.execute("find_symbol", { query: "alpha" });
    assert.equal(firstSymbols[0].name, "alpha");
    assert.equal(executor.indexCache.lastIncrementalStats.reindexed, 1);
    await executor.execute("find_symbol", { query: "alpha" });
    assert.equal(executor.indexCache.lastIncrementalStats.reused, 1);
    assert.equal(executor.indexCache.lastIncrementalStats.reindexed, 0);
    await fs.writeFile(path.join(root, "src", "a.js"), "function alpha() { return 1; }\nfunction beta() { return 2; }\nmodule.exports = { alpha, beta };\n");
    const changed = await executor.execute("find_symbol", { query: "beta" });
    assert.equal(changed[0].name, "beta");
    assert.equal(executor.indexCache.lastIncrementalStats.reindexed, 1);
    const edit = await executor.execute("propose_edits", {
      summary: "Rename helper",
      changes: [{ file: "src/a.js", edits: [{ old_string: "function beta", new_string: "function gamma", occurrences: 1 }] }]
    });
    assert.match(executor.proposal.changes[0].content, /function gamma/);
    assert.equal(edit.editMode, "targeted");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("typed project memory supports solutions, failures, preferences, decisions, corrections, and consolidation", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-memory-typed-"));
  const workspace = path.join(base, "workspace");
  await fs.mkdir(workspace);
  try {
    const memory = new ProjectMemoryStore(path.join(base, "memory"), workspace);
    const solution = await memory.rememberSolution({ summary: "Fixed clamp bounds.", paths: ["clamp.js"], tests: [{ command: "npm test", passed: true }] });
    await memory.recordFailure({ summary: "Average tests were missing.", paths: ["stats.js"], error: "coverage missing" });
    const preference = await memory.rememberPreference("Use CommonJS modules in this project.");
    const decision = await memory.recordDecision("Keep verification in the orchestrator rather than in tools.");
    assert.equal(solution.kind, "solution");
    assert.equal(preference.kind, "preference");
    assert.equal(decision.kind, "decision");
    const found = await memory.search("clamp bounds");
    assert.equal(found[0].kind, "solution");
    assert.ok((await memory.search("CommonJS")).some(item => item.kind === "preference"));
    const correction = await memory.correct(decision.id, { text: "Keep acceptance verification in the orchestrator; tool checks stay in the executor." });
    assert.ok(correction.replacementId);
    assert.ok(!(await memory.search("verification orchestrator")).some(item => item.id === decision.id));
    assert.match((await memory.search("acceptance tool checks"))[0].text, /tool checks stay/);

    const duplicate = await memory.remember("Use CommonJS modules in this project.");
    assert.equal(duplicate.updated, true);
    // Inject a legacy exact duplicate to verify consolidation removes it.
    const raw = JSON.parse(await fs.readFile(memory.file, "utf8"));
    raw.entries.push({ ...raw.entries[0], id: "legacy-duplicate", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" });
    await fs.writeFile(memory.file, JSON.stringify(raw, null, 2));
    const consolidated = await memory.consolidate();
    assert.equal(consolidated.removedDuplicates, 1);
    await assert.rejects(memory.remember("Authorization: Bearer abcdefghijklmnop123456"), /cannot store credentials/);
    await assert.rejects(memory.remember("postgres://admin:secretpass@db.local:5432/app"), /cannot store credentials/);
    await assert.rejects(memory.remember("ghp_abcdefghijklmnopqrstuvwxyz0123456789"), /cannot store credentials/);
    const outcome = await memory.recordOutcome({
      paths: ["generated.md"], tests: [{ command: "npm test", passed: false }], status: "partially_completed",
      summary: "Checks passed but criteria remained unverified.", unmetCriteria: ["AC-2: tests cover edge cases"]
    });
    assert.equal(outcome.kind, "failure");
    const history = await memory.search("generated.md");
    assert.ok(history.some(item => item.kind === "failure" && item.text.includes("AC-2")));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("orchestrator blocks reordered duplicate calls, emits plan progress, and recovers from repeated malformed responses", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-orchestrator-recovery-"));
  try {
    await fs.writeFile(path.join(root, "a.js"), "function alpha() { return 1; }\n");
    const executor = new ToolExecutor({ root });
    const events = [];
    const model = {
      async respond() { return { type: "tool_call", tool: "search_files", arguments: { path: ".", query: "alpha" } }; }
    };
    const result = await new AgentOrchestrator({ model, executor, maxIterations: 2 }).run(
      objective("Add a greeting helper."),
      { onEvent: event => events.push(event) }
    );
    assert.equal(result.status, "partially_completed");
    assert.ok(result.task.actions.some(action => action.type === "blocked_tool" && /already succeeded/i.test(action.reason || "")) === false);
    assert.ok(result.task.observations.some(item => item.type === "blocked_tool" && /already succeeded/i.test(item.reason || "")));
    assert.ok(events.some(event => event.type === "plan_updated" && event.planSummary?.total >= 3));

    const malformedEvents = [];
    const decisions = ["not json one", "not json two", { type: "tool_call", tool: "search_files", arguments: { query: "alpha" } }];
    const malformedModel = { async respond() { return decisions.shift(); } };
    const malformedExecutor = new ToolExecutor({ root });
    const malformedResult = await new AgentOrchestrator({ model: malformedModel, executor: malformedExecutor, maxIterations: 3 }).run(
      objective("Add a greeting helper."),
      { onEvent: event => malformedEvents.push(event) }
    );
    assert.equal(malformedResult.status, "partially_completed");
    assert.ok(malformedResult.task.observations.some(item => item.type === "recovery_context_reset"));
    assert.ok(malformedResult.task.actions.some(action => action.type === "tool" && action.tool === "search_files"));
    assert.equal(malformedEvents.length > 0, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("autonomous evidence accepts test-preservation criteria when no test file was applied", () => {
  const task = establishObjective(createObjectiveDraft("Fix range.js. Do not modify tests."), {
    canonicalObjective: "Fix range.js without modifying tests.",
    requirements: ["Fix range.js"],
    constraints: ["Do not modify tests"],
    exclusions: [],
    ambiguities: [],
    acceptanceCriteria: [
      { id: "AC-FILE", description: "The change is applied to range.js.", verification: "Read back range.js." },
      { id: "AC-TESTS", description: "The project test suite passes.", verification: "Run the project tests." },
      { id: "AC-PRESERVE", description: "Existing test files remain unmodified.", verification: "Confirm no test file changed." },
      { id: "AC-KEEP", description: "Tests remain untouched.", verification: "Confirm tests were not edited." },
      { id: "AC-UNALTERED", description: "The test files for range.js remain unaltered after the fix.", verification: "Confirm test files are identical before and after." }
    ]
  });
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "range.js", content: "function clamp(){}", verified: true } },
    { type: "tool_result", tool: "test_write_audit", result: { changed: false, paths: [], summary: "No test file paths were applied." } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "ℹ tests 3\nℹ pass 3\nℹ fail 0" }];
  const evidence = buildAutonomousAcceptanceEvidence(task, observations, checks);
  const byId = new Map(evidence.map(item => [item.criterionId, item]));
  assert.equal(byId.get("AC-PRESERVE")?.status, "passed");
  assert.equal(byId.get("AC-PRESERVE")?.evidence, "No test file paths were applied.");
  assert.equal(byId.get("AC-KEEP")?.status, "passed");
  assert.equal(byId.get("AC-UNALTERED")?.status, "passed");
  assert.equal(byId.get("AC-UNALTERED")?.evidence, "No test file paths were applied.");
  assert.equal(byId.get("AC-FILE")?.status, "passed");
  assert.equal(byId.get("AC-TESTS")?.status, "passed");
});

test("past-tense test execution criteria cite test evidence instead of a duplicate file path", () => {
  const task = establishObjective(createObjectiveDraft("Fix the ledger total bug."), {
    canonicalObjective: "Fix the ledger total bug.",
    requirements: ["Fix the ledger total bug"],
    constraints: [],
    exclusions: [],
    ambiguities: [],
    acceptanceCriteria: [
      { id: "AC-FIX", description: "The implementation has been fixed to address the root cause.", verification: "Read back the changed file." },
      { id: "AC-RUN", description: "The tests have been run to verify that the issues have been resolved.", verification: "Run the test suite." }
    ]
  });
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "ledger.js", content: "function total(){ return 0; }", verified: true } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "✔ totals deposits and withdrawals\nℹ tests 2\nℹ pass 2\nℹ fail 0" }];
  const evidence = buildAutonomousAcceptanceEvidence(task, observations, checks);
  const verification = verifyAcceptanceEvidence(task, evidence, checks, observations);
  const byId = new Map(verification.criteria.map(item => [item.id, item]));
  assert.equal(byId.get("AC-FIX")?.status, "passed");
  assert.equal(byId.get("AC-FIX")?.evidence, "function total(){ return 0; }");
  assert.equal(byId.get("AC-RUN")?.status, "passed");
  assert.notEqual(byId.get("AC-RUN")?.evidence, "ledger.js");
  assert.notEqual(byId.get("AC-RUN")?.evidence, byId.get("AC-FIX")?.evidence);
  assert.match(byId.get("AC-RUN")?.evidence || "", /tests 2|pass 2|totals deposits/);
  assert.equal(verification.complete, true);
});

test("behavior evidence ignores behavior words that are part of file paths", () => {
  const task = establishObjective(createObjectiveDraft("Fix the clamp bug in src/range.js. Run the existing tests and verify the change."), {
    canonicalObjective: "Fix the clamp bug in src/range.js.",
    requirements: ["Fix clamp"],
    constraints: [],
    exclusions: [],
    ambiguities: [],
    acceptanceCriteria: [
      { id: "AC-01", description: "The function in src/range.js correctly returns the minimum value for any input less than the defined minimum.", verification: "Test clamp with a value less than min." },
      { id: "AC-02", description: "The function in src/range.js correctly returns the maximum value for any input greater than the defined maximum.", verification: "Test clamp with a value greater than max." },
      { id: "AC-03", description: "The function in src/range.js returns the original value for any input within the min and max range.", verification: "Test clamp with a value within min and max." },
      { id: "AC-04", description: "The existing test suite runs without errors after the fix.", verification: "Run the project test command." },
      { id: "AC-05", description: "All tests associated with src/range.js pass, indicating the clamp behavior is correct.", verification: "Run the project tests and verify that all pass." }
    ]
  });
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "src/range.js", content: "function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }\nmodule.exports = { clamp };", verified: true } }
  ];
  const output = "\u2714 clamps values below the minimum (1ms)\n\u2714 clamps values above the maximum (1ms)\n\u2714 preserves values between the minimum and maximum (1ms)\n\u2139 tests 3\n\u2139 pass 3\n\u2139 fail 0";
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output }];
  const evidence = buildAutonomousAcceptanceEvidence(task, observations, checks);
  const verified = verifyAcceptanceEvidence(task, evidence, checks, observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(verified.complete, true);
  assert.deepEqual(verified.criteria.map(item => item.status), ["passed", "passed", "passed", "passed", "passed"]);
  assert.equal(new Set(verified.criteria.map(item => item.evidence)).size, 5);
});
