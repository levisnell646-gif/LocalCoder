const crypto = require("node:crypto");

const TASK_STATUSES = new Set([
  "needs_analysis", "needs_clarification", "ready", "investigating", "planning",
  "executing", "testing", "recovering", "verifying", "awaiting_approval",
  "completed", "partially_completed", "failed", "cancelled"
]);

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function createAcceptanceOracle(objective) {
  const payload = {
    version: 1,
    originalRequest: objective.originalRequest,
    canonicalObjective: objective.canonicalObjective || objective.originalRequest,
    criteria: (objective.acceptanceCriteria || []).map(item => ({
      id: item.id, description: item.description, verification: item.verification, provenance: item.provenance || "objective-analysis"
    })),
    applicationAssertions: (objective.applicationAssertions || []).map(item => ({
      id: item.id, criterionId: item.criterionId, type: item.type, value: item.value,
      provenance: item.provenance, sourceStart: item.sourceStart, sourceEnd: item.sourceEnd
    }))
  };
  const digest = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return deepFreeze({ ...payload, digest });
}

class TaskState {
  constructor(objective) {
    if (!objective || typeof objective.originalRequest !== "string") throw new Error("Task objective is required.");
    this.id = objective.id || crypto.randomUUID();
    this.objective = structuredClone(objective);
    this.acceptanceOracle = createAcceptanceOracle(this.objective);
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
    this.conversation = [];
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

  static restore(snapshot) {
    if (!snapshot || !snapshot.objective || !Array.isArray(snapshot.conversation) || !snapshot.conversation.length) {
      throw new Error("This task has no resumable conversation checkpoint.");
    }
    const resumableStatuses = new Set(["failed", "partially_completed", "investigating", "testing", "recovering", "executing", "cancelled", "planning", "ready"]);
    if (!resumableStatuses.has(snapshot.status)) throw new Error("This task is not resumable in its current state.");
    if (typeof snapshot.id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(snapshot.id)) throw new Error("Saved task identifier is invalid.");
    for (const key of ["plan", "observations", "actions", "proposedChanges", "testResults", "errors"]) {
      if (snapshot[key] !== undefined && !Array.isArray(snapshot[key])) throw new Error("Saved task field is invalid: " + key);
    }
    if (snapshot.conversation.length > 500) throw new Error("Saved conversation exceeds the message limit.");
    let conversationBytes = 0;
    for (const message of snapshot.conversation) {
      if (!message || !["user", "assistant", "system"].includes(message.role) || typeof message.content !== "string") {
        throw new Error("Saved conversation contains an invalid message.");
      }
      conversationBytes += Buffer.byteLength(message.content, "utf8");
      if (conversationBytes > 1_000_000) throw new Error("Saved conversation exceeds the size limit.");
    }
    if (!Number.isInteger(snapshot.iteration) || snapshot.iteration < 0 || snapshot.iteration > 10000) {
      throw new Error("Saved task iteration is invalid.");
    }
    const task = new TaskState(snapshot.objective);
    const expectedOracle = task.acceptanceOracle;
    if (snapshot.acceptanceOracle && snapshot.acceptanceOracle.digest !== expectedOracle.digest) {
      throw new Error("Saved task acceptance oracle does not match its original objective.");
    }
    for (const key of ["id", "status", "plan", "observations", "actions", "proposedChanges", "testResults", "errors", "createdAt", "updatedAt", "iteration", "cancelled", "conversation"]) {
      if (snapshot[key] !== undefined) task[key] = structuredClone(snapshot[key]);
    }
    // A cancelled task can be explicitly resumed by the user; cancellation only
    // applies to the previous run, not to the restored task.
    task.cancelled = false;
    task.transition("investigating");
    return task;
  }

  snapshot() {
    return structuredClone({
      id: this.id, objective: this.objective, acceptanceOracle: this.acceptanceOracle, status: this.status, plan: this.plan,
      observations: this.observations, actions: this.actions, proposedChanges: this.proposedChanges,
      testResults: this.testResults, errors: this.errors, iteration: this.iteration,
      createdAt: this.createdAt, updatedAt: this.updatedAt, cancelled: this.cancelled,
      conversation: this.conversation
    });
  }
}

module.exports = { TaskState, TASK_STATUSES, createAcceptanceOracle };
