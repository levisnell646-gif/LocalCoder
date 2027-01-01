"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildAutonomousAcceptanceEvidence } = require("../src/agent/agent-runtime");

const objective = {
  originalRequest: "Change the configured timeout from 5000 to 8000 ms and update existing tests.",
  acceptanceCriteria: [{ id: "timeout", description: "Existing tests that previously asserted a 5000 ms timeout now assert 8000 ms." }]
};
const passing = [{ command: "npm test", passed: true, exitCode: 0, output: "✔ uses the default timeout\nℹ tests 1\nℹ pass 1" }];
const baseline = "test('uses the default timeout', () => assert.equal(createClient().timeout, 5000));";
function evidence(after, checks = passing, prior = baseline) {
  const observations = [
    ...(prior == null ? [] : [{type:"tool_result", tool:"read_file", result:{path:"client.test.js", content:prior}}]),
    {type:"tool_result",tool:"read_back_after_apply",result:{path:"client.test.js",content:after,verified:true}}
  ];
  return buildAutonomousAcceptanceEvidence(objective, observations, checks);
}
test("explicit numeric test expectation transition requires observed old and new expected operands", () => {
  assert.match(evidence(baseline.replace("5000", "8000"))[0]?.evidence || "", /8000/);
  for (const after of [baseline, baseline.replace("5000","9000"), baseline.replace("5000","18000"), baseline + "\n// now 8000", baseline.replace("createClient().timeout", "8000")]) {
    assert.deepEqual(evidence(after), [], after);
  }
  assert.deepEqual(evidence(baseline.replace("5000","8000"), passing, null), []);
  assert.deepEqual(evidence(baseline.replace("5000","8000"), [{...passing[0],passed:false,exitCode:1}]), []);
});

test("explicit all-symbol re-export ties the public module to the named source and count", () => {
  const objective = {originalRequest:"Re-export all four functions from calc.js in index.js.",acceptanceCriteria:[{id:"exports",description:"The file index.js exists and re-exports all four functions from calc.js."}]};
  const source = "function add() {}\\nfunction subtract() {}\\nfunction multiply() {}\\nfunction divide() {}\\nmodule.exports = { add, subtract, multiply, divide };".replaceAll("\\n","\n");
  const observation = (path,content) => ({type:"tool_result",tool:"read_back_after_apply",result:{path,content,verified:true}});
  const get = (index, calc = source) => buildAutonomousAcceptanceEvidence(objective, [observation("calc.js",calc),observation("index.js",index)], passing);
  assert.equal(get("module.exports = require('./calc');").length,1);
  assert.equal(get("module.exports = require('./other');").length,0);
  assert.equal(get("module.exports = require('./calc');",source.replace("multiply, divide","multiply")).length,0);
  assert.equal(get("const { add, subtract, multiply, divide } = require('./calc');\nmodule.exports = { add, subtract, multiply, divide };").length,1);
  assert.equal(get("const { add, subtract, multiply, divide } = require('./calc');\nmodule.exports = { add, subtract, multiply };").length,0);
});

test("named test scenarios require separate executed cases and distinct aggregate evidence", () => {
  const objective = {originalRequest:"Add tests for found, not-found, and empty-array cases.",acceptanceCriteria:[
    {id:"empty",description:"The function returns -1 when passed an empty array."},
    {id:"coverage",description:"binary-search.test.js contains test cases covering found, not-found, and empty-array scenarios."}
  ]};
  const source = [
    "test('found - first position', () => assert.equal(search([1], 1), 0));",
    "test('not-found - target missing', () => assert.equal(search([1], 2), -1));",
    "test('empty-array - empty input returns -1', () => assert.equal(search([], 1), -1));"
  ];
  const output = ["✔ found - first position (0.1ms)", "✔ not-found - target missing (0.1ms)", "✔ empty-array - empty input returns -1 (0.1ms)"];
  function get(lines, results) {
    return buildAutonomousAcceptanceEvidence(objective,[{type:"tool_result",tool:"read_back_after_apply",result:{path:"binary-search.test.js",content:lines.join("\n"),verified:true}}],[{command:"npm test",passed:true,output:results.join("\n")+"\nℹ tests 3\nℹ pass 3"}]);
  }
  const result = get(source,output).find(x=>x.criterionId==="coverage");
  assert.match(result?.evidence || "", /found - first position/);
  assert.match(result?.evidence || "", /not-found - target missing/);
  assert.match(result?.evidence || "", /empty-array - empty input/);
  assert.equal(get(source.slice(1),output.slice(1)).some(x=>x.criterionId==="coverage"),false);
  assert.equal(get(source,output.slice(1)).some(x=>x.criterionId==="coverage"),false);
});
