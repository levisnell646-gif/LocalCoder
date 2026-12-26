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
    // A statement that merely matches the instruction text does not verify
    // the requested outcome. Reject known circular forms rather than accept
    // them as evidence; this is not a general semantic verifier.
    if (/^instruction text(?:\s*:|\s+matches\b)/i.test(item.check.trim())) {
      throw new Error("Each instruction needs an observable outcome check, not an instruction-text match.");
    }
    items.set(item.id, item);
  }
  const constraints = [], ambiguities = [], acceptanceCriteria = [];
  for (let i = 0; i < clauses.length; i++) {
    const source = clauses[i], item = items.get(i + 1);
    // A classification never removes an instruction or substitutes a model's
    // paraphrase for the original restriction.
    if (item.kind === "restriction" ||
        /\b(?:do not|don't|never|must not|without|only|keep|preserve|unchanged|unless|no|before|after|until|if|when|except|instead|avoid|retain|leave|stop|approval|permission|must)\b/i.test(source)) {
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

// Separate small batches limit generation cost. A failed batch cannot erase
// coverage already validated for another batch. No partial objective is returned.
const BATCH_SIZE = 4;
const ANALYSIS_BUDGET_MS = 180000;
async function analyzeComplexObjective(model, draft, clauses, signal) {
  if (clauses.length > 30) throw new Error("Too many instruction clauses for one task; split the request into smaller tasks.");
  const deadline = AbortSignal.timeout(ANALYSIS_BUDGET_MS);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const numbered = clauses.map((text, index) => ({ id: index + 1, text }));
  const system = "Analyze only the listed instructions using the full request as context. Return each id once. kind: action, restriction or context. meaning: intended behavior, preserving names, negations, conditions, exceptions (max 15 words where possible). check: observable evidence in the task result or project state that would prove the behavior occurred; for restrictions use before/after state or approval logs. Never check the instruction text itself. Keep check under 12 words where possible. question: empty unless a missing user decision blocks progress. Inspectable project facts are not missing user decisions. Preserve exact order (before proposing is not before editing), explicit zero/false values, and review-only proposals (not Git staging). Do not invent restrictions or claim completed work. Be concise.";
  const results = [];
  async function analyzeBatch(batch, allowSplit = true) {
    let failure;
    for (let attempt = 0; attempt < 2; attempt++) {
      combined.throwIfAborted();
      let raw;
      try {
        raw = await model.chat([
          { role: "system", content: system },
          { role: "user", content: JSON.stringify({ request: draft.originalRequest, instructions: batch, ...(failure ? { correction: failure } : {}) }) }
        ], { signal: combined, format: clauseSchema, think: false, timeoutMs: 60000, numPredict: 80 * batch.length + 32 });
      } catch (error) {
        combined.throwIfAborted();
        // Only a real request timeout merits a smaller follow-up. Network or
        // authorization errors are not retried or bypassed.
        if (error.name !== "TimeoutError") throw error;
        if (allowSplit && batch.length > 1) {
          const middle = Math.ceil(batch.length / 2);
          await analyzeBatch(batch.slice(0, middle), false);
          await analyzeBatch(batch.slice(middle), false);
          return;
        }
        failure = "Response timed out; use shorter meaning and check.";
        continue;
      }
      combined.throwIfAborted();
      try {
        const parsed = extractJson(raw);
        if (!Array.isArray(parsed?.items) || parsed.items.length !== batch.length ||
            new Set(parsed.items.map(item => item?.id)).size !== batch.length ||
            !parsed.items.every(item => batch.some(entry => entry.id === item?.id))) {
          throw new Error("Return exactly the listed ids, once each.");
        }
        // Reuse the strict validator with temporary local ids; preserve global
        // identifiers for the final whole-request validation.
        checkedClauseAnalysis(draft, batch.map(entry => entry.text), JSON.stringify({
          items: parsed.items.map(item => ({ ...item, id: batch.findIndex(entry => entry.id === item.id) + 1 }))
        }));
        results.push(...parsed.items);
        return;
      } catch (error) { failure = error.message; }
    }
    // Recover from malformed multi-item output by isolating each instruction.
    // Single-item calls retain the same retry limit and overall deadline.
    if (allowSplit && batch.length > 1 && failure === "Return exactly the listed ids, once each.") {
      for (const entry of batch) await analyzeBatch([entry], false);
      return;
    }
    throw new Error("Complex instruction analysis rejected: " + failure);
  }
  for (let i = 0; i < numbered.length; i += BATCH_SIZE) {
    await analyzeBatch(numbered.slice(i, i + BATCH_SIZE));
  }
  combined.throwIfAborted();
  return checkedClauseAnalysis(draft, clauses, JSON.stringify({ items: results }));
}
module.exports = { requestClauses, checkedClauseAnalysis, analyzeComplexObjective };
