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
    applicationAssertions: [],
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
    if (!Array.isArray(value) || value.length > max || !value.every(item => typeof item === "string" && item.trim())) {
      throw new Error("Invalid " + name + ".");
    }
    return value.map(item => item.trim());
  };
  const criteria = Array.isArray(analysis.acceptanceCriteria) ? analysis.acceptanceCriteria : [];
  if (!criteria.length || criteria.length > 30) throw new Error("At least one and no more than 30 acceptance criteria are required.");
  const ids = new Set();
  const applicationAssertionTypes = new Set(["exit_code", "stdout_equals", "stdout_contains", "stderr_equals", "stderr_contains"]);
  const rawApplicationAssertions = analysis.applicationAssertions === undefined ? [] : analysis.applicationAssertions;
  if (!Array.isArray(rawApplicationAssertions) || rawApplicationAssertions.length > 16) {
    throw new Error("applicationAssertions must be an array containing no more than 16 frozen checks.");
  }
  const criterionIds = new Set(criteria.map((criterion, index) =>
    typeof criterion?.id === "string" && criterion.id.trim() ? criterion.id.trim() : "AC-" + (index + 1)
  ));
  const applicationAssertionIds = new Set();
  let applicationAssertionBytes = 0;
  const applicationAssertions = rawApplicationAssertions.map((assertion, index) => {
    if (!assertion || typeof assertion !== "object" || Array.isArray(assertion) ||
        typeof assertion.id !== "string" || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/i.test(assertion.id) ||
        applicationAssertionIds.has(assertion.id) ||
        typeof assertion.criterionId !== "string" || !criterionIds.has(assertion.criterionId) ||
        !applicationAssertionTypes.has(assertion.type)) {
      throw new Error("Invalid pre-implementation application assertion at index " + index + ".");
    }
    applicationAssertionIds.add(assertion.id);
    if (assertion.type === "exit_code") {
      if (!Number.isInteger(assertion.value) || assertion.value < 0 || assertion.value > 255) {
        throw new Error("A frozen application exit_code must be an integer from 0 to 255.");
      }
    } else if (typeof assertion.value !== "string" || !assertion.value.trim() ||
               assertion.value.includes("\0") || Buffer.byteLength(assertion.value, "utf8") > 8192) {
      throw new Error("A frozen application text expectation must be a non-empty NUL-free string under 8 KB.");
    }
    const literal = String(assertion.value);
    if (assertion.type === "exit_code") {
      const exitPhrase = new RegExp("\\b(?:exit\\s+(?:code|status)|return\\s+code)\\s*(?:is|of|=|:)?\\s*" + literal + "\\b", "i");
      if (!exitPhrase.test(draft.originalRequest)) {
        throw new Error("An exit_code oracle requires an explicit exit code or exit status in the original user request.");
      }
    } else if (!draft.originalRequest.toLocaleLowerCase().includes(literal.toLocaleLowerCase())) {
      throw new Error("Application expectations must be literal values explicitly present in the original user request.");
    }
    applicationAssertionBytes += Buffer.byteLength(literal, "utf8");
    if (applicationAssertionBytes > 16384) throw new Error("Frozen application expectations exceed the 16 KB combined limit.");
    return { id: assertion.id, criterionId: assertion.criterionId, type: assertion.type, value: assertion.value };
  });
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
  return {
    ...draft,
    canonicalObjective: analysis.canonicalObjective.trim(),
    requirements: list(analysis.requirements || [], "requirements"),
    constraints: list(analysis.constraints || [], "constraints"),
    exclusions: list(analysis.exclusions || [], "exclusions"),
    ambiguities: list(analysis.ambiguities || [], "ambiguities"),
    acceptanceCriteria,
    applicationAssertions,
    status: (analysis.ambiguities || []).length ? "needs_clarification" : "ready",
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
