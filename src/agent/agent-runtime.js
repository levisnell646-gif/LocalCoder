const path = require("node:path");
const { createObjectiveDraft } = require("./objective-engine");
const { OllamaModel } = require("./ollama-model");
const { ToolExecutor } = require("./tool-executor");
const { AgentOrchestrator } = require("./orchestrator");
const { TaskStore } = require("./task-store");

class AgentRuntime {
  constructor({ root, model, taskDirectory, allowTests = false, modelAdapter } = {}) {
    if (!root) throw new Error("Choose a workspace before starting an agent task.");
    this.root = root;
    this.model = modelAdapter || new OllamaModel({ model });
    this.taskStore = taskDirectory ? new TaskStore(path.resolve(taskDirectory)) : null;
    this.allowTests = allowTests === true;
  }

  async run(request, options = {}) {
    const draft = createObjectiveDraft(request);
    const objective = await this.model.analyzeObjective(draft);
    if (objective.status === "needs_clarification") return { status: "needs_clarification", objective, questions: objective.ambiguities };
    const executor = new ToolExecutor({ root: this.root, commandApproval: this.allowTests });
    const orchestrator = new AgentOrchestrator({ model: this.model, executor });
    const result = await orchestrator.run(objective, options);
    if (this.taskStore && result.task) {
      try { await this.taskStore.save(result.task); }
      catch (error) { result.persistenceWarning = "Task result could not be saved: " + error.message; }
    }
    return { ...result, objective };
  }
}

module.exports = { AgentRuntime };
