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
  const quotePattern = String.raw\`(["'\\x60])([^"'\\x60\\r\\n]{1,256})\\1\`;
  const isNegative = value => /\\b(?:do\\s+not|don't|never|must\\s+not|should\\s+not|avoid|without)\\b/i.test(value);
  const add = (type, value, start, end) => {
    const key = type + ":" + value;
    if (seen.has(key)) return;
    seen.add(key);
    matches.push({ type, value, start, end });
  };

  for (const stream of ["stdout", "stderr"]) {
    const beforeStream = new RegExp(
      "\\\\b" + stream + "\\\\b[^\\\\r\\\\n]{0,120}?" + quotePattern,
      "gi"
    );
    for (const match of text.matchAll(beforeStream)) {
      const value = match[2].trim();
      const quoteOffset = match[0].lastIndexOf(match[2]);
      const prefix = match[0].slice(0, quoteOffset);
      const context = text.slice(Math.max(0, match.index - 48), Math.min(text.length, match.index + match[0].length + 48));
      if (!value || isNegative(context) ||
          !/(?:contain|include|equal|exactly|should\\s+be|must\\s+be|is|:|=)/i.test(prefix)) continue;
      const exact = /(?:exactly|equals?|equal|is\\s+exactly)/i.test(prefix);
      const start = match.index + quoteOffset;
      add(stream + (exact ? "_equals" : "_contains"), value, start, start + match[2].length);
    }

    const beforeStreamSuffix = new RegExp(
      quotePattern + "[^\\\\r\\\\n]{0,80}?\\\\b(?:to|on)\\\\s+" + stream + "\\\\b",
      "gi"
    );
    for (const match of text.matchAll(beforeStreamSuffix)) {
      const value = match[2].trim();
      const literalOffset = match[0].lastIndexOf(match[2]);
      const prefix = text.slice(Math.max(0, match.index - 100), match.index);
      const context = text.slice(Math.max(0, match.index - 48), Math.min(text.length, match.index + match[0].length + 48));
      if (!value || isNegative(context) ||
          !/\\b(?:print|prints|output|outputs|emit|emits|write|writes|produce|produces|send|sends)\\b/i.test(prefix)) continue;
      const exact = /(?:exactly|equals?|equal)/i.test(prefix);
      const start = match.index + literalOffset;
      add(stream + (exact ? "_equals" : "_contains"), value, start, start + match[2].length);
    }
  }

  const exitCode = /\\b(?:exit\\s+(?:code|status)|return\\s+code)\\s*(?:(?:should|must|will)\\s+be\\s+|(?:is|of)\\s+|[=:]\\s*)?(\\d{1,3})\\b/gi;
  for (const match of text.matchAll(exitCode)) {
    const context = text.slice(Math.max(0, match.index - 48), Math.min(text.length, match.index + match[0].length + 48));
    if (isNegative(context)) continue;
    const offset = match[0].lastIndexOf(match[1]);
    const start = match.index + offset;
    const value = Number(match[1]);
    if (value < 0 || value > 255) continue;
    add("exit_code", value, start, start + match[1].length);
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
      ? "Run the completed application and verify the process exits with code " + item.value + "."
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
  const acceptanceCriteria = [...modelAcceptanceCriteria, ...explicit.criteria.map(item => ({
    ...item, status: "pending", evidence: []
  }))];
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
    applicationAssertions: explicit.assertions,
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
