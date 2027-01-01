'use strict';

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { buildAutonomousAcceptanceEvidence } = require("../src/agent/agent-runtime");
const { verifyAcceptanceEvidence, requestRequiresCodeProposal } = require("../src/agent/orchestrator");
const { createObjectiveDraft, establishObjective } = require("../src/agent/objective-engine");
const { ToolExecutor, normalizeNodeTestImports, normalizeTestAssertions, normalizeNewCommonJsExport, normalizeConstReassignments } = require("../src/agent/tool-executor");
const { diagnoseTestOutput } = require("../src/agent/test-diagnostics");
const { TASKS } = require("../scripts/benchmark-suite");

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

test("evidence accepts numeric updates, plural test-name behavior, and updated test expectations", () => {
  const request = "Change the default timeout in config.js from 5000 to 8000 ms. Keep custom timeout overrides working and update the existing test expectations that assert the old default. Run the tests.";
  const objective = objectiveFrom(request, [
    { id: "AC-01", description: "The default timeout value in config.js is updated to exactly 8000 ms.", verification: "Read config.js." },
    { id: "AC-02", description: "Custom timeout overrides remain functional after the configuration change.", verification: "Check the test that keeps a custom timeout override." },
    { id: "AC-03", description: "Test expectations asserting the old default timeout (5000 ms) are updated to reflect the new default.", verification: "Inspect client.test.js." },
    { id: "AC-04", description: "The test suite passes successfully after the modifications.", verification: "Run the test suite." }
  ]);
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "config.js", content: "const defaultTimeout = 8000;\nmodule.exports = { defaultTimeout };\n", verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "client.js", content: "function createClient(options = {}) { return { timeout: options.timeout ?? 8000 }; }\nmodule.exports = { createClient };\n", verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "client.test.js", content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { createClient } = require('./client');\ntest('uses the default timeout', () => assert.equal(createClient().timeout, 8000));\ntest('keeps a custom timeout override', () => assert.equal(createClient({ timeout: 1234 }).timeout, 1234));\n", verified: true } }
  ];
  const checks = [{
    command: "npm test", passed: true, exitCode: 0,
    output: "\u2714 uses the default timeout (1ms)\n\u2714 keeps a custom timeout override (1ms)\n\u2139 tests 2\n\u2139 pass 2\n\u2139 fail 0"
  }];
  const verification = verifyAcceptanceEvidence(objective, buildAutonomousAcceptanceEvidence(objective, observations, checks), checks, observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(verification.complete, true, JSON.stringify(verification));
  const byId = new Map(verification.criteria.map(item => [item.id, item]));
  assert.equal(byId.get("AC-01").evidence, "const defaultTimeout = 8000;");
  assert.match(byId.get("AC-02").evidence, /keeps a custom timeout override/);
  assert.match(byId.get("AC-03").evidence, /assert\.equal\(createClient\(\)\.timeout, 8000\)/);
  assert.match(byId.get("AC-04").evidence, /tests 2|pass 2/);
  assert.equal(new Set(verification.criteria.map(item => item.evidence)).size, 4);
});

test("evidence accepts greet fixtures from arrow-function source and updated test expectations", () => {
  const stage1Request = "Fix greet.js so greet(name) returns 'Hello, ' followed by the name and an exclamation mark. Run the tests and do not modify tests.";
  const stage1 = objectiveFrom(stage1Request, [
    { id: "ac_1", description: "The greet.js file contains a function named greet that accepts a name parameter and returns the string 'Hello, ' concatenated with the name and an exclamation mark.", verification: "Check greet.js." },
    { id: "ac_2", description: "Running the test suite results in all tests passing without errors.", verification: "Run the tests." }
  ]);
  const stage1Observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "greet.js", content: "const greet = (name) => 'Hello, ' + name + '!';\nmodule.exports = { greet };\n", verified: true } }
  ];
  const stage1Checks = [{ command: "npm test", passed: true, exitCode: 0, output: "\u2714 greets Ada\n\u2139 tests 2\n\u2139 pass 2" }];
  const stage1Verification = verifyAcceptanceEvidence(stage1, buildAutonomousAcceptanceEvidence(stage1, stage1Observations, stage1Checks), stage1Checks, stage1Observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(stage1Verification.complete, true, JSON.stringify(stage1Verification));

  const stage2Request = "Change greet.js so greet(name) returns 'Welcome, ' followed by the name and an exclamation mark. Update the existing test expectations in greet.test.js and run the tests.";
  const stage2 = objectiveFrom(stage2Request, [
    { id: "ac1", description: "The greet.js file contains an implementation where calling greet(name) returns a string starting with 'Welcome, ', followed by the value of name, and ending with '!'.", verification: "Check greet.js." },
    { id: "ac2", description: "The test expectations in greet.test.js are updated to expect the output format 'Welcome, [name]!' instead of the previous format.", verification: "Check greet.test.js." },
    { id: "ac3", description: "Executing the test command associated with greet.test.js results in all tests passing without errors.", verification: "Run the tests." }
  ]);
  const stage2Observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "greet.js", content: "function greet(name) { return 'Welcome, ' + name + '!'; }\nmodule.exports = { greet };\n", verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "greet.test.js", content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { greet } = require('./greet');\ntest('greets Ada', () => assert.equal(greet('Ada'), 'Welcome, Ada!'));\n", verified: true } }
  ];
  const stage2Checks = [{ command: "npm test", passed: true, exitCode: 0, output: "\u2714 greets Ada\n\u2139 tests 1\n\u2139 pass 1" }];
  const stage2Verification = verifyAcceptanceEvidence(stage2, buildAutonomousAcceptanceEvidence(stage2, stage2Observations, stage2Checks), stage2Checks, stage2Observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(stage2Verification.complete, true, JSON.stringify(stage2Verification));
  assert.equal(new Set(stage2Verification.criteria.map(item => item.evidence)).size, 3);
});

test("tool paths recover common model path shapes without relaxing workspace boundaries", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-path-recovery-"));
  const workspace = path.join(base, "workspace");
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(base, "outside.js"), "secret\n");
  try {
    await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "node --test" } }));
    await fs.writeFile(path.join(workspace, "range.js"), "function clamp(value, min, max) { return Math.max(value, min); }\nmodule.exports = { clamp };\n");
    const executor = new ToolExecutor({ root: workspace });
    assert.equal((await executor.execute("read_file", { path: "./range.js" })).path, "range.js");
    assert.equal((await executor.execute("read_file", { path: "`range.js`" })).path, "range.js");
    assert.equal((await executor.execute("read_file", { path: "workspace/range.js" })).path, "range.js");
    assert.equal((await executor.execute("read_file", { path: "@external/range.js" })).path, "range.js");
    assert.equal((await executor.execute("read_file", { path: "@external/workspace/range.js" })).path, "range.js");
    assert.equal((await executor.execute("read_file", { path: "@external/./range.js" })).path, "range.js");
    await assert.rejects(executor.execute("read_file", { path: "../outside.js" }));
    await assert.rejects(executor.execute("read_file", { path: "@external/missing/secret.txt" }), /not currently authorized/);
    await assert.rejects(executor.execute("read_file", { path: "missing.js" }), /does not exist in the workspace[\s\S]*propose_changes/);
    await assert.rejects(executor.execute("read_file_range", { path: "missing.js", startLine: 1, endLine: 2 }), /does not exist in the workspace/);
    await assert.rejects(executor.execute("search_files", { query: "clamp", path: "range.js" }), /is a file, not a directory/);

    const staged = await executor.execute("propose_changes", {
      summary: "Add a new test file",
      changes: [{ path: "range.test.js", content: "describe('clamp', () => {\n  it('clamps', () => {\n    assert.equal(1, 1);\n  });\n});\n" }]
    });
    assert.deepEqual(staged.normalizedTestImports, ["range.test.js"]);
    const content = executor.proposal.changes[0].content;
    assert.match(content, /^const assert = require\('node:assert\/strict'\);\nconst \{ it, describe \} = require\('node:test'\);\n/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("Node test import normalization preserves existing imports and diagnostics name the runner", () => {
  const withImport = "const test = require('node:test');\ntest('works', () => {});\n";
  assert.deepEqual(normalizeNodeTestImports(withImport), { content: withImport, changed: false });
  const jestFile = "const { describe } = require('jest');\ndescribe('works', () => {});\n";
  assert.deepEqual(normalizeNodeTestImports(jestFile), { content: jestFile, changed: false });
  const normalized = normalizeNodeTestImports("'use strict';\ntest('works', () => {});\n");
  assert.equal(normalized.changed, true);
  assert.equal(normalized.content, "'use strict';\nconst { test } = require('node:test');\ntest('works', () => {});\n");
  const diagnosis = diagnoseTestOutput({ command: "npm test", exitCode: 1, output: "ReferenceError: describe is not defined\n\u2716 suite" });
  assert.ok(diagnosis.guidance.some(item => /node:test/.test(item)));
  const constDiagnosis = diagnoseTestOutput({ command: "npm test", exitCode: 1, output: "TypeError [Error]: Assignment to constant variable.\n    at calculateCart (cart.js:21:7)" });
  assert.ok(constDiagnosis.errorKinds.includes("const-reassignment"));
  assert.ok(constDiagnosis.guidance.some(item => /change that declaration to let/i.test(item)));
  const referenceDiagnosis = diagnoseTestOutput({ command: "npm test", exitCode: 1, output: "AssertionError [ERR_ASSERTION]: Values have the same structure but are not reference-equal:\n  { id: 1 }" });
  assert.ok(referenceDiagnosis.guidance.some(item => /deepStrictEqual or deepEqual/i.test(item)));
});

test("new-file CommonJS class exports support both default and destructured imports", () => {
  const direct = "class TaskQueue {\n  size() { return 0; }\n}\nmodule.exports = TaskQueue;\n";
  const normalized = normalizeNewCommonJsExport(direct);
  assert.equal(normalized, direct + "module.exports.TaskQueue = TaskQueue;\n");
  assert.equal(normalizeNewCommonJsExport(normalized), normalized);
  const named = "class TaskQueue {}\nmodule.exports = { TaskQueue };\n";
  assert.equal(normalizeNewCommonJsExport(named), named);
  assert.equal(normalizeNewCommonJsExport("module.exports = 42;\n"), "module.exports = 42;\n");
  const objectAssertion = normalizeTestAssertions("assert.strictEqual(queue.next(), { id: 1, name: 'one' });\nassert.strictEqual(queue.size(), 1);\n");
  assert.equal(objectAssertion.changed, true);
  assert.equal(objectAssertion.content, "assert.deepStrictEqual(queue.next(), { id: 1, name: 'one' });\nassert.strictEqual(queue.size(), 1);\n");
  const arrayAssertion = normalizeTestAssertions("assert.equal(value, [1, 2]);\n");
  assert.equal(arrayAssertion.content, "assert.deepEqual(value, [1, 2]);\n");
});

test("queue benchmark verifier accepts both mutating add styles without double-adding", async () => {
  const task = TASKS.find(item => item.id === "app-generation-queue");
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-queue-verify-"));
  const tests = "const { test } = require('node:test');\nconst { TaskQueue } = require('./queue');\ntest('queue', () => { const q = new TaskQueue(); q.add('a'); q.add('b'); if (q.size() !== 2 || q.next() !== 'a' || q.size() !== 1 || q.next() !== 'b' || q.next() !== null) throw new Error('bad'); });\n";
  try {
    await fs.writeFile(path.join(base, "queue.test.js"), tests);
    await fs.writeFile(path.join(base, "queue.js"), "class TaskQueue {\n  constructor() { this.tasks = []; }\n  add(task) { this.tasks.push(task); }\n  next() { return this.tasks.length ? this.tasks.shift() : null; }\n  size() { return this.tasks.length; }\n}\nmodule.exports = { TaskQueue };\n");
    assert.equal(task.verify(base).passed, true);
    await fs.writeFile(path.join(base, "queue.js"), "class TaskQueue {\n  constructor() { this.tasks = []; }\n  add(task) { this.tasks.push(task); return this; }\n  next() { return this.tasks.length ? this.tasks.shift() : null; }\n  size() { return this.tasks.length; }\n}\nmodule.exports = { TaskQueue };\n");
    assert.equal(task.verify(base).passed, true);
    await fs.writeFile(path.join(base, "queue.js"), "class TaskQueue {\n  constructor() { this.tasks = []; }\n  add(task) { this.tasks.push(task); }\n  next() { return this.tasks.length ? this.tasks.pop() : null; }\n  size() { return this.tasks.length; }\n}\nmodule.exports = { TaskQueue };\n");
    assert.equal(task.verify(base).passed, false);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("evidence cites direct class exports and multi-test output coverage distinctly", () => {
  const request = "Create queue.js exporting a TaskQueue class with add(task), next() returning the first pending task or null when empty, and size() returning the number of pending tasks. Add a test file queue.test.js covering add/next/size and the empty queue. Run the tests.";
  const objective = objectiveFrom(request, [
    { id: "ca0", description: "The queue.js file exports TaskQueue.", verification: "Check the export line in queue.js." },
    { id: "ca1", description: "The queue.js file exports a TaskQueue class with add(task), next(), and size() methods.", verification: "Check that the file contains the TaskQueue class definition with the specified methods." },
    { id: "ca2", description: "The queue.test.js file covers add/next/size and the empty queue.", verification: "Check that the test file includes tests for add, next, size, and an empty queue scenario." },
    { id: "ca3", description: "The tests are run successfully.", verification: "Execute the test command to verify successful execution." }
  ]);
  const queueContent = "class TaskQueue {\n  constructor() { this.tasks = []; }\n  add(task) { this.tasks.push(task); }\n  next() { return this.tasks.length ? this.tasks.shift() : null; }\n  size() { return this.tasks.length; }\n}\nmodule.exports = TaskQueue;\nmodule.exports.TaskQueue = TaskQueue;\n";
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "queue.js", content: queueContent, verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "queue.test.js", content: "const { it, describe } = require('node:test');\nconst TaskQueue = require('./queue');\ndescribe('add', () => { it('should add a task to the queue', () => {}); });\ndescribe('next', () => { it('should return null when the queue is empty', () => {}); });\ndescribe('size', () => { it('should return the number of pending tasks', () => {}); });\n", verified: true } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "\u2714 should add a task to the queue (0.4ms)\n\u2714 should return the first pending task (0.1ms)\n\u2714 should return null when the queue is empty (0.1ms)\n\u2139 tests 3\n\u2139 pass 3" }];
  const verification = verifyAcceptanceEvidence(objective, buildAutonomousAcceptanceEvidence(objective, observations, checks), checks, observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(verification.complete, true, JSON.stringify(verification));
  const byId = new Map(verification.criteria.map(item => [item.id, item]));
  assert.match(byId.get("ca0").evidence, /module\.exports = TaskQueue/);
  assert.match(byId.get("ca1").evidence, /add\(task\)/);
  assert.match(byId.get("ca2").evidence, /should add a task to the queue/);
  assert.equal(byId.get("ca3").evidence, "\u2139 tests 3");
  assert.equal(new Set(verification.criteria.map(item => item.evidence)).size, 4);
});

test("evidence cites method declarations and preserved functions without changing the file", () => {
  const request = "Add a range function to stats.js and keep the existing sum function unchanged. Run the tests.";
  const objective = objectiveFrom(request, [
    { id: "m", description: "The TaskQueue class in queue.js has an add(task) method.", verification: "Check queue.js for the add method." },
    { id: "keep", description: "The existing sum function in stats.js remains unmodified.", verification: "Compare the sum function declaration." }
  ]);
  const before = "function sum(numbers) {\n  return numbers.reduce((total, value) => total + value, 0);\n}\nmodule.exports = { sum };\n";
  const after = "function sum(numbers) {\n  return numbers.reduce((total, value) => total + value, 0);\n}\nfunction range(numbers) {\n  return numbers.length ? Math.max(...numbers) - Math.min(...numbers) : 0;\n}\nmodule.exports = { sum, range };\n";
  const observations = [
    { type: "tool_result", tool: "read_file", result: { path: "stats.js", content: before } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "stats.js", content: after, verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "queue.js", content: "class TaskQueue {\n  add(task) {\n    this.tasks.push(task);\n  }\n}\nmodule.exports = { TaskQueue };\n", verified: true } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "\u2139 tests 2\n\u2139 pass 2" }];
  const evidence = buildAutonomousAcceptanceEvidence(objective, observations, checks);
  const byId = new Map(evidence.map(item => [item.criterionId, item]));
  assert.equal(byId.get("m").evidence, "add(task) {");
  assert.equal(byId.get("keep").evidence, "function sum(numbers) {");
  assert.equal(requestRequiresCodeProposal({ originalRequest: "Fix the clamp bug in range.js.", constraints: ["Do not modify files"] }), true);
  assert.equal(requestRequiresCodeProposal({ originalRequest: "Explain range.js without changing files.", constraints: [] }), false);
});

test("re-export evidence cites the import line even when a test name mentions the export", () => {
  const request = "Add a range(numbers) function to stats.js. Re-export range from index.js. Add tests in stats.test.js. Preserve sum.";
  const objective = objectiveFrom(request, [
    { id: "re", description: "The `range` function is re-exported from `index.js`.", verification: "Check index.js." },
    { id: "keepTests", description: "The existing tests for the sum function in stats.test.js remain present.", verification: "Check stats.test.js." }
  ]);
  const observations = [
    { type: "tool_result", tool: "read_file", result: { path: "stats.test.js", content: "test(\"sum returns total\", () => { assert.equal(sum([1, 2]), 3); });\n" } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "stats.js", content: "function sum(numbers) { return 0; }\nfunction range(numbers) { return numbers.length ? Math.max(...numbers) - Math.min(...numbers) : 0; }\nmodule.exports = { sum, range };\n", verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "index.js", content: "const { sum, range } = require(\"./stats\");\nmodule.exports = { sum, range };\n", verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "stats.test.js", content: "test(\"sum returns total\", () => { assert.equal(sum([1, 2]), 3); });\ntest(\"range returns difference between max and min\", () => { assert.equal(range([1, 5]), 4); });\n", verified: true } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "\u2139 tests 1\n\u2139 pass 1" }];
  const evidence = buildAutonomousAcceptanceEvidence(objective, observations, checks);
  assert.equal(evidence[0].evidence, 'const { sum, range } = require(\\"./stats\\");');
  assert.equal(evidence[1].evidence, 'test(\\"sum returns total\\", () => { assert.equal(sum([1, 2]), 3); });');
});

test("test execution criteria cite runner summary lines and node:test assert imports are repaired", () => {
  const request = "Change greet.js to return 'Welcome, ' and update greet.test.js. Run the tests.";
  const objective = objectiveFrom(request, [
    { id: "a", description: "greet.js returns 'Welcome, ' followed by the name.", verification: "Read greet.js." },
    { id: "b", description: "The test expectations in greet.test.js are updated to expect 'Welcome, Ada!'.", verification: "Read greet.test.js." },
    { id: "c", description: "The tests in greet.test.js pass successfully when executed.", verification: "Run the tests." }
  ]);
  const readbacks = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "greet.js", content: "function greet(name) { return 'Welcome, ' + name + '!'; }\nmodule.exports = { greet };\n", verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "greet.test.js", content: "const { test, assert } = require('node:test');\nconst { greet } = require('./greet');\ntest('greets Ada', () => assert.equal(greet('Ada'), 'Welcome, Ada!'));\n", verified: true } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "✔ greets Ada (0.1ms)\nℹ tests 1\nℹ pass 1\n" }];
  const evidence = buildAutonomousAcceptanceEvidence(objective, readbacks, checks);
  const byId = new Map(evidence.map(item => [item.criterionId, item.evidence]));
  assert.equal(byId.get("c"), "ℹ tests 1");
  assert.notEqual(byId.get("b"), byId.get("c"));
  const normalized = normalizeNodeTestImports(readbacks[1].result.content);
  assert.equal(normalized.changed, true);
  assert.match(normalized.content, /const \{ test \} = require\('node:test'\);/);
  assert.match(normalized.content, /const assert = require\('node:assert\/strict'\);/);
  const custom = "const { calculateCart } = require('./cart');\nfunction testEmptyCart() { const r = calculateCart([]); if (r.total !== 0) throw new Error('bad'); }\nfunction testSingleItem() { const r = calculateCart([{ price: 1, quantity: 2 }]); if (r.total !== 2) throw new Error('bad'); }\nif (require.main === module) {\n  testEmptyCart();\n  testSingleItem();\n}\n";
  const converted = normalizeNodeTestImports(custom);
  assert.equal(converted.changed, true);
  assert.match(converted.content, /const \{ test \} = require\('node:test'\);/);
  assert.match(converted.content, /test\('testEmptyCart', testEmptyCart\);/);
  assert.match(converted.content, /test\('testSingleItem', testSingleItem\);/);
  assert.doesNotMatch(converted.content, /require\.main/);
  assert.equal(normalizeConstReassignments("const total = 0;\ntotal += 2;\nmodule.exports = { total };\n"), "let total = 0;\ntotal += 2;\nmodule.exports = { total };\n");
  assert.equal(normalizeConstReassignments("const total = 0;\nif (total === 0) {}\n"), "const total = 0;\nif (total === 0) {}\n");
});

test("combined preservation, scope restriction, and filename-less cart criteria produce evidence", () => {
  const cartRequest = "Create cart.js exporting calculateCart(items, taxRate = 0). Add cart.test.js with tests for an empty cart, a single item, and multiple items with tax. Run the tests.";
  const cartObjective = objectiveFrom(cartRequest, [
    { id: "calc", description: "calculateCart correctly calculates subtotal, tax, and total.", verification: "Read cart.js." },
    { id: "empty", description: "calculateCart returns zeros for an empty items list.", verification: "Read cart.js." },
    { id: "scope", description: "Modifications are restricted exclusively to functions within cart.js.", verification: "Check applied paths." },
    { id: "run", description: "The tests defined in cart.test.js have been executed successfully.", verification: "Run the tests." }
  ]);
  const cartObservations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "cart.js", content: "function calculateCart(items, taxRate = 0) {\n  if (!Array.isArray(items) || items.length === 0) return { subtotal: 0, tax: 0, total: 0 };\n  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);\n  return { subtotal, tax: subtotal * taxRate, total: subtotal + subtotal * taxRate };\n}\nmodule.exports = { calculateCart };\n", verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "cart.test.js", content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { calculateCart } = require('./cart');\ntest('empty cart returns zeros', () => assert.deepEqual(calculateCart([]), { subtotal: 0, tax: 0, total: 0 }));\ntest('single item with tax', () => assert.equal(calculateCart([{ price: 10, quantity: 2 }], 0.1).total, 22));\ntest('multiple items with tax', () => assert.equal(calculateCart([{ price: 3.99, quantity: 2 }, { price: 1.5, quantity: 3 }], 0.0825).total, 13.51));\n", verified: true } },
    { type: "tool_result", tool: "file_write_audit", result: { readPaths: ["cart.js", "cart.test.js"], appliedPaths: ["cart.js"] } }
  ];
  const cartChecks = [{ command: "npm test", passed: true, exitCode: 0, output: "✔ empty cart returns zeros\n✔ single item with tax\n✔ multiple items with tax\nℹ tests 3\nℹ pass 3\n" }];
  const cartEvidence = new Map(buildAutonomousAcceptanceEvidence(cartObjective, cartObservations, cartChecks).map(item => [item.criterionId, item.evidence]));
  assert.match(cartEvidence.get("calc"), /items\.reduce|calculateCart/);
  assert.match(cartEvidence.get("empty"), /!Array\.isArray|calculateCart/);
  assert.equal(cartEvidence.get("scope"), "function calculateCart(items, taxRate = 0) {");
  assert.equal(cartEvidence.get("run"), "ℹ tests 3");

  const statsObjective = objectiveFrom("Add range to stats.js and preserve sum and its tests.", [
    { id: "sum", description: "The existing `sum` function and its tests remain unchanged in `stats.js` and `stats.test.js`.", verification: "Compare stats.js." }
  ]);
  const statsBefore = "function sum(numbers) {\n  return numbers.reduce((total, value) => total + value, 0);\n}\nmodule.exports = { sum };\n";
  const statsAfter = statsBefore.replace("module.exports = { sum };", "function range(numbers) { return numbers.length ? Math.max(...numbers) - Math.min(...numbers) : 0; }\nmodule.exports = { sum, range };");
  const statsObservations = [
    { type: "tool_result", tool: "read_file", result: { path: "stats.js", content: statsBefore } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "stats.js", content: statsAfter, verified: true } }
  ];
  const statsEvidence = buildAutonomousAcceptanceEvidence(statsObjective, statsObservations, [{ command: "npm test", passed: true, exitCode: 0, output: "ℹ tests 2\nℹ pass 2" }]);
  assert.equal(statsEvidence[0].evidence, "function sum(numbers) {");
});

test("live queue wording: 'a file named ... exporting' and 'test file ... covering ... operations' produce evidence", () => {
  const request = "Create queue.js exporting a TaskQueue class with add(task), next() returning the first pending task or null when empty, and size() returning the number of pending tasks. Add a test file queue.test.js covering add/next/size and the empty queue. Run the tests.";
  const objective = objectiveFrom(request, [
    { id: "ca1", description: "The project includes a file named queue.js exporting a TaskQueue class.", verification: "Check queue.js." },
    { id: "ca5", description: "The project includes a test file named queue.test.js covering add, next, and size operations including the empty queue state.", verification: "Check queue.test.js." }
  ]);
  const queueSource = "class TaskQueue {\n  constructor() { this.tasks = []; }\n  add(task) { this.tasks.push(task); }\n  next() { return this.tasks.length ? this.tasks.shift() : null; }\n  size() { return this.tasks.length; }\n}\nmodule.exports = { TaskQueue };\n";
  const testSource = "const { test } = require('node:test');\nconst assert = require('node:assert/strict');\nconst { TaskQueue } = require('./queue');\ntest('add adds a task and size returns count', () => { const q = new TaskQueue(); q.add('a'); assert.equal(q.size(), 1); });\ntest('next returns the first pending task or null when empty', () => { const q = new TaskQueue(); q.add('a'); q.add('b'); assert.equal(q.next(), 'a'); assert.equal(q.next(), 'b'); assert.equal(q.next(), null); });\ntest('size returns the number of pending tasks', () => { const q = new TaskQueue(); q.add('a'); assert.equal(q.size(), 1); });\n";
  const observations = [
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "queue.js", content: queueSource, verified: true } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "queue.test.js", content: testSource, verified: true } }
  ];
  const checks = [{ command: "npm test", passed: true, exitCode: 0, output: "\u2714 add adds a task and size returns count\n\u2714 next returns the first pending task or null when empty\n\u2714 size returns the number of pending tasks\n\u2139 tests 3\n\u2139 pass 3\n\u2139 fail 0" }];
  const verification = verifyAcceptanceEvidence(objective, buildAutonomousAcceptanceEvidence(objective, observations, checks), checks, observations, { proposalRequired: true, proposalPresent: true });
  assert.equal(verification.complete, true, JSON.stringify(verification));
  const byId = new Map(verification.criteria.map(item => [item.id, item]));
  assert.equal(byId.get("ca1").evidence, "module.exports = { TaskQueue };");
  assert.match(byId.get("ca5").evidence, /add adds a task and size returns count/);
  assert.match(byId.get("ca5").evidence, /next returns the first pending task/);

  const unexported = observations.map(item => item.result?.path === "queue.js"
    ? { ...item, result: { ...item.result, content: queueSource.replace("module.exports = { TaskQueue };\n", "") } }
    : item);
  const unexportedVerification = verifyAcceptanceEvidence(objective, buildAutonomousAcceptanceEvidence(objective, unexported, checks), checks, unexported, { proposalRequired: true, proposalPresent: true });
  assert.equal(unexportedVerification.criteria.find(item => item.id === "ca1").status, "unverified");
});

test("test-file no-change criteria cite the write audit and plural function fixes cite changed lines", () => {
  const request = "Fix the clamp bug in range.js. Do not modify tests. Run the tests.";
  const objective = objectiveFrom(request, [
    { id: "noTests", description: "No changes are present in any test files.", verification: "Check test files." },
    { id: "fixed", description: "The specific functions in range.js that caused test failures have been corrected.", verification: "Read range.js." }
  ]);
  const before = "function clamp(value, min, max) {\n  return Math.max(value, min);\n}\nmodule.exports = { clamp };\n";
  const after = "function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\nmodule.exports = { clamp };\n";
  const observations = [
    { type: "tool_result", tool: "read_file", result: { path: "range.js", content: before } },
    { type: "tool_result", tool: "read_back_after_apply", result: { path: "range.js", content: after, verified: true } },
    { type: "tool_result", tool: "test_write_audit", result: { changed: false, paths: [], summary: "No test file paths were applied." } }
  ];
  const evidence = new Map(buildAutonomousAcceptanceEvidence(objective, observations, [{ command: "npm test", passed: true, exitCode: 0, output: "\u2139 tests 3\n\u2139 pass 3" }]).map(item => [item.criterionId, item.evidence]));
  assert.equal(evidence.get("noTests"), "No test file paths were applied.");
  assert.match(evidence.get("fixed"), /Math\.min\(Math\.max/);
});
