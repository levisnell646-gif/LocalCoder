const { assertObjectivePreserved } = require("./objective-engine");

const STEP_FAILURE_MAX = 3;

function createInitialPlan(objective) {
  assertObjectivePreserved(objective);
  const investigation = {
    id: "STEP-INVESTIGATE", title: "Investigate the project", description: "Inspect project structure, conventions, relevant implementation and tests.",
    requirementIds: [], dependsOn: [], status: "pending", expectedResult: "Relevant project evidence is recorded.",
    verification: "Relevant files and project configuration have been read.",
    failureCount: 0, failureHistory: [], lastFailure: null
  };
  const steps = objective.acceptanceCriteria.map((criterion, index) => ({
    id: "STEP-" + String(index + 1).padStart(2, "0"),
    title: "Satisfy " + criterion.id,
    description: criterion.description,
    requirementIds: [criterion.id],
    dependsOn: [index === 0 ? investigation.id : "STEP-" + String(index).padStart(2, "0")],
    status: "pending",
    expectedResult: criterion.description,
    verification: criterion.verification,
    failureCount: 0, failureHistory: [], lastFailure: null
  }));
  return [investigation, ...steps, {
    id: "STEP-VERIFY", title: "Verify the complete task", description: "Check all acceptance criteria and inspect the final changes.",
    requirementIds: objective.acceptanceCriteria.map(item => item.id),
    dependsOn: steps.map(item => item.id), status: "pending",
    expectedResult: "Every mandatory criterion has recorded evidence.",
    verification: "Independent acceptance verification and relevant tests.",
    failureCount: 0, failureHistory: [], lastFailure: null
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

const PLAN_STEP_STATUSES = new Set(["pending", "in_progress", "completed", "blocked", "failed"]);

function applyPlanProgress(plan, {
  criteriaStatuses = {},
  investigationStarted = false,
  investigationComplete = false,
  proposalStaged = false,
  testsPassed = false,
  verified = false
} = {}) {
  if (!Array.isArray(plan)) return [];
  const anyCriteriaPassed = Object.values(criteriaStatuses || {}).some(status => status === "passed");
  return plan.map(step => {
    if (!step || typeof step !== "object") return step;
    const next = { ...step };
    if (step.id === "STEP-INVESTIGATE") {
      next.status = (investigationComplete || proposalStaged || verified)
        ? "completed"
        : (investigationStarted ? "in_progress" : (PLAN_STEP_STATUSES.has(step.status) ? step.status : "pending"));
      return next;
    }
    if (step.id === "STEP-VERIFY") {
      next.status = verified
        ? "completed"
        : ((proposalStaged || testsPassed || anyCriteriaPassed) ? "in_progress" : (PLAN_STEP_STATUSES.has(step.status) ? step.status : "pending"));
      return next;
    }
    const ids = Array.isArray(step.requirementIds) ? step.requirementIds : [];
    if (ids.length) {
      const statuses = ids.map(id => criteriaStatuses[id] || "pending");
      if (statuses.every(status => status === "passed")) next.status = "completed";
      else if (statuses.some(status => status === "passed" || status === "failed")) next.status = "in_progress";
      else next.status = PLAN_STEP_STATUSES.has(step.status) ? step.status : "pending";
    }
    return next;
  });
}

function nextRunnableSteps(plan, limit = 3) {
  if (!Array.isArray(plan)) return [];
  const byId = new Map(plan.filter(step => step && step.id).map(step => [step.id, step]));
  const completed = new Set(plan.filter(step => step?.status === "completed").map(step => step.id));
  const runnable = [];
  for (const step of plan) {
    if (!step || !step.id || step.status === "completed") continue;
    const dependencies = Array.isArray(step.dependsOn) ? step.dependsOn : [];
    if (dependencies.every(id => completed.has(id) && byId.has(id))) {
      runnable.push({ id: step.id, title: step.title, status: step.status || "pending" });
      if (runnable.length >= Math.max(1, limit)) break;
    }
  }
  return runnable;
}

function summarizePlan(plan) {
  const steps = Array.isArray(plan) ? plan : [];
  const completed = steps.filter(step => step?.status === "completed").length;
  const inProgress = steps.filter(step => step?.status === "in_progress").length;
  const pending = steps.filter(step => !["completed", "in_progress"].includes(step?.status)).length;
  const next = nextRunnableSteps(steps, 3);
  const text = !steps.length
    ? "No plan steps."
    : completed === steps.length
      ? "All " + steps.length + " steps completed."
      : completed + "/" + steps.length + " steps completed" + (next.length ? "; next: " + next.map(step => step.title + (step.status === "in_progress" ? " (in progress)" : "")).join(", ") : ".");
  return { total: steps.length, completed, inProgress, pending, next, text };
}

function trackStepFailure(plan, stepId, failure) {
  if (!Array.isArray(plan) || !stepId || !failure) return plan;
  const timestamp = new Date().toISOString();
  const failureEntry = {
    timestamp,
    message: String(failure.message || failure).slice(0, 500),
    diagnosis: failure.diagnosis || null,
    rootCause: failure.rootCause || null,
    suggestedFix: failure.suggestedFix || null
  };
  return plan.map(step => {
    if (!step || step.id !== stepId) return step;
    const history = Array.isArray(step.failureHistory) ? step.failureHistory : [];
    return {
      ...step,
      failureCount: (step.failureCount || 0) + 1,
      failureHistory: [...history, failureEntry].slice(-STEP_FAILURE_MAX),
      lastFailure: failureEntry,
      status: (step.failureCount || 0) + 1 >= STEP_FAILURE_MAX ? "failed" : step.status
    };
  });
}

function shouldReplanStep(step) {
  if (!step) return false;
  const failureCount = step.failureCount || 0;
  const status = step.status;
  if (status === "completed") return false;
  if (status === "failed" && failureCount >= STEP_FAILURE_MAX) return false;
  if (status === "blocked") return false;
  return failureCount > 0;
}

function generateAlternativeStep(plan, stepId, alternativeDescription) {
  if (!Array.isArray(plan) || !stepId) return plan;
  return plan.map(step => {
    if (!step || step.id !== stepId) return step;
    return {
      ...step,
      description: alternativeDescription || step.description,
      status: "pending",
      failureCount: 0,
      failureHistory: [],
      lastFailure: null
    };
  });
}

function markStepBlocked(plan, stepId, reason) {
  if (!Array.isArray(plan) || !stepId) return plan;
  return plan.map(step => {
    if (!step || step.id !== stepId) return step;
    return {
      ...step,
      status: "blocked",
      lastFailure: {
        timestamp: new Date().toISOString(),
        message: String(reason || "Step blocked").slice(0, 500),
        diagnosis: null,
        rootCause: null,
        suggestedFix: null
      }
    };
  });
}

function getBlockedSteps(plan) {
  if (!Array.isArray(plan)) return [];
  return plan.filter(step => step && step.status === "blocked");
}

function getStepFailureHistory(plan, stepId) {
  if (!Array.isArray(plan) || !stepId) return null;
  const step = plan.find(s => s && s.id === stepId);
  if (!step) return null;
  return {
    stepId: step.id,
    failureCount: step.failureCount || 0,
    failureHistory: Array.isArray(step.failureHistory) ? step.failureHistory : [],
    lastFailure: step.lastFailure || null,
    status: step.status
  };
}

module.exports = {
  createInitialPlan,
  validatePlan,
  replan,
  applyPlanProgress,
  nextRunnableSteps,
  summarizePlan,
  PLAN_STEP_STATUSES,
  trackStepFailure,
  shouldReplanStep,
  generateAlternativeStep,
  markStepBlocked,
  getBlockedSteps,
  getStepFailureHistory
};
