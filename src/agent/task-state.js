const crypto = require("node:crypto");

const TASK_STATUSES = new Set([
  "needs_analysis", "needs_clarification", "ready", "investigating", "planning",
  "executing", "testing", "recovering", "verifying", "awaiting_approval",
  "completed", "partially_completed", "failed", "cancelled"
]);

class TaskState {
  constructor(objective) {
    if (!objective || typeof objective.originalRequest !== "string") throw new Error("Task objective is required.");
    this.id = objective.id || crypto.randomUUID();
    this.objective = structuredClone(objective);
    this.status = objective.status || "needs_analysis";
    this.plan = [];
    this.observations = [];
    this.actions = [];
    this.proposedChanges = [];
    this.testResults = [];
    this.errors = [];
    this.createdAt = new Date().toISOString();
    this.updatedAt = this.createdAt;
    this.iteration = 0;
    this.cancelled = false;
  }

  transition(status) {
    if (!TASK_STATUSES.has(status)) throw new Error("Unknown task status: " + status);
    if (this.cancelled && status !== "cancelled") throw new Error("A cancelled task cannot transition.");
    this.status = status;
    this.updatedAt = new Date().toISOString();
  }

  recordAction(action) {
    this.actions.push({ id: crypto.randomUUID(), at: new Date().toISOString(), ...action });
    this.updatedAt = new Date().toISOString();
  }

  recordObservation(observation) {
    this.observations.push({ at: new Date().toISOString(), ...observation });
    if (this.observations.length > 300) this.observations.shift();
    this.updatedAt = new Date().toISOString();
  }

  recordError(error, phase = "agent") {
    this.errors.push({ at: new Date().toISOString(), phase, message: String(error?.message || error) });
    this.updatedAt = new Date().toISOString();
  }

  cancel() {
    this.cancelled = true;
    this.transition("cancelled");
  }

  snapshot() {
    return structuredClone({
      id: this.id, objective: this.objective, status: this.status, plan: this.plan,
      observations: this.observations, actions: this.actions, proposedChanges: this.proposedChanges,
      testResults: this.testResults, errors: this.errors, iteration: this.iteration,
      createdAt: this.createdAt, updatedAt: this.updatedAt, cancelled: this.cancelled
    });
  }
}

module.exports = { TaskState, TASK_STATUSES };
