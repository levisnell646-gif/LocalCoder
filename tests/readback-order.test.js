const test = require("node:test");
const assert = require("node:assert/strict");
const { buildAutonomousAcceptanceEvidence } = require("../src/agent/agent-runtime");
test("a reread after applying a new file cannot become its original baseline", () => {
  const objective = { originalRequest: "Create box.js exporting a Box class.", acceptanceCriteria: [
    { id: "AC-FEATURE-IMPLEMENTED", description: "The requested feature is implemented in the appropriate source file(s).", verification: "Read the implementation files and confirm the requested functions/classes exist." }
  ] };
  const result = { path: "box.js", content: "class Box { value() { return 1; } }\nmodule.exports = { Box };" };
  const read = { type: "tool_result", tool: "read_file", result };
  const applied = { type: "tool_result", tool: "read_back_after_apply", result: { ...result, verified: true } };
  const passes = observations => buildAutonomousAcceptanceEvidence(objective, observations, []).some(e => e.criterionId === objective.acceptanceCriteria[0].id && e.status === "passed");
  assert.equal(passes([applied]), true);
  assert.equal(passes([read, applied, read]), false);
  assert.equal(passes([applied, read]), true);
});
