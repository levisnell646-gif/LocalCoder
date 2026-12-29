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

function extractExplicitApplicationAssertions(originalRequest) {
  const text = originalRequest;
  const matches = [];
  const seen = new Set();
  const negative = /\b(?:do\s+not|don't|never|must\s+not|should\s+not|avoid|without)\b/i;
  const add = (type, value, start) => {
    if (!value || !value.trim()) return;
    const end = start + value.length;
    const key = type + ":" + start + ":" + end;
    if (seen.has(key)) return;
    seen.add(key);
    matches.push({ type, value, start, end });
  };

  const beforeStream = /\b(stdout|stderr)\b[^\r\n]{0,120}?\b(contains?|includes?|equals?|equal|exactly|is exactly|should be|must be)\s*(["'])([^"'\r\n]{1,256})\3/gi;
  for (const match of text.matchAll(beforeStream)) {
    const lineStart = text.lastIndexOf("\n", match.index) + 1;
    const lineEnd = text.indexOf("\n", match.index);
    const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
    if (negative.test(line)) continue;
    const operator = match[2].toLowerCase();
    const type = /exactly|equals?|equal|should be|must be/.test(operator)
      ? match[1].toLowerCase() + "_equals"
      : match[1].toLowerCase() + "_contains";
    const value = match[4];
    const valueOffset = match[0].lastIndexOf(value);
    add(type, value, match.index + valueOffset);
  }

  const afterStream = /\b(?:print|prints|output|outputs|emit|emits|write|writes|produce|produces|send|sends)\b[^\r\n]{0,80}?["']([^"'\r\n]{1,256})["'][^\r\n]{0,80}?\bto\s+(stdout|stderr)\b/gi;
  for (const match of text.matchAll(afterStream)) {
    const lineStart = text.lastIndexOf("\n", match.index) + 1;
    const lineEnd = text.indexOf("\n", match.index);
    const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
    if (negative.test(line)) continue;
    const value = match[1];
    const valueOffset = match[0].indexOf(value);
    add(match[2].toLowerCase() + "_contains", value, match.index + valueOffset);
  }

  const exitCode = /\b(?:exit(?:\s+with)?\s+(?:code|status)|return\s+code)\s*(?:(?:should|must|will)\s+be\s+|(?:is|of)\s+|[=:]\s*)?(\d{1,3})\b/gi;
  for (const match of text.matchAll(exitCode)) {
    const lineStart = text.lastIndexOf("\n", match.index) + 1;
    const lineEnd = text.indexOf("\n", match.index);
    const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
    if (negative.test(line)) continue;
    const value = Number(match[1]);
    if (value < 0 || value > 255) continue;
    const valueOffset = match[0].lastIndexOf(match[1]);
    add("exit_code", value, match.index + valueOffset);
  }

  matches.sort((a, b) => a.start - b.start);
  if (matches.length > 16) throw new Error("The original request contains more than 16 explicit application output expectations.");
  const criteria = [];
  const assertions = [];
  for (let index = 0; index < matches.length; index++) {
    const item = matches[index];
    const criterionId = "USER-AC-" + (index + 1);
    const assertionId = "USER-APP-" + (index + 1);
    const description = item.type === "exit_code"
      ? "The original request explicitly requires exit code " + item.value + "."
      : "The original request explicitly requires " + item.type.split("_")[0] + " to " +
        (item.type.endsWith("_equals") ? "equal " : "contain ") + JSON.stringify(item.value) + ".";
    const verification = item.type === "exit_code"
      ? "Run the completed application and verify it exits with code " + item.value + "."
      : "Capture the complete " + item.type.split("_")[0] + " and compare it with the exact literal at original request characters " + item.start + "–" + item.end + ".";
    criteria.push({ id: criterionId, description, verification, provenance: "original-user-request" });
    assertions.push({
      id: assertionId, criterionId, type: item.type, value: item.value,
      provenance: "original-user-request", sourceStart: item.start, sourceEnd: item.end
    });
  }
  return { criteria, assertions };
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
  const rawCriteria = Array.isArray(analysis.acceptanceCriteria) ? analysis.acceptanceCriteria : [];
  if (!rawCriteria.length || rawCriteria.length > 30) throw new Error("At least one and no more than 30 acceptance criteria are required.");
  const ids = new Set();
  const modelAcceptanceCriteria = rawCriteria.map((criterion, index) => {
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

  // Acceptance oracles are extracted locally from typed literals in the original
  // request. The objective model cannot author, edit, or upgrade these checks.
  const explicit = extractExplicitApplicationAssertions(draft.originalRequest);
  const reservedCriterionIds = new Set(modelAcceptanceCriteria.map(item => item.id));
  const oracleCriterionIds = new Map();
  const oracleCriteria = explicit.criteria.map(item => {
    let id = item.id;
    while (reservedCriterionIds.has(id)) id = "USER-" + id;
    reservedCriterionIds.add(id);
    oracleCriterionIds.set(item.id, id);
    return { ...item, id, status: "pending", evidence: [] };
  });
  const applicationAssertions = explicit.assertions.map(item => ({
    ...item, criterionId: oracleCriterionIds.get(item.criterionId)
  }));
  const acceptanceCriteria = [...modelAcceptanceCriteria, ...oracleCriteria];
  if (acceptanceCriteria.length > 30) {
    throw new Error("The objective plus explicit application oracle exceeds the 30 acceptance-criterion limit.");
  }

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

module.exports = { createObjectiveDraft, establishObjective, assertObjectivePreserved, extractExplicitApplicationAssertions };
