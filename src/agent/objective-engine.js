const crypto = require("node:crypto");

function createObjectiveDraft(request) {
  if (typeof request !== "string" || !request.trim() || request.length > 8000) {
    throw new Error("A non-empty task request under 8,000 characters is required.");
  }
  return {
    id: crypto.randomUUID(),
    originalRequest: request,
    canonicalObjective: null,
    requirements: [],
    constraints: [],
    exclusions: [],
    acceptanceCriteria: [],
    ambiguities: [],
    status: "needs_analysis",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function establishObjective(draft, analysis) {
  if (!draft || typeof draft.originalRequest !== "string") throw new Error("A valid task draft is required.");
  if (!analysis || typeof analysis.canonicalObjective !== "string" || !analysis.canonicalObjective.trim()) {
    throw new Error("The objective analysis must include a canonical objective.");
  }
  const list = (value, name, max = 40) => {
    // Some local models emit an empty string for an empty structured list.
    // Normalize that harmless variant, while rejecting other malformed types.
    if (value === undefined || value === null || value === "") return [];
    if (typeof value === "string" && /^(?:none|no(?:ne)?|n\/a|not applicable|no ambiguities|no constraints|no exclusions)$/i.test(value.trim())) return [];
    if (typeof value === "string") value = [value];
    if (Array.isArray(value)) value = value.filter(item => typeof item !== "string" || item.trim());
    if (!Array.isArray(value) || value.length > max || !value.every(item => typeof item === "string" && item.trim())) {
      throw new Error("Invalid " + name + ": expected a string list; received " + JSON.stringify(value).slice(0, 160) + ".");
    }
    return value.map(item => item.trim());
  };
  const criteria = Array.isArray(analysis.acceptanceCriteria) ? analysis.acceptanceCriteria : [];
  if (!criteria.length || criteria.length > 30) throw new Error("At least one and no more than 30 acceptance criteria are required.");
  const ids = new Set();
  const acceptanceCriteria = criteria.map((criterion, index) => {
    if (!criterion || typeof criterion.description !== "string" || !criterion.description.trim()) {
      throw new Error("Every acceptance criterion needs a description.");
    }
    const id = typeof criterion.id === "string" && criterion.id.trim() ? criterion.id.trim() : "AC-" + (index + 1);
    if (ids.has(id)) throw new Error("Acceptance criterion identifiers must be unique.");
    ids.add(id);
    const verification = typeof criterion.verification === "string" ? criterion.verification.trim() : "";
    if (!verification) throw new Error("Every acceptance criterion needs a verification method.");
    return { id, description: criterion.description.trim(), verification, status: "pending", evidence: [] };
  });
  const requirements = list(analysis.requirements, "requirements");
  const constraints = list(analysis.constraints, "constraints");
  const exclusions = list(analysis.exclusions, "exclusions");
  const ambiguities = list(analysis.ambiguities, "ambiguities");
  return {
    ...draft,
    canonicalObjective: analysis.canonicalObjective.trim(),
    requirements,
    constraints,
    exclusions,
    ambiguities,
    acceptanceCriteria,
    status: ambiguities.length ? "needs_clarification" : "ready",
    updatedAt: new Date().toISOString()
  };
}

function assertObjectivePreserved(task) {
  if (!task || typeof task.originalRequest !== "string" || !task.originalRequest.trim()) {
    throw new Error("The original request is missing.");
  }
  if (!task.canonicalObjective || !Array.isArray(task.acceptanceCriteria) || !task.acceptanceCriteria.length) {
    throw new Error("The objective has not been established.");
  }
  return true;
}

module.exports = { createObjectiveDraft, establishObjective, assertObjectivePreserved };
