const { verifyAcceptanceEvidence } = require("./orchestrator");

function verifyTask(objective, evidence, testResults, changedPaths = [], observations = []) {
  const result = verifyAcceptanceEvidence(objective, evidence, testResults, observations);
  const changed = new Set(changedPaths);
  const criterionResults = result.criteria.map(item => ({
    ...item,
    hasEvidence: item.evidence !== "No evidence supplied.",
    changedPaths: [...changed]
  }));
  return {
    ...result,
    criteria: criterionResults,
    changedPaths: [...changed].sort(),
    status: result.complete ? "passed" : "incomplete"
  };
}

module.exports = { verifyTask };
