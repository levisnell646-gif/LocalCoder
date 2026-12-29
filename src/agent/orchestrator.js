const { extractJson } = require("./agent-engine");
const { assertObjectivePreserved } = require("./objective-engine");
const { createInitialPlan, validatePlan } = require("./planner");
const { TaskState } = require("./task-state");
const { getToolDefinitions, getTool } = require("./tool-registry");

const MAX_ITERATIONS = 32;
const MAX_CONSECUTIVE_MODEL_ERRORS = 2;

function validateModelDecision(raw) {
  const value = typeof raw === "string" ? extractJson(raw) : raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Model response must be a JSON object.");
  if (value.type === "tool_call") {
    if (typeof value.tool !== "string" || !getTool(value.tool)) throw new Error("Model requested an unknown tool.");
    if (!value.arguments || typeof value.arguments !== "object" || Array.isArray(value.arguments)) throw new Error("Tool arguments must be an object.");
    return { type: "tool_call", tool: value.tool, arguments: value.arguments };
  }
  if (value.type === "final") {
    if (typeof value.summary !== "string" || !value.summary.trim()) throw new Error("Final response needs a summary.");
    if (!Array.isArray(value.acceptanceEvidence)) throw new Error("Final response needs an acceptance evidence array.");
    return { type: "final", summary: value.summary.trim(), acceptanceEvidence: value.acceptanceEvidence };
  }
  throw new Error("Model response type must be tool_call or final.");
}

function requestRequiresCodeProposal(objective) {
  const request = String(objective?.originalRequest || "");
  return /\b(implement|create|add|build|fix|change|modify|update|refactor|remove|delete|write|integrate|replace|rename|optimi[sz]e|extend|introduce|generate|convert|migrate|upgrade|port|make)\b/i.test(request);
}

class AgentOrchestrator {
  constructor({ model, executor, maxIterations = MAX_ITERATIONS } = {}) {
    if (!model || typeof model.respond !== "function") throw new Error("A model adapter with respond() is required.");
    if (!executor || typeof executor.execute !== "function") throw new Error("A tool executor is required.");
    this.model = model;
    this.executor = executor;
    this.maxIterations = Math.min(Math.max(maxIterations, 1), MAX_ITERATIONS);
    this.activeTasks = new Map();
  }

  cancel(taskId) {
    const task = this.activeTasks.get(taskId);
    if (!task) return false;
    task.cancel();
    return true;
  }

  async run(objective, { onEvent = () => {}, resumeSnapshot = null, signal } = {}) {
    assertObjectivePreserved(objective);
    if (objective.status === "needs_clarification") return { status: "needs_clarification", objective, questions: objective.ambiguities };
    const task = resumeSnapshot ? TaskState.restore(resumeSnapshot) : new TaskState(objective);
    if (task.objective.originalRequest !== objective.originalRequest) throw new Error("Resume objective does not match the saved task.");
    this.executor.taskState = task;
    this.activeTasks.set(task.id, task);
    task.plan = task.plan.length ? validatePlan(task.plan, objective) : validatePlan(createInitialPlan(objective), objective);
    task.transition("investigating");
    const messages = task.conversation.length ? structuredClone(task.conversation) : [{ role: "user", content: JSON.stringify({
      originalRequest: objective.originalRequest,
      canonicalObjective: objective.canonicalObjective,
      requirements: objective.requirements,
      constraints: objective.constraints,
      exclusions: objective.exclusions,
      acceptanceCriteria: objective.acceptanceCriteria,
      plan: task.plan,
      instruction: "Investigate the project, ground all conclusions in tool evidence, use tools as needed, submit code only through propose_changes, and finish with criterion-by-criterion evidence. Do not claim completion without verification."
    }) }];
    task.conversation = structuredClone(messages);
    if (resumeSnapshot?.proposedChanges?.length) {
      this.executor.proposal = { summary: "Resumed staged proposal", changes: structuredClone(resumeSnapshot.proposedChanges) };
    }
    const recentCalls = new Map();
    let consecutiveErrors = 0;
    let previousIncompleteFinal = null;
    const emit = async event => {
      try { await onEvent({ ...event, task: task.snapshot() }); }
      catch (error) { task.recordError(error, "event_listener"); }
    };
    try {
      await emit({ type: "task_started" });
      while (task.iteration < this.maxIterations) {
        if (signal?.aborted && !task.cancelled) task.cancel();
        if (task.cancelled) return { status: "cancelled", task: task.snapshot(), proposal: this.executor.proposal };
        task.iteration += 1;
        await emit({ type: "iteration", iteration: task.iteration });
        let decision;
        try {
          const raw = await this.model.respond({
            messages, tools: getToolDefinitions(), task: task.snapshot(), signal,
            onChunk: chunk => emit({ type: "model_chunk", chunk })
          });
          decision = validateModelDecision(raw);
          consecutiveErrors = 0;
        } catch (error) {
          task.recordError(error, "model_protocol");
          consecutiveErrors += 1;
          if (consecutiveErrors >= MAX_CONSECUTIVE_MODEL_ERRORS) throw error;
          messages.push({ role: "user", content: "Your previous response was invalid: " + error.message + ". Return one valid tool_call or final JSON object." });
          task.conversation = structuredClone(messages);
          await emit({ type: "checkpoint" });
          continue;
        }
        if (decision.type === "tool_call") {
          const signature = decision.tool + ":" + JSON.stringify(decision.arguments);
          const count = (recentCalls.get(signature) || 0) + 1;
          recentCalls.set(signature, count);
          if (count > 2) {
            const result = { error: "Repeated identical tool call blocked after two attempts." };
            messages.push({ role: "assistant", content: JSON.stringify(decision) }, { role: "user", content: JSON.stringify({ toolResult: result }) });
            task.recordAction({ type: "blocked_tool", tool: decision.tool, arguments: decision.arguments, success: false });
            task.conversation = structuredClone(messages);
            await emit({ type: "checkpoint" });
            continue;
          }
          await emit({ type: "tool_start", tool: decision.tool, iteration: task.iteration });
          let result;
          try {
            if (decision.tool === "run_tests") task.transition("testing");
            result = await this.executor.execute(decision.tool, decision.arguments);
            if (decision.tool === "run_tests") task.transition("investigating");
            if (decision.tool === "propose_changes" || decision.tool === "propose_edits") {
              task.proposedChanges = this.executor.proposal?.changes || [];
              task.transition("awaiting_approval");
            }
            await emit({ type: "tool_complete", tool: decision.tool, result });
          } catch (error) {
            task.recordError(error, "tool:" + decision.tool);
            result = { error: error.message };
            await emit({ type: "tool_error", tool: decision.tool, error: error.message });
            if (task.status === "testing") task.transition("investigating");
          }
          messages.push(
            { role: "assistant", content: JSON.stringify(decision) },
            { role: "user", content: JSON.stringify({ toolResult: { tool: decision.tool, result } }) }
          );
          task.conversation = structuredClone(messages);
          await emit({ type: "checkpoint" });
          continue;
        }
        let evidence;
        try {
          evidence = validateAcceptanceEvidence(decision.acceptanceEvidence, objective);
        } catch (error) {
          task.recordObservation({ type: "invalid_model_evidence", summary: error.message });
          messages.push(
            { role: "assistant", content: JSON.stringify(decision) },
            { role: "user", content: JSON.stringify({
              verificationFeedback: { invalidAcceptanceEvidence: error.message },
              instruction: "Your acceptanceEvidence was invalid. Use only the exact criterionId values supplied in the original objective, include each criterion exactly once, and use only passed, failed, or unverified. Correct the response and continue; do not terminate the task."
            }) }
          );
          task.conversation = structuredClone(messages);
          await emit({ type: "verification_incomplete", iteration: task.iteration, reason: "invalid_model_evidence" });
          await emit({ type: "checkpoint" });
          continue;
        }
        const proposal = this.executor.proposal;
        const proposalRequired = requestRequiresCodeProposal(objective);
        const verification = verifyAcceptanceEvidence(objective, evidence, task.testResults, task.observations, {
          proposalRequired,
          proposalPresent: Boolean(proposal?.changes?.length)
        });
        if (!verification.complete) {
          const incompleteSignature = JSON.stringify(decision);
          if (incompleteSignature === previousIncompleteFinal) {
            task.transition("partially_completed");
            task.recordObservation({ type: "verification_stalled", summary: decision.summary, verification });
            await emit({ type: "checkpoint" });
            return {
              status: "partially_completed",
              summary: "The model repeated an incomplete final response without adding evidence or making progress.",
              evidence, verification, proposal, task: task.snapshot()
            };
          }
          previousIncompleteFinal = incompleteSignature;
          task.recordObservation({ type: "verification_feedback", summary: decision.summary, evidence, verification });
          messages.push(
            { role: "assistant", content: JSON.stringify(decision) },
            { role: "user", content: JSON.stringify({
              verificationFeedback: {
                criteria: verification.criteria,
                testsFailed: verification.testsFailed,
                latestTestResults: task.testResults,
                proposalRequired: verification.proposalRequired,
                proposalPresent: verification.proposalPresent,
                missingProposal: verification.missingProposal
              },
              instruction: verification.missingProposal
                ? "This is a code-change request. You cannot finish without staging a proposal. Read the relevant source files, make the requested changes using propose_edits or propose_changes, validate the proposal, and then provide exact evidence. Do not list the directory again."
                : "Your final response was premature. Continue investigating, make the requested changes through the proposal tools, run the required validation, and then provide exact evidence for every acceptance criterion. A directory listing or an unverified claim is not sufficient."
            }) }
          );
          task.conversation = structuredClone(messages);
          await emit({ type: "verification_incomplete", iteration: task.iteration, criteria: verification.criteria });
          await emit({ type: "checkpoint" });
          continue;
        }
        const status = proposal ? "awaiting_approval" : "completed";
        task.transition(status);
        task.recordObservation({ type: "final_summary", summary: decision.summary, evidence, verification });
        return { status, summary: decision.summary, evidence, verification, proposal, task: task.snapshot() };
      }
      task.transition("partially_completed");
      return { status: "partially_completed", summary: "Stopped at the configured iteration limit before all acceptance criteria were verified.", task: task.snapshot(), proposal: this.executor.proposal };
    } catch (error) {
      if (signal?.aborted && !task.cancelled) task.cancel();
      if (task.cancelled) {
        task.recordObservation({ type: "cancellation", reason: "The user requested cancellation." });
        return { status: "cancelled", task: task.snapshot(), proposal: this.executor.proposal };
      }
      task.recordError(error, "orchestrator");
      if (task.status !== "cancelled") task.transition("failed");
      return { status: "failed", error: error.message, task: task.snapshot(), proposal: this.executor.proposal };
    } finally {
      this.activeTasks.delete(task.id);
    }
  }
}

function validateAcceptanceEvidence(evidence, objective) {
  if (!Array.isArray(evidence)) throw new Error("Acceptance evidence must be an array.");
  const known = new Set(objective.acceptanceCriteria.map(item => item.id));
  const seen = new Set();
  return evidence.map(item => {
    if (!item || !known.has(item.criterionId) || seen.has(item.criterionId)) throw new Error("Evidence references an unknown or duplicate criterion.");
    if (!["passed", "failed", "unverified"].includes(item.status) || typeof item.evidence !== "string") throw new Error("Invalid acceptance evidence.");
    seen.add(item.criterionId);
    return { criterionId: item.criterionId, status: item.status, evidence: item.evidence };
  });
}

function verifyAcceptanceEvidence(objective, evidence, testResults = [], observations = [], {
  proposalRequired = false,
  proposalPresent = false
} = {}) {
  const byId = new Map(evidence.map(item => [item.criterionId, item]));
  const observedCorpus = JSON.stringify({ observations, testResults });
  const criteria = objective.acceptanceCriteria.map(criterion => {
    const item = byId.get(criterion.id);
    const claimedStatus = item?.status || "unverified";
    const citedEvidence = typeof item?.evidence === "string" ? item.evidence.trim() : "";
    const evidenceObserved = Boolean(citedEvidence) && observedCorpus.includes(citedEvidence);
    const status = claimedStatus === "passed" && !evidenceObserved ? "unverified" : claimedStatus;
    return { id: criterion.id, description: criterion.description, status, evidence: citedEvidence || "No evidence supplied.", evidenceObserved };
  });
  const latestByCommand = new Map();
  for (const result of testResults) if (result && typeof result.command === "string") latestByCommand.set(result.command, result);
  const testsFailed = [...latestByCommand.values()].some(result => result.passed === false);
  const allPassed = criteria.every(item => item.status === "passed") && !testsFailed;
  const missingProposal = proposalRequired && !proposalPresent;
  return {
    complete: allPassed && !missingProposal,
    criteria,
    testsFailed,
    testsRun: testResults.length,
    proposalRequired,
    proposalPresent,
    missingProposal
  };
}

module.exports = { AgentOrchestrator, validateModelDecision, validateAcceptanceEvidence, verifyAcceptanceEvidence, requestRequiresCodeProposal, MAX_ITERATIONS };
