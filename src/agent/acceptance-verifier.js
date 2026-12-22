const { verifyAcceptanceEvidence } = require("./orchestrator");

function verifyTask(objective, evidence, testResults, changedPaths = []) {
  const result = verifyAcceptanceEvidence(objective, evidence, testResults);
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
