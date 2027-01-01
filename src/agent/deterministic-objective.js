'use strict';

// Deterministic objective analysis.
// Generates acceptance criteria directly from the request text using pattern
// matching, without relying on the model to invent criteria. Used as a
// cross-check and fallback when the model's objective analysis produces
// unsupported numeric examples or needs_clarification.
// Never invents specific numeric inputs, outputs, or file names that are not
// present in the original request.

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

const NUMBER_WORDS = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10" };
function normalizeNumber(value) { return NUMBER_WORDS[String(value).toLowerCase()] || String(value); }
function extractRequestNumbers(text) {
  const found = new Set();
  const pattern = /\b-?\d+(?:\.\d+)?\b|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi;
  for (const match of text.matchAll(pattern)) found.add(normalizeNumber(match[0]));
  return found;
}

function extractMentionedFiles(text) {
  const files = [];
  const seen = new Set();
  for (const match of text.matchAll(/\b[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,12}\b/g)) {
    const f = match[0].replace(/\\/g, "/").toLowerCase();
    if (!seen.has(f)) { seen.add(f); files.push(f); }
  }
  return files;
}

function extractMentionedSymbols(text) {
  const symbols = [];
  const seen = new Set();
  for (const match of text.matchAll(/\b([A-Z][A-Za-z0-9_$]*)\b/g)) {
    const name = match[1];
    if (!seen.has(name) && name.length > 1) { seen.add(name); symbols.push(name); }
  }
  for (const match of text.matchAll(/\b(?:function|method|class)\s+(?:named\s+)?[`'"]?([A-Za-z_$][\w$]*)[`'"]?\b/gi)) {
    const name = match[1];
    if (!seen.has(name)) { seen.add(name); symbols.push(name); }
  }
  return symbols;
}

function detectTaskType(request) {
  // "Resolve" and "Error" often describe an async API, not a reported defect.
  const creation = /^\s*(?:please\s+)?(?:create|write|implement|build|add)\s+[\x60'"]?([\w./-]+\.[cm]?[jt]sx?)\b/i.exec(request);
  if (creation && !/(?:^|\/)(?:tests?|__tests__)\//i.test(creation[1]) &&
      !/\.(?:test|spec)\./i.test(creation[1]) && /\b(?:add|write|create)\s+(?:[\w./-]+\.(?:test|spec)\.|tests?\b)/i.test(request)) return "feature";
  const text = String(request || "").toLowerCase();
  if (/\b(test|tests|test case|assertion|coverage)\b/.test(text) && !/\b(fix|repair|correct|debug|resolve)\b/.test(text)) return "test-add";
  if (/\b(fix|repair|correct|debug|resolve)\b/.test(text) && /\b(bug|error|issue|problem)\b/.test(text)) return "bug-fix";
  if (/\b(add|create|implement|build|write|generate|introduce|extend)\b/.test(text)) return "feature";
  if (/\b(explain|describe|architecture|how does|how do)\b/.test(text)) return "explain";
  if (/\b(modify|change|update|rename|convert|migrate)\b/.test(text)) return "modify";
  return "general";
}

const CRITERION_TEMPLATES = {
  "bug-fix": [
    { id: "AC-BUG-FIXED", description: "The reported bug is fixed so the implementation behaves correctly for the reported failing cases.", verification: "Run the project test suite; all tests pass." },
    { id: "AC-TESTS-UNCHANGED", description: "No existing test files are modified.", verification: "Confirm existing test files remain byte-for-byte unchanged." },
    { id: "AC-TESTS-PASS", description: "The project test suite passes after the fix.", verification: "Run the project test command and confirm exit code 0." }
  ],
  "feature": [
    { id: "AC-FEATURE-IMPLEMENTED", description: "The requested feature is implemented in the appropriate source file(s).", verification: "Read the implementation files and confirm the requested functions/classes exist." },
    { id: "AC-TESTS-ADDED", description: "Tests are added for the requested feature covering normal and edge cases.", verification: "Confirm test files exist with assertions for the requested behavior." },
    { id: "AC-TESTS-PASS", description: "The project test suite passes with the new feature and tests.", verification: "Run the project test command and confirm exit code 0." }
  ],
  "test-add": [
    { id: "AC-TESTS-CREATED", description: "Test files are created for the requested functionality.", verification: "Confirm the test files exist and contain test/it blocks." },
    { id: "AC-TESTS-PASS", description: "The project test suite passes with the new tests.", verification: "Run the project test command and confirm exit code 0." }
  ],
  "modify": [
    { id: "AC-MODIFICATION-APPLIED", description: "The requested modification is applied to the specified file(s).", verification: "Read the modified files and confirm the change is present." },
    { id: "AC-TESTS-PASS", description: "The project test suite passes after the modification.", verification: "Run the project test command and confirm exit code 0." }
  ],
  "explain": [
    { id: "AC-EXPLANATION-GROUNDED", description: "The explanation is grounded in the actual source file contents.", verification: "Confirm the explanation includes exact excerpts from the requested source file(s)." },
    { id: "AC-NO-FILE-CHANGES", description: "No files are modified during this read-only explanation task.", verification: "Confirm no write or proposal tools were used." }
  ],
  "general": [
    { id: "AC-REQUEST-FULFILLED", description: "The requested change or behavior is implemented as described in the original request.", verification: "Run the project test suite and confirm all tests pass." },
    { id: "AC-TESTS-PASS", description: "The project test suite passes.", verification: "Run the project test command and confirm exit code 0." }
  ]
};

function buildDeterministicCriteria(request) {
  const type = detectTaskType(request);
  const templates = CRITERION_TEMPLATES[type] || CRITERION_TEMPLATES.general;
  const mentionedFiles = extractMentionedFiles(request);
  const mentionedSymbols = extractMentionedSymbols(request);
  const requestNumbers = extractRequestNumbers(request);

  const criteria = [];
  let index = 1;
  for (const template of templates) {
    let description = template.description;
    let verification = template.verification;

    // If the request mentions specific files, add file-specific criteria.
    if (mentionedFiles.length > 0 && type !== "explain") {
      description += " Files mentioned: " + mentionedFiles.join(", ") + ".";
    }

    // If the request mentions specific symbols, add symbol-specific criteria.
    if (mentionedSymbols.length > 0 && type !== "explain") {
      description += " Symbols involved: " + mentionedSymbols.join(", ") + ".";
    }

    // Only include request numbers if they appear in the original request
    // (never invent new ones).
    if (requestNumbers.size > 0) {
      verification += " Numbers referenced in the request: " + [...requestNumbers].join(", ") + ".";
    }

    criteria.push({ id: template.id, description, verification });
    index += 1;
  }

  return { criteria, type, mentionedFiles, mentionedSymbols, requestNumbers: [...requestNumbers] };
}

function createDeterministicObjective(draft, analysisHints = {}) {
  const request = draft.originalRequest;
  const { criteria, type, mentionedFiles, mentionedSymbols, requestNumbers } = buildDeterministicCriteria(request);

  // Build requirements from the request text.
  const requirements = [];
  const reqLower = String(request).toLowerCase();
  if (reqLower.includes("fix")) requirements.push("Fix the reported bug or incorrect behavior.");
  if (reqLower.includes("add") || reqLower.includes("create") || reqLower.includes("implement")) requirements.push("Implement the requested feature or functionality.");
  if (reqLower.includes("test")) requirements.push("Add or preserve tests for the requested behavior.");
  if (reqLower.includes("run") && reqLower.includes("test")) requirements.push("Run the project test suite to verify the change.");
  if (requirements.length === 0) requirements.push("Fulfill the request as stated in the original request.");

  // Build constraints from the request text.
  const constraints = [];
  if (type === "explain") {
    constraints.push("This is a read-only explanation task; do not modify files or run commands.");
  }
  if (/\bdo not|don't|must not|never\b/i.test(request)) {
    constraints.push("Respect all prohibitions stated in the original request (do not, don't, must not, never).");
  }
  if (/\bdo not\b|don't|must not|never\b/i.test(request) && /\b(?:modify|change|edit|write|replace|alter)\b/i.test(request)) {
    constraints.push("Do not modify, change, edit, write, replace, or alter files as prohibited by the request.");
  }
  if (mentionedFiles.length > 0) {
    constraints.push("Limit changes to the files named in the request: " + mentionedFiles.join(", ") + ".");
  }

  const exclusions = [];
  if (reqLower.includes("do not modify") || reqLower.includes("do not change")) {
    exclusions.push("Do not modify files that the request explicitly excludes from changes.");
  }

  const ambiguities = [];
  // Only flag genuine ambiguities: two materially different actions are equally plausible.
  if (!mentionedFiles.length && type === "feature") {
    ambiguities.push("The request does not specify which file(s) should contain the new feature.");
  }

  return {
    ...draft,
    canonicalObjective: request,
    requirements,
    constraints,
    exclusions,
    ambiguities,
    acceptanceCriteria: criteria.map((c, i) => ({ ...c, id: c.id || "AC-" + (i + 1) })),
    status: ambiguities.length ? "needs_clarification" : "ready",
    updatedAt: new Date().toISOString(),
    _deterministic: true,
    _taskType: type,
    _mentionedFiles: mentionedFiles,
    _mentionedSymbols: mentionedSymbols,
    _requestNumbers: requestNumbers
  };
}

module.exports = {
  createObjectiveDraft,
  createDeterministicObjective,
  buildDeterministicCriteria,
  detectTaskType,
  extractRequestNumbers,
  extractMentionedFiles,
  extractMentionedSymbols
};
