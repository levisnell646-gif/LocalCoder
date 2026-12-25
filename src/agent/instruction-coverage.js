const { extractJson } = require("./agent-engine");
const { establishObjective } = require("./objective-engine");

// Keep the original request intact. Split only at conservative, visible clause
// boundaries, not at dots inside paths, versions, or decimal numbers.
function requestClauses(request) {
  const clauses = [];
  for (const line of request.split(/\r?\n/)) {
    const pieces = line.split(/(?<=[.!?;])\s+(?=\S)/u).map(text => text.trim()).filter(Boolean);
    for (let i = 0; i < pieces.length; i++) {
      // A numbered list marker is not a separate user instruction.
      if (/^\d+\.$/.test(pieces[i]) && i + 1 < pieces.length) {
        clauses.push(pieces[i] + " " + pieces[++i]);
      } else {
        clauses.push(pieces[i]);
      }
    }
  }
  return clauses;
}

const clauseSchema = {
  type: "object",
  properties: {
    items: { type: "array", items: {
      type: "object",
      properties: {
        id: { type: "integer" },
        kind: { type: "string", enum: ["action", "restriction", "context"] },
        meaning: { type: "string" },
        check: { type: "string" },
        question: { type: "string" }
      },
      required: ["id", "kind", "meaning", "check", "question"],
      additionalProperties: false
    } }
  },
  required: ["items"], additionalProperties: false
};

function checkedClauseAnalysis(draft, clauses, raw) {
  const parsed = extractJson(raw);
  if (!Array.isArray(parsed?.items) || parsed.items.length !== clauses.length) {
    throw new Error("The model must analyze every numbered instruction exactly once.");
  }
  const items = new Map();
  for (const item of parsed.items) {
    if (!item || !Number.isInteger(item.id) || item.id < 1 ||
        item.id > clauses.length || items.has(item.id)) {
      throw new Error("Missing, duplicate, or unknown instruction identifier.");
    }
    if (!["action", "restriction", "context"].includes(item.kind) ||
        typeof item.meaning !== "string" || !item.meaning.trim() ||
        typeof item.check !== "string" || !item.check.trim() ||
        typeof item.question !== "string" ||
        [item.meaning, item.check, item.question].some(value => value.length > 800)) {
      throw new Error("Each instruction needs a bounded meaning and observable check.");
    }
    items.set(item.id, item);
  }
  const constraints = [], ambiguities = [], acceptanceCriteria = [];
  for (let i = 0; i < clauses.length; i++) {
    const source = clauses[i], item = items.get(i + 1);
    // A classification never removes an instruction or substitutes a model's
    // paraphrase for the original restriction.
    if (item.kind === "restriction" ||
        /\b(?:do not|don't|never|must not|without|only|keep|preserve|unchanged|unless|no)\b/i.test(source)) {
      constraints.push(source);
    }
    if (item.question.trim()) ambiguities.push("Instruction " + (i + 1) + ": " + item.question.trim());
    acceptanceCriteria.push({
      id: "AC-" + (i + 1),
      description: source + "\nInterpretation: " + item.meaning.trim(),
      verification: item.check.trim()
    });
  }
  return establishObjective(draft, {
    canonicalObjective: draft.originalRequest,
    requirements: clauses,
    constraints,
    exclusions: [],
    ambiguities,
    acceptanceCriteria
  });
}

async function analyzeComplexObjective(model, draft, clauses, signal) {
  if (clauses.length > 30) throw new Error("Too many instruction clauses for one task; split the request into smaller tasks.");
  const numbered = clauses.map((text, index) => ({ id: index + 1, text }));
  const system = "Analyze every numbered instruction in the context of the entire request. Return items with the same integer ids exactly once. kind: action, restriction or context. meaning: concise intended behavior, preserving names, negations, conditions and exceptions. check: how to verify that exact instruction, including what must remain unchanged. question: empty string unless a decision truly blocks progress. Do not add restrictions or claim anything was done. Keep entries short.";
  let failure;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) throw signal.reason;
    const raw = await model.chat([
      { role: "system", content: system },
      { role: "user", content: JSON.stringify({ request: draft.originalRequest, instructions: numbered, ...(failure ? { correction: failure } : {}) }) }
    ], { signal, format: clauseSchema, think: false });
    try { return checkedClauseAnalysis(draft, clauses, raw); }
    catch (error) { failure = error.message; }
  }
  throw new Error("Complex instruction analysis rejected: " + failure);
}
module.exports = { requestClauses, checkedClauseAnalysis, analyzeComplexObjective };
