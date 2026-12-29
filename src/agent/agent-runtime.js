const path = require("node:path");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const { validateRelativePath, assertParentInside } = require("./agent-engine");
const { createObjectiveDraft } = require("./objective-engine");
const { createModelProvider } = require("./model-provider");
const { ToolExecutor } = require("./tool-executor");
const { AgentOrchestrator } = require("./orchestrator");
const { TaskStore } = require("./task-store");
const { resolveAccessiblePath } = require("../permissions/folder-permissions");
const { recommendRelevantTests } = require("./test-selection");

function assertProviderIdentity(current, saved) {
  if (!current || !saved) {
    throw new Error("This saved task has no verified model-provider identity. Start a new task instead of resuming it with an unverified runtime.");
  }
  for (const key of ["provider", "baseUrl", "model"]) {
    if (current[key] !== saved[key]) {
      throw new Error("This saved task was created with a different " + key + ". Select the original provider, endpoint and model before resuming.");
    }
  }
  return true;
}
class AgentRuntime {
  constructor({ root, model, taskDirectory, allowTests = false, allowNetwork = false, modelAdapter, proposalEngine, authorizedRoots = [], authorizedRootsProvider = null, commandApprovalProvider = null, networkApprovalProvider = null } = {}) {
    if (!root) throw new Error("Choose a workspace before starting an agent task.");
    this.root = root;
    this.model = modelAdapter || createModelProvider({ model });
    this.providerIdentity = this.model.providerIdentity || null;
    this.taskStore = taskDirectory ? new TaskStore(path.resolve(taskDirectory)) : null;
    this.allowTests = allowTests === true;
    this.allowNetwork = allowNetwork === true;
    this.proposalEngine = proposalEngine || null;
    this.authorizedRoots = Array.isArray(authorizedRoots) ? authorizedRoots : [];
    this.authorizedRootsProvider = typeof authorizedRootsProvider === "function" ? authorizedRootsProvider : null;
    this.commandApprovalProvider = typeof commandApprovalProvider === "function" ? commandApprovalProvider : null;
    this.networkApprovalProvider = typeof networkApprovalProvider === "function" ? networkApprovalProvider : null;
    this.activeController = null;
    this.activeTaskId = null;
  }

  cancel(taskId) {
    if (!this.activeController || !this.activeTaskId || taskId !== this.activeTaskId) return false;
    this.activeController.abort(new Error("Cancelled by user."));
    return true;
  }

  async run(request, options = {}) {
    const controller = new AbortController();
    this.activeController = controller;
    try {
    const draft = createObjectiveDraft(request);
    const callerEvent = options.onEvent;
    this.activeTaskId = draft.id;
    if (typeof callerEvent === "function") await callerEvent({ type: "objective_analysis", task: { id: draft.id, status: "needs_analysis" } });
    let objective;
    try {
      objective = await this.model.analyzeObjective(draft, { signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) {
        const task = { id: draft.id, status: "cancelled", objective: draft, conversation: [] };
        if (typeof callerEvent === "function") await callerEvent({ type: "task_cancelled", task });
        return { status: "cancelled", task };
      }
      throw error;
    }
    if (objective.status === "needs_clarification") {
      this.activeController = null;
      this.activeTaskId = null;
      return { status: "needs_clarification", objective, questions: objective.ambiguities };
    }
    const executor = new ToolExecutor({
      root: this.root, commandApproval: this.allowTests ? (this.commandApprovalProvider || true) : false,
      networkApproval: this.allowNetwork ? (this.networkApprovalProvider || false) : false,
      signal: controller.signal, authorizedRoots: this.authorizedRoots, authorizedRootsProvider: this.authorizedRootsProvider
    });
    const orchestrator = new AgentOrchestrator({ model: this.model, executor });
    const result = await orchestrator.run(objective, {
      ...options,
      signal: controller.signal,
      onEvent: async event => {
        this.activeTaskId = event.task?.id || this.activeTaskId;
        if (this.taskStore && event.task) {
          try { await this.taskStore.save({ ...event.task, workspaceRoot: path.resolve(this.root), ...(this.providerIdentity ? { providerIdentity: this.providerIdentity } : {}) }); }
          catch (error) { this.persistenceWarning = "Task checkpoint could not be saved: " + error.message; }
        }
        if (typeof callerEvent === "function") await callerEvent(event);
      }
    });
    if (result.proposal && this.proposalEngine) result.reviewProposal = await this.stageProposal(result.proposal, result.task?.plan || []);
    if (this.taskStore && result.task) {
      try { await this.taskStore.save({ ...result.task, workspaceRoot: path.resolve(this.root), ...(this.providerIdentity ? { providerIdentity: this.providerIdentity } : {}) }); }
      catch (error) { result.persistenceWarning = "Task result could not be saved: " + error.message; }
    }
    return { ...result, objective, ...(this.persistenceWarning ? { persistenceWarning: this.persistenceWarning } : {}) };
    } finally {
      if (this.activeController === controller) {
        this.activeController = null;
        this.activeTaskId = null;
      }
    }
  }

  async resume(taskId, options = {}) {
    if (!this.taskStore) throw new Error("Task persistence is not configured.");
    const controller = new AbortController();
    this.activeController = controller;
    this.activeTaskId = taskId;
    try {
    const snapshot = await this.taskStore.load(taskId);
    const objective = snapshot.objective;
    if (!objective || typeof objective.originalRequest !== "string") throw new Error("Saved task objective is invalid.");
    if (snapshot.workspaceRoot !== path.resolve(this.root)) throw new Error("This saved task belongs to a different or unverified workspace.");
    assertProviderIdentity(this.providerIdentity, snapshot.providerIdentity);
    const executor = new ToolExecutor({
      root: this.root, commandApproval: this.allowTests ? (this.commandApprovalProvider || true) : false,
      networkApproval: this.allowNetwork ? (this.networkApprovalProvider || false) : false,
      signal: controller.signal, authorizedRoots: this.authorizedRoots, authorizedRootsProvider: this.authorizedRootsProvider
    });
    const orchestrator = new AgentOrchestrator({ model: this.model, executor });
    const callerEvent = options.onEvent;
    const result = await orchestrator.run(objective, {
      ...options,
      signal: controller.signal,
      resumeSnapshot: snapshot,
      onEvent: async event => {
        this.activeTaskId = event.task?.id || this.activeTaskId;
        try { await this.taskStore.save({ ...event.task, workspaceRoot: path.resolve(this.root), ...(this.providerIdentity ? { providerIdentity: this.providerIdentity } : {}) }); }
        catch (error) { this.persistenceWarning = "Task checkpoint could not be saved: " + error.message; }
        if (typeof callerEvent === "function") await callerEvent(event);
      }
    });
    if (result.proposal && this.proposalEngine) result.reviewProposal = await this.stageProposal(result.proposal, result.task?.plan || []);
    if (result.task) {
      try { await this.taskStore.save({ ...result.task, workspaceRoot: path.resolve(this.root), ...(this.providerIdentity ? { providerIdentity: this.providerIdentity } : {}) }); }
      catch (error) { result.persistenceWarning = "Task result could not be saved: " + error.message; }
    }
    return { ...result, objective, ...(this.persistenceWarning ? { persistenceWarning: this.persistenceWarning } : {}) };
    } finally {
      if (this.activeController === controller) {
        this.activeController = null;
        this.activeTaskId = null;
      }
    }
  }

  async listResumableTasks() {
    if (!this.taskStore) return [];
    const resumable = new Set(["failed", "partially_completed", "investigating", "testing", "recovering", "executing", "cancelled", "planning", "ready"]);
    const ids = await this.taskStore.list();
    const tasks = [];
    for (const id of ids) {
      try {
        const snapshot = await this.taskStore.load(id);
        if (snapshot.workspaceRoot !== path.resolve(this.root) || !resumable.has(snapshot.status) ||
            !Array.isArray(snapshot.conversation) || !snapshot.conversation.length) continue;
        tasks.push({ id, status: snapshot.status, originalRequest: snapshot.objective?.originalRequest || "Saved task",
          updatedAt: snapshot.updatedAt || snapshot.createdAt || "" });
      } catch {}
    }
    return tasks.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  async stageProposal(proposal, plan) {
    const root = await fs.realpath(this.root);
    const snapshots = [];
    for (const change of proposal.changes) {
      const currentRoots = this.authorizedRootsProvider ? await this.authorizedRootsProvider() : this.authorizedRoots;
      const target = await resolveAccessiblePath(root, change.path, currentRoots, true);
      const absolute = target.absolute;
      await assertParentInside(target.root, absolute);
      let originalHash = null;
      let originalContent = null;
      try {
        const leaf = await fs.lstat(absolute);
        if (leaf.isSymbolicLink()) throw new Error("Proposed destination cannot be a symbolic link.");
        const real = await fs.realpath(absolute);
        const existingRelative = path.relative(target.root, real);
        if (existingRelative.startsWith("..") || path.isAbsolute(existingRelative)) throw new Error("Proposed file escapes its authorized folder.");
        const stat = await fs.stat(real);
        if (!stat.isFile() || stat.size > 120000) throw new Error("Existing file is too large to replace.");
        const bytes = await fs.readFile(real);
        originalHash = crypto.createHash("sha256").update(bytes).digest("hex");
        originalContent = bytes.toString("utf8");
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      snapshots.push({ path: target.relativePath, displayPath: target.displayPath, grantId: target.grantId,
        content: change.content, originalHash, originalContent });
    }
    let testSelection = null;
    const workspaceChanges = proposal.changes.filter(change => !change.path.replace(/\\/g, "/").startsWith("@external/")).map(change => change.path);
    if (workspaceChanges.length) {
      try { testSelection = await recommendRelevantTests(root, workspaceChanges); }
      catch (error) {
        testSelection = { files: [], reasons: [], fallbackToAllTests: true, method: "unavailable",
          scannedFiles: 0, truncated: true,
          note: "Automatic test recommendations could not be generated: " + error.message };
      }
    } else {
      testSelection = await recommendRelevantTests(root, proposal.changes.map(change => change.path));
    }
    const token = crypto.randomUUID();
    this.proposalEngine.pending.set(token, { root, snapshots, expiresAt: Date.now() + 15 * 60 * 1000 });
    return { token, summary: proposal.summary, plan: plan.map(step => step.title), fileCount: snapshots.length,
      changes: snapshots.map(item => ({ path: item.displayPath, content: item.content, before: item.originalContent })),
      testSelection };
  }
}

module.exports = { AgentRuntime, assertProviderIdentity };
