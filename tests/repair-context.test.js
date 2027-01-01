const test = require("node:test");
const assert = require("node:assert/strict");
const { diagnoseTestOutput } = require("../src/agent/test-diagnostics");
const pairs = output => diagnoseTestOutput({ output, exitCode: 1 }).assertionPairs;

test("repair comparisons preserve direction for Node, TAP and Jest", () => {
  assert.deepEqual(pairs("  actual: -2,\n  expected: 0,\nexpected: 5\nactual: 8\nExpected: true\nReceived: false"), [
    { expected: "0", actual: "-2" }, { expected: "5", actual: "8" }, { expected: "true", actual: "false" }
  ]);
});

test("repair comparisons stay bounded and do not bridge separate failures", () => {
  assert.deepEqual(pairs("expected: 1\nnot ok 2\nactual: 3"), []);
  const result = pairs(["a".repeat(500), "a".repeat(500), "b", "c", "d"].map(v => "Expected: ok\nReceived: " + v).join("\n"));
  assert.equal(result.length, 3);
  assert.equal(result[0].actual.length, 160);
  assert.equal(result[2].actual, "c");
});
