const test = require("node:test");
const assert = require("node:assert/strict");
const { diagnoseTestOutput, selectDiagnosticOutput } = require("../src/agent/test-diagnostics");
const { boundedRepairRequest } = require("../src/agent/agent-runtime");

const FAILURE_BLOCK = [
  "\u2716 clamps values above the maximum (1.2ms)",
  "  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
  "  actual: 8",
  "  expected: 5",
  "      at clamp (src/range.js:4:10)",
  "      at TestContext.<anonymous> (tests/range.test.js:8:3)"
];

function passingLines(count) {
  return Array.from({ length: count }, (_, index) =>
    "\u2714 passing test " + index + " " + ".".repeat(80)
  );
}

function longLog(position) {
  const before = passingLines(position === "beginning" ? 1 : position === "middle" ? 2000 : 4000);
  const after = passingLines(position === "beginning" ? 4000 : position === "middle" ? 2000 : 1);
  return [
    ...before,
    ...FAILURE_BLOCK,
    ...after,
    "\u2139 tests 4001",
    "\u2139 pass 4000",
    "\u2139 fail 1"
  ].join("\n");
}

for (const position of ["beginning", "middle", "end"]) {
  test("long-log diagnostics retain a failure at the " + position, () => {
    const output = longLog(position);
    assert.ok(output.length > 300000, "fixture should be an extremely long log");
    const selected = selectDiagnosticOutput(output, { maxChars: 3000 });
    assert.ok(selected.length <= 3000, "selected output must respect the budget");
    assert.match(selected, /clamps values above the maximum/);
    assert.match(selected, /AssertionError/);
    assert.match(selected, /actual: 8/);
    assert.match(selected, /expected: 5/);
    assert.match(selected, /src\/range\.js:4:10/);
    assert.match(selected, /tests\/range\.test\.js:8:3/);
    assert.ok((selected.match(/passing test/g) || []).length <= 10, "passing output must not crowd out diagnostics");
  });

  test("diagnosis excerpt retains a failure at the " + position, () => {
    const diagnosis = diagnoseTestOutput({ command: "npm test", output: longLog(position), exitCode: 1 });
    assert.ok(diagnosis.excerpt.length <= 4000);
    assert.match(diagnosis.excerpt, /AssertionError/);
    assert.match(diagnosis.excerpt, /actual: 8/);
    assert.match(diagnosis.excerpt, /src\/range\.js:4:10/);
    assert.equal(diagnosis.failures[0].title, "clamps values above the maximum");
    assert.equal(diagnosis.runner, "node-test");
  });
}

test("selector preserves surrounding output, stack frames and assertion pairs from the middle of a long log", () => {
  const before = Array.from({ length: 2500 }, (_, index) => "regular log line " + index + " " + "z".repeat(70));
  const after = Array.from({ length: 2500 }, (_, index) => "passing noise line " + index + " " + "y".repeat(70));
  const error = [
    "FAIL tests/cart.test.js > totals include tax",
    "TypeError: cart.total is not a function",
    "    at calculateTotal (src/cart.js:42:11)",
    "    at Object.<anonymous> (tests/cart.test.js:17:5)",
    "Expected: 110",
    "Received: 100"
  ];
  const log = [...before, ...error, ...after].join("\n");
  const selected = selectDiagnosticOutput(log, { maxChars: 2000 });
  assert.ok(selected.length <= 2000);
  assert.match(selected, /FAIL tests\/cart\.test\.js > totals include tax/);
  assert.match(selected, /TypeError: cart\.total is not a function/);
  assert.match(selected, /src\/cart\.js:42:11/);
  assert.match(selected, /tests\/cart\.test\.js:17:5/);
  assert.match(selected, /Expected: 110/);
  assert.match(selected, /Received: 100/);
  assert.ok(selected.includes("line(s) omitted"), "omitted passing lines should be marked");
});

test("bounded repair prompts keep a middle-of-log failure diagnostic instead of only head and tail", () => {
  const before = passingLines(2500).join("\n");
  const after = passingLines(2500).join("\n");
  const failure = [
    "\u2716 middle failure cannot be dropped",
    "AssertionError [ERR_ASSERTION]: Expected 5 but received 8",
    "    at middleCase (src/middle.js:12:4)"
  ].join("\n");
  const rawLog = [before, failure, after].join("\n");
  const request = "Repair the failing change. ".repeat(800) + rawLog;
  const fitted = boundedRepairRequest(request, "Fix the middle failure.", rawLog);
  assert.ok(fitted.length <= 7999, "bounded prompt must stay under the existing limit");
  assert.match(fitted, /middle failure cannot be dropped/);
  assert.match(fitted, /Expected 5 but received 8/);
  assert.match(fitted, /src\/middle\.js:12:4/);
});
