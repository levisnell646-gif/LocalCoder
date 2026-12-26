const { assertObjectivePreserved } = require("./objective-engine");

function createInitialPlan(objective) {
  assertObjectivePreserved(objective);
  const investigation = {
    id: "STEP-INVESTIGATE", title: "Investigate the project", description: "Inspect project structure, conventions, relevant implementation and tests.",
    requirementIds: [], dependsOn: [], status: "pending", expectedResult: "Relevant project evidence is recorded.",
    verification: "Relevant files and project configuration have been read."
  };
  const steps = objective.acceptanceCriteria.map((criterion, index) => ({
    id: "STEP-" + String(index + 1).padStart(2, "0"),
    title: "Satisfy " + criterion.id,
    description: criterion.description,
    requirementIds: [criterion.id],
    dependsOn: [index === 0 ? investigation.id : "STEP-" + String(index).padStart(2, "0")],
    status: "pending",
    expectedResult: criterion.description,
    verification: criterion.verification
  }));
  return [investigation, ...steps, {
    id: "STEP-VERIFY", title: "Verify the complete task", description: "Check all acceptance criteria and inspect the final changes.",
    requirementIds: objective.acceptanceCriteria.map(item => item.id),
    dependsOn: steps.map(item => item.id), status: "pending",
    expectedResult: "Every mandatory criterion has recorded evidence.",
    verification: "Independent acceptance verification and relevant tests."
  }];
}

function validatePlan(plan, objective) {
  if (!Array.isArray(plan) || plan.length < 1 || plan.length > 40) throw new Error("Plan must contain between 1 and 40 steps.");
  const ids = new Set();
  for (const step of plan) {
    if (!step || typeof step.id !== "string" || !step.id.trim() || ids.has(step.id)) throw new Error("Plan step identifiers must be unique.");
    if (typeof step.title !== "string" || !step.title.trim() || typeof step.description !== "string") throw new Error("Every plan step needs a title and description.");
    if (!Array.isArray(step.dependsOn) || !Array.isArray(step.requirementIds)) throw new Error("Plan dependencies and requirement identifiers must be arrays.");
    ids.add(step.id);
  }
  for (const step of plan) {
    for (const dependency of step.dependsOn) {
      if (!ids.has(dependency) || dependency === step.id) throw new Error("Plan contains an invalid dependency.");
    }
    for (const requirementId of step.requirementIds) {
      if (!objective.acceptanceCriteria.some(item => item.id === requirementId)) throw new Error("Plan references an unknown acceptance criterion.");
    }
  }
  const visiting = new Set();
  const visited = new Set();
  const byId = new Map(plan.map(step => [step.id, step]));
  function visit(id) {
    if (visiting.has(id)) throw new Error("Plan contains a dependency cycle.");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id).dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of ids) visit(id);
  return structuredClone(plan);
}

function replan(plan, updates) {
  if (!Array.isArray(plan) || !Array.isArray(updates)) throw new Error("Plan and updates must be arrays.");
  const updateMap = new Map(updates.map(update => [update.id, update]));
  return plan.map(step => updateMap.has(step.id) ? { ...step, ...updateMap.get(step.id), id: step.id } : step);
}

module.exports = { createInitialPlan, validatePlan, replan };
