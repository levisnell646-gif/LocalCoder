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

// The immutable user request is the authority for task intent. Model-generated
// analysis may not grant permission or replace an explicit user restriction.
function classifyRequestIntent(request) {
  const text = String(request || "");
  const explicitlyReadOnly = /\b(read[- ]only|inspection[- ]only|review[- ]only|analysis[- ]only)\b/i.test(text) ||
    /\b(?:do not|don't|must not|never)\s+(?:(?:propose|make|apply|stage)\s+or\s+)?(?:write|modify|change|edit)\s+(?:(?:any|the)\s+)?(?:files?|anything)\b/i.test(text) ||
    /\bwithout\s+(?:writing|modifying|changing|editing)\s+(?:any\s+)?(?:files?|anything)\b|\bno\s+(?:file\s+)?(?:edits|modifications|changes)\b(?!\s+(?:to|in|of)\b)/i.test(text);
  const repairAction = /(?:^|[.!?;,\n]\s*|\b(?:and|then)\s+|\b(?:want|need|ask)\s+you\s+to\s+)(?:(?:please|automatically|autonomously|also|can you|could you)\s+)*repair\b/i.test(text) &&
    !/\b(?:do not|don't|must not|never)\s+repair\b|\bwithout repairing\b/i.test(text);
  const codeAction = /\b(implement|create|add|build|fix|change|modify|update|refactor|remove|delete|write|integrate|replace|rename|optimi[sz]e|extend|introduce|generate|convert|migrate|upgrade|port|make)\b/i.test(text) || repairAction;
  const requiresCodeProposal = !explicitlyReadOnly && codeAction;
  const commandsForbidden = /\bdo not run (?:any )?commands?\b|\bdo not run tests?\b|\bno commands? or tests?\b|\bwithout running (?:any )?(?:commands?|tests?)\b/i.test(text);
  const requestsTests = /\b(?:run|execute) (?:the |existing |all |actual )?tests?\b|\btest (?:the |actual |its |all )?(?:actual |existing )?(?:application|functionality|behavior|code|implementation)\b/i.test(text);
  return {explicitlyReadOnly,requiresCodeProposal,commandsForbidden,requestsTests,
    inspectAndRepair: requiresCodeProposal && repairAction && /\b(?:inspect|investigate|diagnose|identify|review|audit|read)\b/i.test(text)};
}

module.exports = { createObjectiveDraft, establishObjective, assertObjectivePreserved, classifyRequestIntent };
