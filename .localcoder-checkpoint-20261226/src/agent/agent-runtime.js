const path = require("node:path");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const { validateRelativePath, assertParentInside } = require("./agent-engine");
const { createObjectiveDraft, establishObjective } = require("./objective-engine");
const { OllamaModel } = require("./ollama-model");
const { ToolExecutor } = require("./tool-executor");
const { AgentOrchestrator, verifyAcceptanceEvidence, requestRequiresCodeProposal } = require("./orchestrator");
const { TaskStore } = require("./task-store");
const { ProjectMemoryStore } = require("./project-memory");
const { resolveAccessiblePath } = require("../permissions/folder-permissions");

function extractRequestedFilePaths(request) {
  const paths = [];
  const pattern = /\bfile\s+(?:named|called)\s+([^\s"\x27]+?\.[a-z0-9]{1,12})/gi;
  for (const match of String(request || "").matchAll(pattern)) {
    const value = match[1].replaceAll(String.fromCharCode(96), "").replace(/[.,:;!?]+$/, "");
    if (value && !paths.includes(value)) paths.push(value);
  }
  return paths;
}

function extractExpectedText(request) {
  const text = String(request || "");
  const colon = /(?:containing|contents?|exactly\s+this\s+text)[^\r\n:]{0,48}:\s*\r?\n+\s*([^\r\n]+)/i.exec(text);
  if (colon?.[1]) return colon[1].trim().replaceAll(String.fromCharCode(96), "");
  const quoted = /(?:containing|contains|with)\s+(?:exactly\s+)?(?:the\s+)?(?:text|phrase|content)?\s*["\x27]([^"\x27]{1,240})["\x27]/i.exec(text);
  if (quoted?.[1]) return quoted[1].trim();
  const phrase = /(?:containing|contains)\s+the\s+phrase\s+(.+?)(?:[.!?]\s|$)/i.exec(text);
  if (phrase?.[1]) return phrase[1].trim().replace(/[.!?]+$/, "");
  return null;
}

async function proposeExplicitTestExpectationCorrection(root, request) {
  const text = String(request || "");
  if (requestExplicitlyForbidsAllTestEdits(text)) return null;
  const fileMatch = /\b[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.(?:test|spec)\.[cm]?[jt]sx?\b/i.exec(text);
  const correction = /\bexpected value\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)\s+for\s+(.+?)(?=\s+(?:do not|don't|preserve|run)\b|[.!?]|$)/i.exec(text);
  if (!fileMatch || !correction || correction[1] === correction[2] || !requestExplicitlyAllowsTestEdits(text)) return null;
  const relativePath = validateRelativePath(fileMatch[0]);
  if (!isTestPath(relativePath)) return null;
  const call = correction[3].trim().replace(/^[`"']|[`"']$/g, "");
  const callMatch = /^([A-Za-z_$][\w$]*)\s*\(\s*\[\s*(-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?)*)?\s*\]\s*\)$/.exec(call);
  if (!callMatch) return null;
  const values = callMatch[2] ? callMatch[2].split(",").map(value => value.trim()) : [];
  const callPattern = callMatch[1] + "\\s*\\(\\s*\\[\\s*" + values.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*,\\s*") + "\\s*\\]\\s*\\)";
  const callRegex = new RegExp(callPattern, "gi");
  const numericEscape = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expectedRegex = new RegExp("^\\s*,\\s*" + numericEscape(correction[1]) + "(?=\\s*\\))");
  const realRoot = await fs.realpath(root);
  const target = await resolveAccessiblePath(realRoot, relativePath, [], false);
  const stat = await fs.stat(target.absolute);
  if (!stat.isFile() || stat.size > 1_000_000) return null;
  const original = await fs.readFile(target.absolute, "utf8");
  const matches = [];
  for (const match of original.matchAll(callRegex)) {
    const before = original.slice(Math.max(0, match.index - 140), match.index);
    if (!/\b(?:assert\.)?(?:equal|strictEqual|deepEqual|deepStrictEqual)\s*\([^;\n]*$/i.test(before)) continue;
    const after = original.slice(match.index + match[0].length);
    const expected = expectedRegex.exec(after);
    if (expected) matches.push({ start: match.index + match[0].length + expected.index + expected[0].lastIndexOf(correction[1]), length: correction[1].length });
  }
  if (matches.length !== 1) return null;
  const match = matches[0];
  const content = original.slice(0, match.start) + correction[2] + original.slice(match.start + match.length);
  if (content === original) return null;
  return {
    summary: "Correct one explicitly named numeric test expectation without changing implementation code.",
    changes: [{ path: relativePath, content }],
    evidence: { path: relativePath, from: correction[1], to: correction[2], call }
  };
}

function isTestPath(value) {
  const normalized = String(value || "").replace(/\\/g, "/");
  return /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)/i.test(normalized) || /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(normalized) || /(?:^|\/)test_[^/]+\.py$/i.test(normalized);
}

function requestExplicitlyAllowsTestEdits(request) {
  const text = String(request || "");
  if (/\b(?:do not|don't|must not|never)\b[^.\n]{0,50}\btests?\b/i.test(text)) return false;
  const testFileMention = /\b[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.(?:test|spec)\.[cm]?[jt]sx?\b/i.exec(text);
  if (testFileMention) {
    const nearby = text.slice(Math.max(0, testFileMention.index - 100), Math.min(text.length, testFileMention.index + testFileMention[0].length + 100));
    if (/\b(?:add|create|write|modify|update|change|edit|remove|delete|fix|repair)\b/i.test(nearby)) return true;
  }
  return /\b(?:add|create|write|modify|update|change|edit|remove|delete)\b[^.\n]{0,45}\b(?:tests?|test cases|assertions)\b/i.test(text) ||
    /\b(?:fix|repair)\s+(?:the\s+)?(?:existing\s+|failing\s+)?(?:tests?|test cases|assertions)\b/i.test(text) ||
    /\b(?:tests?|test cases|assertions)\b[^.\n]{0,45}\b(?:add|create|write|modify|update|change|edit|repair|fix|remove|delete)\b/i.test(text);
}

function requestExplicitlyRequestsTestCoverage(request) {
  const text = String(request || "");
  if (/\b(?:do not|don't|must not|never)\b[^.\n]{0,60}\btests?\b/i.test(text)) return false;
  return /\b(?:add|create|write|modify|update|change|edit)\b[^.\n]{0,55}\b(?:regression\s+)?(?:tests?|test cases|assertions|coverage)\b/i.test(text) ||
    /\b(?:tests?|test cases|assertions|coverage)\b[^.\n]{0,55}\b(?:add|create|write|modify|update|change|edit)\b/i.test(text);
}

function requestExplicitlyForbidsAllTestEdits(request) {
  return /\b(?:do not|don't|must not|never)\b[^.\n]{0,45}\b(?:add|create|write|modify|update|change|edit)\b[^.\n]{0,45}\b(?:test files?|tests?|test cases|assertions)\b/i.test(String(request || ""));
}

function proposalHasTestChanges(proposal) {
  return Boolean(proposal && Array.isArray(proposal.changes) && proposal.changes.some(change => isTestPath(change.path)));
}

function mergeSupplementalTestChanges(primary, supplemental) {
  const merged = new Map();
  for (const change of primary?.changes || []) {
    if (!isTestPath(change.path)) merged.set(String(change.path).toLowerCase().replace(/\\/g, "/"), change);
  }
  for (const change of supplemental?.changes || []) {
    if (isTestPath(change.path)) merged.set(String(change.path).toLowerCase().replace(/\\/g, "/"), change);
  }
  return { ...(primary || {}), changes: [...merged.values()] };
}

function recordTaskObservation(task, observation) {
  if (!task || !observation) return false;
  if (typeof task.recordObservation === "function") {
    task.recordObservation(observation);
    return true;
  }
  if (Array.isArray(task.observations)) {
    task.observations.push(observation);
    return true;
  }
  return false;
}

function findCommonJsProposalBindingErrors(changes) {
  const files = new Map((changes || []).filter(change => /\.[cm]?js$/i.test(String(change.path || "")))
    .map(change => [String(change.path).replace(/\\/g, "/"), String(change.content || "")]));
  const errors = [];
  const collectExportBindings = source => {
    const names = new Set();
    for (const match of String(source || "").matchAll(/module\.exports\s*=\s*\{([^}]*)\}/g)) {
      for (const field of match[1].split(",")) {
        const shorthand = /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(field);
        const alias = /^\s*[A-Za-z_$][\w$]*\s*:\s*([A-Za-z_$][\w$]*)\s*$/.exec(field);
        if (shorthand) names.add(shorthand[1]);
        else if (alias) names.add(alias[1]);
      }
    }
    for (const match of String(source || "").matchAll(/(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;/g)) names.add(match[2]);
    return names;
  };
  const targetFor = (fromPath, request) => {
    if (!request.startsWith(".")) return null;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromPath), request));
    return [base, base + ".js", base + ".cjs", base + ".mjs", path.posix.join(base, "index.js")].find(candidate => files.has(candidate)) || null;
  };
  for (const [filePath, source] of files) {
    const localNames = new Set();
    for (const match of source.matchAll(/\b(?:function|class)\s+([A-Za-z_$][\w$]*)\b|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/g)) {
      const name = match[1] || match[2];
      if (name) localNames.add(name);
    }
    for (const match of source.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\((['"])([^'"]+)\2\)/g)) {
      const imported = match[1].split(",").map(value => {
        const parts = value.trim().split(/\s*:\s*/);
        return { imported: parts[0], local: parts[1] || parts[0] };
      }).filter(item => /^[A-Za-z_$][\w$]*$/.test(item.local));
      for (const item of imported) localNames.add(item.local);
      const targetPath = targetFor(filePath, match[3]);
      if (targetPath) {
        const targetExports = collectExportBindings(files.get(targetPath));
        for (const item of imported) if (!targetExports.has(item.imported)) {
          errors.push(filePath + " imports " + item.imported + " from " + targetPath + ", but that changed module does not export it.");
        }
      }
    }
    for (const name of collectExportBindings(source)) if (!localNames.has(name)) {
      errors.push(filePath + " exports " + name + " but has no local declaration or import binding.");
    }
  }
  return [...new Set(errors)];
}

async function findUnauthorizedExistingTestEdits(root, request, changes) {
  if (requestExplicitlyAllowsTestEdits(request)) return [];
  const blocked = [];
  for (const change of changes || []) {
    if (!isTestPath(change.path)) continue;
    try { await fs.access(path.resolve(root, validateRelativePath(change.path))); blocked.push(change.path); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return blocked;
}

function filterChangesByPath(changes, blockedPaths) {
  const blocked = new Set(blockedPaths || []);
  return (changes || []).filter(change => !blocked.has(change.path));
}

async function filterUnchangedChanges(root, changes) {
  const realRoot = await fs.realpath(root);
  const changed = [];
  for (const change of changes || []) {
    const target = (await resolveAccessiblePath(realRoot, validateRelativePath(change.path), [], true)).absolute;
    try { if (await fs.readFile(target, "utf8") !== change.content) changed.push(change); }
    catch (error) { if (error.code === "ENOENT") changed.push(change); else throw error; }
  }
  return changed;
}

function normalizeExplicitExactContent(objective, proposal) {
  const request = String(objective?.originalRequest || "");
  if (!/\bexactly\b/i.test(request) || !proposal || !Array.isArray(proposal.changes)) return [];
  const expected = extractExpectedText(request);
  const paths = extractRequestedFilePaths(request).map(value => value.toLowerCase().replace(/\\/g, "/"));
  if (!expected || paths.length !== 1) return [];
  const matching = proposal.changes.filter(change => String(change.path || "").toLowerCase().replace(/\\/g, "/") === paths[0]);
  if (matching.length !== 1) return [];
  const change = matching[0];
  if (change.content === expected || change.content.trim() !== expected.trim()) return [];
  change.content = expected;
  return [change.path];
}
function buildAutonomousAcceptanceEvidence(objective, observations, checks) {
  const readbacks = observations.filter(item => item?.type === "tool_result" &&
    item.tool === "read_back_after_apply" && item.result?.verified === true &&
    typeof item.result.path === "string" && typeof item.result.content === "string");
  const requestedPaths = extractRequestedFilePaths(objective.originalRequest).map(value => value.toLowerCase().replace(/\\/g, "/"));
  const requestedText = extractExpectedText(objective.originalRequest);

  // A repaired test command can fail first and pass on the later retry. Judge the
  // latest result for each command, matching the verifier's own rule.
  const latestChecks = new Map();
  for (const check of checks) if (check && typeof check.command === "string") latestChecks.set(check.command, check);
  const latestCheckValues = [...latestChecks.values()];
  const allLatestChecksPassed = latestCheckValues.length > 0 && latestCheckValues.every(item => item.passed === true);
  const usableReadbacks = allLatestChecksPassed ? readbacks : readbacks.filter(item => !isTestPath(item.result.path));
  const checkMarkers = ["\u2714", "\u2713", String.fromCharCode(0xe2, 0x153, 0x201d), String.fromCharCode(0xe2, 0x153, 0x201c)];
  const infoMarkers = ["\u2139", String.fromCharCode(0xe2, 0x201e, 0xb9)];
  const isPassingTestLine = line => checkMarkers.some(marker => line.startsWith(marker + " "));
  const isTestSummaryLine = line => infoMarkers.some(marker => new RegExp("^" + marker + "\\s+(?:pass|tests)\\b", "i").test(line));
  const testPassEvidence = [...new Set(latestCheckValues
    .filter(item => item.passed === true)
    .flatMap(item => String(item.output || "").split(/\r?\n/).map(line => line.trim()))
    .filter(line => isPassingTestLine(line) || isTestSummaryLine(line)))];
  const testWriteAudit = observations.find(item => item?.type === "tool_result" && item.tool === "test_write_audit")?.result;
  const fileWriteAudit = observations.find(item => item?.type === "tool_result" && item.tool === "file_write_audit")?.result;
  const behaviorStopWords = new Set([
    "a", "an", "the", "and", "or", "but", "for", "to", "of", "in", "on", "at", "by", "as", "is", "are",
    "be", "with", "from", "this", "that", "when", "then", "than", "into", "onto", "over", "under", "about",
    "can", "will", "may", "should", "would", "could", "does", "did", "has", "have", "had", "its", "not",
    "input", "output", "value", "values", "function", "method", "clamp", "returns", "return", "run", "check",
    "tests", "test", "confirm", "ensure", "actual", "same", "before", "existing", "preserve"
  ]);
  const behaviorAliases = {
    less: "lower", low: "lower", below: "lower", lower: "lower",
    greater: "upper", high: "upper", above: "upper", upper: "upper",
    min: "minimum", minimum: "minimum", max: "maximum", maximum: "maximum",
    within: "range", between: "range", inside: "range", inrange: "range", even: "even", odd: "odd", positive: "positive", negative: "negative", zero: "zero"
  };
  const behaviorAnchors = new Set(["lower", "upper", "minimum", "maximum", "range", "even", "odd", "positive", "negative", "zero"]);
  const behaviorTokens = value => new Set((String(value || "").replace(/\[[A-Za-z_$][\w$]*\s*,\s*[A-Za-z_$][\w$]*\]/g, " ").toLowerCase().match(/[a-z0-9]+/g) || [])
    .filter(token => !behaviorStopWords.has(token))
    .map(token => behaviorAliases[token] || token)
    .filter(token => behaviorAnchors.has(token)));
  const behaviorTestEvidence = criterionText => {
    const required = behaviorTokens(criterionText);
    if (required.size < 1) return null;
    const lines = testPassEvidence.filter(isPassingTestLine);
    const selected = [];
    const covered = new Set();
    const remaining = new Set(lines);
    while (remaining.size) {
      let best = null;
      let bestTokens = [];
      for (const line of remaining) {
        const tokens = behaviorTokens(line);
        const overlap = [...tokens].filter(token => required.has(token) && !covered.has(token));
        if (overlap.length > bestTokens.length) { best = line; bestTokens = overlap; }
      }
      if (!best || !bestTokens.length) break;
      selected.push(best);
      remaining.delete(best);
      for (const token of bestTokens) covered.add(token);
      if (covered.size / required.size >= 0.75 && (required.size < 4 || selected.length >= 2)) break;
    }
    if (covered.size / required.size < 0.75 || (required.size >= 4 && selected.length < 2)) return null;
    const selectedSet = new Set(selected);
    const evidenceCheck = latestCheckValues.find(check => check.passed === true && selected.every(line =>
      String(check.output || "").split(/\r?\n/).map(value => value.trim()).includes(line)
    ));
    if (!evidenceCheck) return null;
    return selected.length === 1 ? JSON.stringify(selected[0]).slice(1, -1) : JSON.stringify(String(evidenceCheck.output || "")).slice(1, -1);
  };
  const testSourcesByPath = new Map();
  const testSourcesBeforeByPath = new Map();
  for (const item of observations) {
    const result = item?.result;
    if (item?.type !== "tool_result" || !["read_file", "read_file_range", "read_back_after_apply"].includes(item.tool) ||
        typeof result?.path !== "string" || typeof result?.content !== "string" || !isTestPath(result.path)) continue;
    const key = result.path.toLowerCase().replace(/\\/g, "/");
    const prior = testSourcesByPath.get(key);
    if (!prior || item.tool === "read_back_after_apply") testSourcesByPath.set(key, item);
    if (item.tool !== "read_back_after_apply" && !testSourcesBeforeByPath.has(key)) testSourcesBeforeByPath.set(key, item);
  }
  const testFileReadbacks = [...testSourcesByPath.values()];
  const coverageStopWords = new Set([
    "a", "an", "the", "and", "or", "but", "for", "to", "of", "in", "on", "at", "by", "as", "is", "are", "be", "with", "from", "this", "that", "when", "then", "than", "into", "onto", "over", "under", "about", "can", "will", "may", "should", "would", "could", "does", "did", "has", "have", "had", "its", "not", "without", "test", "tests", "case", "cases", "exist", "exists", "cover", "covers", "coverage", "must", "contain", "contains", "input", "inputs", "given", "array", "arrays", "number", "numbers", "numeric", "function", "named", "correct", "expected", "value", "values", "all", "passing", "assertion", "assertions", "exercises", "both", "object", "additional", "processing", "produced", "unhandled", "unchanged", "remains", "remain", "verify", "same", "before", "after", "preserve", "preserved", "retained"
  ]);
  const coverageTokens = (value, contentMode = false) => {
    const tokens = new Set((String(value || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z]+|\d+(?:\.\d+)?/g) || [])
      .filter(token => !coverageStopWords.has(token)));
    for (const token of [...tokens]) {
      if (token === "failure" || token === "failures" || token === "exception" || token === "exceptions" || token === "errors") {
        tokens.delete(token);
        tokens.add("error");
      } else if (token === "propagates" || token === "propagated" || token === "propagating") {
        tokens.delete(token);
        tokens.add("propagate");
      }
    }
    if (tokens.has("0")) { tokens.delete("0"); tokens.add("zero"); }
    if (contentMode) {
      const arrayArgument = /\b[A-Za-z_$][\w$]*\s*\(\s*\[([^\]]*)\]/.exec(String(value));
      const numericInputs = arrayArgument ? (arrayArgument[1].match(/-?\d+(?:\.\d+)?/g) || []).map(Number) : [];
      if (numericInputs.some(number => number < 0)) tokens.add("negative");
      if (numericInputs.some(number => number > 0)) tokens.add("positive");
    }
    if (tokens.has("signs")) tokens.add("sign");
    return tokens;
  };
  const explicitCoverageEvidence = criterionText => {
    if (!allLatestChecksPassed || !testFileReadbacks.length) return null;
    const required = coverageTokens(criterionText);
    if (required.size < 1) return null;
    for (const file of testFileReadbacks) {
      const lines = file.result.content.split(/\r?\n/).filter(line => /\b(?:test|it|describe)\s*\(/i.test(line) || /\b(?:assert|expect)\b/i.test(line));
      let best = null;
      let bestOverlap = [];
      for (const line of lines) {
        const present = coverageTokens(line, true);
        const overlap = [...required].filter(token => present.has(token));
        if (overlap.length > bestOverlap.length) { best = line; bestOverlap = overlap; }
      }
      if (best && bestOverlap.length >= Math.max(1, Math.ceil(required.size * 0.5))) {
        if (required.has("zero")) {
          const exactAssertion = /([A-Za-z_$][\w$]*\s*\([^)]*\)\s*,\s*0)/.exec(best);
          if (exactAssertion) return exactAssertion[1];
        }
        return JSON.stringify(best.trim()).slice(1, -1);
      }
    }
    return null;
  };
  const passingTestNameEvidence = criterionText => {
    if (!allLatestChecksPassed || !testFileReadbacks.length) return null;
    const required = coverageTokens(criterionText);
    const requiresEmptyZero = /\bempty\b/i.test(criterionText) && /\bzero\b|\b0\b/i.test(criterionText);
    for (const file of testFileReadbacks) {
      for (const line of file.result.content.split(/\r?\n/)) {
        const call = /\b(?:test|it)\s*\(\s*(["'])(.*?)\1/.exec(line);
        if (!call) continue;
        const sourceTokens = coverageTokens(line, true);
        const overlap = [...required].filter(token => sourceTokens.has(token));
        if (overlap.length < Math.max(1, Math.ceil(required.size * 0.5))) continue;
        if (requiresEmptyZero && !/\b[A-Za-z_$][\w$]*\s*\(\s*\[\s*\]\s*\)[\s\S]{0,80},\s*0\s*\)/.test(line)) continue;
        const passingLine = testPassEvidence.find(output => /^[\u2714\u2713]\s/.test(output) && output.includes(call[2]));
        if (passingLine) return JSON.stringify(passingLine).slice(1, -1);
      }
    }
    return null;
  };
  const evidence = [];
  let testEvidenceIndex = 0;

  for (const criterion of objective.acceptanceCriteria || []) {
    const description = String(criterion.description || "");
    const verification = String(criterion.verification || "");
    const criterionText = description + " " + verification;
    const isTestCoverageCriterion = /\b(?:tests? (?:exist|cover|include|contain)|test cases?|assertions?|coverage)\b/i.test(criterionText);
    const isNoTestEditsCriterion = /\b(?:no|not|never|without|do not|don't|must not)\b[\s\S]{0,100}\b(?:test files?|tests?|test cases?)\b[\s\S]{0,100}\b(?:modified|changed|edited|written|created|added)\b/i.test(criterionText);
    const isNoFileEditCriterion = /\b(?:do not|don't|must not|never)\b[\s\S]{0,100}\b(?:modify|change|edit|write|replace|alter)\b/i.test(criterionText) ||
      /\b(?:must|should|needs? to|is to) remain unchanged\b/i.test(criterionText) ||
      /\b(?:remains?|stays?)\s+(?:unmodified|unchanged|untouched)\b/i.test(criterionText);
    const isBehaviorPreservationCriterion = /\bbehavior\b/i.test(criterionText) && /\b(?:remain(?:s|ed)?|stay(?:s|ed)?|retain(?:s|ed)?|preserve(?:s|d)?)\s+(?:unchanged|unmodified|untouched|original)\b|\bunchanged\b[\s\S]{0,40}\bbehavior\b/i.test(criterionText) ||
      /\b(?:retain|retains|preserve|preserves|keep|keeps)\b[\s\S]{0,60}\b(?:original|existing) behavior\b/i.test(criterionText);
    const isTestExecutionCriterion = /\b(?:test suite|tests? (?:pass|passed|are passing|without errors|succeed|succeeded)|run (?:the )?(?:project(?:'s)? )?tests?(?=\s*[.!?]|$)|test command|run checks|project checks|test\/check commands)\b/i.test(criterionText);

    if (isTestExecutionCriterion) {
      if (allLatestChecksPassed) {
        const latest = latestCheckValues.find(item => item.passed === true);
        const summaryEvidence = testPassEvidence.filter(isTestSummaryLine);
        const cited = summaryEvidence[testEvidenceIndex] || latest?.command;
        if (cited) {
          evidence.push({ criterionId: criterion.id, status: "passed", evidence: cited });
          testEvidenceIndex += 1;
        }
      }
      continue;
    }

    if (isNoTestEditsCriterion) {
      if (testWriteAudit && testWriteAudit.changed === false && typeof testWriteAudit.summary === "string") {
        evidence.push({ criterionId: criterion.id, status: "passed", evidence: testWriteAudit.summary });
      }
      continue;
    }

    const isPreservedTestCaseCriterion = /\b(?:test cases?|assertions?)\b[\s\S]{0,80}\b(?:unchanged|preserved|retained|remain(?:s|ed)? the same)\b/i.test(criterionText) ||
      /\b(?:preserve|retain|keep)\b[\s\S]{0,80}\b(?:test cases?|assertions?)\b/i.test(criterionText);
    if (isPreservedTestCaseCriterion && allLatestChecksPassed) {
      const required = coverageTokens(criterionText);
      for (const [key, before] of testSourcesBeforeByPath) {
        const after = testSourcesByPath.get(key);
        if (!after || after.tool !== "read_back_after_apply") continue;
        const beforeLines = String(before.result.content || "").split(/\r?\n/).filter(line => /\b(?:test|it)\s*\(/i.test(line));
        const afterLines = new Set(String(after.result.content || "").split(/\r?\n/).filter(line => /\b(?:test|it)\s*\(/i.test(line)));
        const preserved = beforeLines.find(line => {
          if (!afterLines.has(line)) return false;
          const tokens = coverageTokens(line, true);
          const overlap = [...required].filter(token => tokens.has(token));
          return overlap.length >= Math.max(1, Math.ceil(required.size * 0.4));
        });
        if (preserved) {
          evidence.push({ criterionId: criterion.id, status: "passed", evidence: JSON.stringify(preserved.trim()).slice(1, -1) });
          break;
        }
      }
      if (evidence.some(item => item.criterionId === criterion.id)) continue;
    }

    if (isNoFileEditCriterion && !isBehaviorPreservationCriterion && fileWriteAudit && Array.isArray(fileWriteAudit.readPaths) && Array.isArray(fileWriteAudit.appliedPaths)) {
      const candidates = [...criterionText.matchAll(/\b[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,12}\b/g)].map(match => match[0].replace(/\\/g, "/").toLowerCase());
      const untouched = candidates.find(candidate => fileWriteAudit.readPaths.some(value => String(value).replace(/\\/g, "/").toLowerCase().endsWith(candidate)) &&
        !fileWriteAudit.appliedPaths.some(value => String(value).replace(/\\/g, "/").toLowerCase().endsWith(candidate)));
      if (untouched) {
        evidence.push({ criterionId: criterion.id, status: "passed", evidence: untouched });
        continue;
      }
    }

    const preservesNamedFileBehavior = isBehaviorPreservationCriterion;
    if (preservesNamedFileBehavior && allLatestChecksPassed && fileWriteAudit && Array.isArray(fileWriteAudit.readPaths) && Array.isArray(fileWriteAudit.appliedPaths)) {
      const target = [...criterionText.matchAll(/\b[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,12}\b/g)]
        .map(match => match[0].replace(/\\/g, "/").toLowerCase()).find(candidate =>
          fileWriteAudit.readPaths.some(value => String(value).replace(/\\/g, "/").toLowerCase().endsWith(candidate)) &&
          !fileWriteAudit.appliedPaths.some(value => String(value).replace(/\\/g, "/").toLowerCase().endsWith(candidate)));
      if (target) {
        for (const source of testFileReadbacks) {
          const testPath = source.result.path.replace(/\\/g, "/").toLowerCase();
          const testLines = source.result.content.split(/\r?\n/);
          const importsTarget = testLines.some(line => {
            const requirePath = /require\((['"])([^'"]+)\1\)/.exec(line)?.[2];
            if (!requirePath || !requirePath.startsWith(".")) return false;
            const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(testPath), requirePath));
            return [resolved, resolved + ".js", resolved + ".cjs", resolved + ".mjs"].some(candidate => candidate.endsWith(target));
          });
          if (!importsTarget) continue;
          for (const line of testLines) {
            const call = /\b(?:test|it)\s*\(\s*(['"])(.*?)\1/.exec(line);
            if (!call || !/\bassert\.(?:equal|deepEqual|strictEqual|ok)\s*\(/.test(line)) continue;
            const passed = testPassEvidence.find(output => isPassingTestLine(output) && output.includes(call[2]));
            if (!passed) continue;
            evidence.push({ criterionId: criterion.id, status: "passed", evidence: passed });
            break;
          }
          if (evidence.some(item => item.criterionId === criterion.id)) break;
        }
      }
      if (evidence.some(item => item.criterionId === criterion.id)) continue;
    }

    if (isTestCoverageCriterion && !allLatestChecksPassed) continue;

    const coverageEvidence = explicitCoverageEvidence(criterionText);
    if (coverageEvidence && !evidence.some(item => item.evidence === coverageEvidence)) {
      evidence.push({ criterionId: criterion.id, status: "passed", evidence: coverageEvidence });
      continue;
    }

    const passingTestEvidence = passingTestNameEvidence(criterionText);
    if (passingTestEvidence && !evidence.some(item => item.evidence === passingTestEvidence)) {
      evidence.push({ criterionId: criterion.id, status: "passed", evidence: passingTestEvidence });
      continue;
    }

    const text = criterionText.toLowerCase();
    let mentioned = usableReadbacks.filter(item => {
      const normalized = item.result.path.toLowerCase().replace(/\\/g, "/");
      const basename = normalized.split("/").pop();
      return text.includes(normalized) || text.includes(basename) ||
        (requestedPaths.length === 1 && requestedPaths[0] === normalized) ||
        (requestedPaths.length === 0 && readbacks.length === 1);
    });
    if (mentioned.length > 1 && /\bre[- ]?export(?:s|ed)?\b/i.test(criterionText)) {
      const allModuleNames = [...criterionText.matchAll(/\b([A-Za-z0-9_.-]+\.[cm]?[jt]sx?)\b/gi)].map(match => match[1]);
      const publicModuleName = (/\b(?:in|to|through|via)\s+([A-Za-z0-9_.-]+\.[cm]?[jt]sx?)\b/i.exec(criterionText)?.[1] || allModuleNames[0])?.toLowerCase();
      const publicModule = publicModuleName && mentioned.find(item => item.result.path.toLowerCase().replace(/\\/g, "/").split("/").pop() === publicModuleName);
      if (publicModule) mentioned = [publicModule];
    }
    if (mentioned.length !== 1) continue;
    if (mentioned.length === 1 && /\bexport(?:ed|s)?\b/i.test(criterionText)) {
      const contentLines = mentioned[0].result.content.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const declaration = contentLines.find(line => /\bfunction\s+[A-Za-z_$][\w$]*\s*\(/.test(line));
      const functionName = declaration && /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/.exec(declaration)?.[1];
      const exportLine = functionName && contentLines.find(line =>
        new RegExp("(?:module\\.exports\\s*=\\s*\\{[^}]*\\b" + functionName + "\\b[^}]*\\}|module\\.exports\\." + functionName + "\\s*=|exports\\." + functionName + "\\s*=)").test(line)
      );
      if (declaration && exportLine) {
        evidence.push({ criterionId: criterion.id, status: "passed", evidence: exportLine });
        continue;
      }
      if (/\bre[- ]?export(?:s|ed)?\b/i.test(criterionText)) {
        const exportedNames = new Set();
        for (const match of mentioned[0].result.content.matchAll(/module\.exports\s*=\s*\{([^}]*)\}/g)) {
          for (const field of match[1].split(",")) {
            const name = /^\s*([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(field)?.[1];
            if (name) exportedNames.add(name);
          }
        }
        const bindings = [];
        for (const match of mentioned[0].result.content.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\((['"])([^'"]+)\2\)/g)) {
          for (const field of match[1].split(",")) {
            const name = /^\s*([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(field)?.[1];
            if (name) bindings.push({ name, source: match[3] });
          }
        }
        const exportsAverage = [...exportedNames].find(name => criterionText.includes(name));
        const binding = bindings.find(item => item.name === exportsAverage);
        if (binding && binding.source.startsWith(".")) {
          const resolvedImport = path.posix.normalize(path.posix.join(path.posix.dirname(mentioned[0].result.path.replace(/\\/g, "/")), binding.source));
          const possiblePaths = new Set([resolvedImport, resolvedImport + ".js", resolvedImport + ".cjs", resolvedImport + ".mjs", path.posix.join(resolvedImport, "index.js")]);
          const sourceReadback = readbacks.find(item => possiblePaths.has(item.result.path.replace(/\\/g, "/")) &&
            new RegExp("(?:module\\.exports\\s*=\\s*\\{[^}]*\\b" + exportsAverage + "\\b|exports\\." + exportsAverage + "\\s*=)").test(item.result.content));
          if (sourceReadback) {
            const importLine = contentLines.find(line => /require\(/.test(line) && new RegExp("\\b" + exportsAverage + "\\b").test(line));
            if (importLine) {
              evidence.push({ criterionId: criterion.id, status: "passed", evidence: JSON.stringify(importLine).slice(1, -1) });
              continue;
            }
          }
        }
      }
    }
    const behaviorEvidence = behaviorTestEvidence(description);
    if (behaviorEvidence) {
      evidence.push({ criterionId: criterion.id, status: "passed", evidence: behaviorEvidence });
      continue;
    }
    if (mentioned.length !== 1) continue;

    const item = mentioned[0];
    const needsContent = /\b(contain|content|text|phrase|exact|match|include|export|expect|value|number)\b/i.test(criterionText);
    if (!needsContent) {
      evidence.push({ criterionId: criterion.id, status: "passed", evidence: item.result.path });
      continue;
    }

    if (requestedText) {
      const exactRequested = /\bexactly\b/i.test(String(objective.originalRequest || "") + " " + criterionText);
      if (exactRequested ? item.result.content !== requestedText : !item.result.content.includes(requestedText)) continue;
      evidence.push({ criterionId: criterion.id, status: "passed", evidence: requestedText });
      continue;
    }

    // For criteria such as "sample.js exports the number 2", cite the exact
    // read-back line containing the requested literal and the relevant code operation.
    const literalMatch = /\b(?:number|value)\s+(-?(?:\d+(?:\.\d+)?|\.\d+))\b/i.exec(criterionText);
    const quotedMatch = /["']([^"']{1,200})["']/.exec(criterionText);
    const expectedLiteral = literalMatch?.[1] || quotedMatch?.[1] || null;
    if (!expectedLiteral) continue;
    const escaped = expectedLiteral.replace(/[^A-Za-z0-9_]/g, "\\$&");
    const literalPattern = new RegExp("(^|[^A-Za-z0-9_.])" + escaped + "($|[^A-Za-z0-9_.])");
    const requiresTestLine = /\b(test|expect|assert|test case)\b/i.test(description);
    const requiresExportLine = /\b(export|exports|return|assign)\b/i.test(description);
    const excerpt = item.result.content.split(/\r?\n/).map(line => line.trim()).find(line =>
      literalPattern.test(line) &&
      (requiresTestLine ? /\b(assert|expect|equal|toBe|test)\b/i.test(line) :
        requiresExportLine ? /\b(export|module\.exports|return)\b/i.test(line) : true)
    );
    if (!excerpt) continue;
    evidence.push({ criterionId: criterion.id, status: "passed", evidence: excerpt });
  }
  return evidence;
}
class AgentRuntime {
  constructor({
    root, model, taskDirectory, memoryDirectory, allowTests = false, autonomous = false,
    modelAdapter, proposalEngine, authorizedRoots = [], authorizedRootsProvider = null,
    commandApprovalProvider = null
  } = {}) {
    if (!root) throw new Error("Choose a workspace before starting an agent task.");
    this.root = root;
    this.model = modelAdapter || new OllamaModel({ model });
    this.taskStore = taskDirectory ? new TaskStore(path.resolve(taskDirectory)) : null;
    this.autonomous = autonomous === true;
    this.allowTests = allowTests === true || this.autonomous;
    this.proposalEngine = proposalEngine || null;
    this.authorizedRoots = Array.isArray(authorizedRoots) ? authorizedRoots : [];
    this.authorizedRootsProvider = typeof authorizedRootsProvider === "function" ? authorizedRootsProvider : null;
    this.commandApprovalProvider = typeof commandApprovalProvider === "function" ? commandApprovalProvider : null;
    this.memoryStore = memoryDirectory ? new ProjectMemoryStore(path.resolve(memoryDirectory), path.resolve(root)) : null;
    this.activeController = null;
    this.activeTaskId = null;
  }

  cancel(taskId) {
    if (!this.activeController || !this.activeTaskId || taskId !== this.activeTaskId) return false;
    this.activeController.abort(new Error("Cancelled by user."));
    return true;
  }

  createExecutor(signal) {
    return new ToolExecutor({
      root: this.root,
      commandApproval: this.autonomous ? true : (this.allowTests ? (this.commandApprovalProvider || true) : false),
      signal,
      authorizedRoots: this.authorizedRoots,
      authorizedRootsProvider: this.authorizedRootsProvider,
      autonomous: this.autonomous,
      memoryStore: this.memoryStore
    });
  }

  async checkpointEvent(event, callerEvent) {
    if (this.taskStore && event.task) {
      try { await this.taskStore.save({ ...event.task, workspaceRoot: path.resolve(this.root) }); }
      catch (error) { this.persistenceWarning = "Task checkpoint could not be saved: " + error.message; }
    }
    if (typeof callerEvent === "function") await callerEvent(event);
  }

  async run(request, options = {}) {
    const controller = new AbortController();
    this.activeController = controller;
    const callerEvent = options.onEvent;
    try {
      const draft = createObjectiveDraft(request);
      this.activeTaskId = draft.id;
      if (typeof callerEvent === "function") await callerEvent({ type: "objective_analysis", task: { id: draft.id, status: "needs_analysis" } });
      let objective;
      try {
        objective = await this.model.analyzeObjective(draft, { signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) {
          const task = { id: draft.id, status: "cancelled", objective: draft, conversation: [] };
          if (typeof callerEvent === "function") await callerEvent({ type: "task_cancelled", task });
          return { status: "cancelled", task };
        }
        throw error;
      }
      if (objective.status === "needs_clarification") {
        return { status: "needs_clarification", objective, questions: objective.ambiguities };
      }
      const executor = this.createExecutor(controller.signal);
      const orchestrator = new AgentOrchestrator({ model: this.model, executor });
      let result = await orchestrator.run(objective, {
        ...options,
        signal: controller.signal,
        onEvent: event => this.checkpointEvent(event, callerEvent)
      });
      result.objective = objective;
      if (this.autonomous && this.proposalEngine && !result.proposal?.changes?.length) {
        const deterministicCorrection = await proposeExplicitTestExpectationCorrection(this.root, objective.originalRequest);
        if (deterministicCorrection) {
          result.proposal = { summary: deterministicCorrection.summary, changes: deterministicCorrection.changes };
          executor.proposal = result.proposal;
          recordTaskObservation(result.task, {
            type: "deterministic_exact_test_correction",
            path: deterministicCorrection.evidence.path,
            from: deterministicCorrection.evidence.from,
            to: deterministicCorrection.evidence.to,
            call: deterministicCorrection.evidence.call,
            summary: "Applied the single uniquely matched numeric assertion correction explicitly requested by the user."
          });
        }
      }
      if (result.proposal && this.proposalEngine) {
        const normalizedPaths = normalizeExplicitExactContent(objective, result.proposal);
        if (normalizedPaths.length && Array.isArray(result.task?.observations)) {
          result.task.observations.push({ type: "tool_result", tool: "exact_content_normalization", result: { paths: normalizedPaths, summary: "Removed only surrounding whitespace to match the explicitly requested exact content." } });
        }
        result.reviewProposal = await this.stageProposal(result.proposal, result.task?.plan || []);
        if (this.autonomous && result.reviewProposal?.token) {
          result = await this.finishAutonomous(result, objective, executor, options, controller.signal);
        }
      }
      if (this.memoryStore && result.task) {
        const paths = result.autonomous?.applied || [];
        await this.memoryStore.recordOutcome({ paths, tests: result.autonomous?.checks || result.task.testResults || [], status: result.status }).catch(error => {
          result.memoryWarning = "Project memory could not be updated: " + error.message;
        });
      }
      if (this.taskStore && result.task) {
        try { await this.taskStore.save({ ...result.task, workspaceRoot: path.resolve(this.root) }); }
        catch (error) { result.persistenceWarning = "Task result could not be saved: " + error.message; }
      }
      return { ...result, objective, ...(this.persistenceWarning ? { persistenceWarning: this.persistenceWarning } : {}) };
    } finally {
      if (this.activeController === controller) {
        this.activeController = null;
        this.activeTaskId = null;
      }
    }
  }

  async detectTestCommands() {
    const root = await fs.realpath(this.root);
    try {
      const packagePath = path.join(root, "package.json");
      const stat = await fs.stat(packagePath);
      if (stat.isFile() && stat.size <= 1_000_000) {
        const data = JSON.parse(await fs.readFile(packagePath, "utf8"));
        const scripts = data?.scripts || {};
        const commands = [];
        if (typeof scripts.test === "string" && scripts.test.trim()) commands.push("npm test");
        if (typeof scripts.check === "string" && scripts.check.trim()) commands.push("npm run check");
        return { commands, detectedFrom: "package.json" };
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    for (const [filename, command] of [
      ["pyproject.toml", "python -m pytest"], ["pytest.ini", "python -m pytest"],
      ["Cargo.toml", "cargo test"], ["go.mod", "go test ./..."], ["pom.xml", "mvn test"]
    ]) {
      try { await fs.access(path.join(root, filename)); return { commands: [command], detectedFrom: filename }; }
      catch {}
    }
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      if (entries.some(item => item.isFile() && item.name.endsWith(".csproj"))) {
        return { commands: ["dotnet test"], detectedFrom: "project file" };
      }
    } catch {}
    return { commands: [], detectedFrom: null };
  }

  async finishAutonomous(initialResult, originalObjective, initialExecutor, options, signal) {
    const applied = [];
    const recoverySnapshots = [];
    const allChecks = [];
    const allObservations = [...(initialResult.task?.observations || [])];
    let currentResult = initialResult;
    let currentExecutor = initialExecutor;
    let repairAttempts = 0;
    let checksSkipped = null;
    let readBackCount = 0;
    let coverageGate = null;
    const testPlan = await this.detectTestCommands();

    // Record baseline reads for explicitly named workspace files. This allows
    // no-change requirements to be checked against the actual apply audit.
    const objectiveFileMentions = [...String(originalObjective.originalRequest || "").matchAll(/\b[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,12}\b/g)].map(match => match[0]);
    const alreadyRead = new Set(allObservations.filter(item => item?.type === "tool_result" &&
      ["read_file", "read_file_range", "read_back_after_apply"].includes(item.tool) && typeof item.result?.path === "string")
      .map(item => String(item.result.path).replace(/\\/g, "/").toLowerCase()));
    for (const filePath of new Set(objectiveFileMentions)) {
      const key = filePath.replace(/\\/g, "/").toLowerCase();
      if (alreadyRead.has(key)) continue;
      try {
        const roots = this.authorizedRootsProvider ? await this.authorizedRootsProvider() : this.authorizedRoots;
        const target = await resolveAccessiblePath(await fs.realpath(this.root), validateRelativePath(filePath), roots, false);
        const stat = await fs.stat(target.absolute);
        if (!stat.isFile() || stat.size > 1_000_000) continue;
        const observation = { type: "tool_result", tool: "read_file", result: { path: target.displayPath, content: await fs.readFile(target.absolute, "utf8"), byteLength: stat.size } };
        allObservations.push(observation);
        if (currentExecutor.taskState) currentExecutor.taskState.recordObservation(observation);
      } catch (error) {
        if (!new Set(["ENOENT", "ENOTDIR"]).has(error.code)) throw error;
      }
    }

    // A passing pre-existing suite cannot establish an explicit request for
    // new test coverage. Ask the same local agent for a narrowly scoped test
    // proposal before applying the implementation. Keep the source proposal
    // intact and admit only test-path edits from this supplemental pass.
    if (requestExplicitlyRequestsTestCoverage(originalObjective.originalRequest) && currentExecutor.proposal?.changes?.length) {
      coverageGate = {
        requested: true,
        attempted: false,
        status: proposalHasTestChanges(currentExecutor.proposal) ? "primary_proposal_includes_test_changes" : "pending",
        originalProposalPaths: currentExecutor.proposal.changes.map(change => change.path)
      };
    }
    if (coverageGate && !proposalHasTestChanges(currentExecutor.proposal)) {
      coverageGate.attempted = true;
      coverageGate.status = "running";
      const testCriteria = (originalObjective.acceptanceCriteria || []).filter(item =>
        /\b(?:tests?|test cases|assertions|coverage)\b/i.test(String(item.description || "") + " " + String(item.verification || ""))
      );
      const focusedRequest = [
        "Focused test-coverage pass for the user's original coding request.",
        "Original request: " + originalObjective.originalRequest,
        "Only create or update relevant test files. Do not change implementation files or unrelated tests.",
        "Required coverage criteria:",
        ...(testCriteria.length ? testCriteria.map(item => "- " + item.description + " Verification: " + item.verification) : ["- Add meaningful assertions for every explicitly requested input, behavior, or edge case."]),
        "Inspect the current implementation and existing test conventions first. Preserve existing assertions and report uncertainty rather than inventing behavior."
      ].join("\n");
      const focusedObjective = establishObjective(createObjectiveDraft(focusedRequest), {
        canonicalObjective: focusedRequest,
        requirements: testCriteria.length ? testCriteria.map(item => item.description) : [originalObjective.originalRequest],
        constraints: ["Only modify relevant test files", "Do not change implementation files", "Do not weaken or remove existing assertions"],
        exclusions: ["Do not modify implementation files", "Do not modify unrelated files"],
        ambiguities: [],
        acceptanceCriteria: testCriteria
      });
      const coverageExecutor = this.createExecutor(signal);
      const discoveredTests = await coverageExecutor.execute("discover_tests", {});
      const knownTestPaths = Array.isArray(discoveredTests?.files) ? discoveredTests.files : [];
      coverageGate.testFilesDiscovered = knownTestPaths;
      const testFileGuidance = knownTestPaths.length
        ? "Existing test files discovered in this workspace: " + knownTestPaths.join(", ") + ". Prefer the relevant existing file and preserve its current assertions."
        : "No existing test files were discovered; create a conventional test file consistent with the project framework. This request explicitly authorizes the needed test-file change.";
      focusedObjective.originalRequest += "\n\n" + testFileGuidance + "\nThe proposal must include at least one test-file path; a source-only proposal does not satisfy this focused pass.";
      const coverageOrchestrator = new AgentOrchestrator({ model: this.model, executor: coverageExecutor });
      const coverageResult = await coverageOrchestrator.run(focusedObjective, {
        ...options,
        signal,
        onEvent: event => this.checkpointEvent(event, options.onEvent)
      });
      const proposedTests = (coverageResult.proposal?.changes || []).filter(change => isTestPath(change.path));
      coverageGate.status = proposedTests.length ? "test_changes_proposed" : "no_test_changes_proposed";
      coverageGate.resultStatus = coverageResult.status;
      coverageGate.proposedPaths = (coverageResult.proposal?.changes || []).map(change => change.path);
      if (signal.aborted) throw new Error("Autonomous run cancelled during supplemental test coverage generation.");
      if (proposedTests.length) {
        const combined = mergeSupplementalTestChanges(currentExecutor.proposal, { changes: proposedTests });
        if (currentResult.reviewProposal?.token) await this.proposalEngine.discard(currentResult.reviewProposal.token);
        currentExecutor.proposal = combined;
        currentResult.proposal = combined;
        currentResult.reviewProposal = await this.stageProposal(combined, currentResult.task?.plan || []);
        if (!currentResult.reviewProposal?.token) throw new Error("Could not stage the implementation and supplemental test changes together.");
        recordTaskObservation(currentResult.task, {
          type: "supplemental_test_coverage",
          paths: proposedTests.map(change => change.path),
          summary: "A focused local-model pass added requested test-file changes before application."
        });
      } else {
        recordTaskObservation(currentResult.task, {
          type: "supplemental_test_coverage_incomplete",
          summary: "The focused test-coverage pass did not produce a test-file change; implementation verification will remain incomplete if requested coverage is still absent."
        });
      }
    }

    for (let cycle = 0; cycle <= 2; cycle += 1) {
      if (signal.aborted) throw new Error("Autonomous run cancelled before applying the next change.");
      let staged = currentExecutor.proposal;
      if (!staged?.changes?.length || !currentResult.reviewProposal?.token) break;
      const changedProposal = await filterUnchangedChanges(this.root, staged.changes);
      if (!changedProposal.length) {
        await this.proposalEngine.discard(currentResult.reviewProposal.token);
        currentExecutor.taskState?.recordObservation({ type: "stagnant_proposal", summary: "The staged proposal contains no file changes compared with the current workspace; stopped the ineffective retry." });
        break;
      }
      if (changedProposal.length !== staged.changes.length) {
        await this.proposalEngine.discard(currentResult.reviewProposal.token);
        const reduced = { ...staged, changes: changedProposal };
        staged = reduced;
        currentExecutor.proposal = reduced;
        currentResult.reviewProposal = await this.stageProposal(reduced, reduced.plan || currentResult.task?.plan || []);
        if (!currentResult.reviewProposal?.token) throw new Error("Could not restage the non-empty changes in the proposal.");
      }
      if (staged.changes.some(change => String(change.path).startsWith("@external/"))) {
        throw new Error("Autonomous changes are limited to the selected workspace. External-folder proposals remain approval-only.");
      }
      const bindingErrors = findCommonJsProposalBindingErrors(staged.changes);
      if (bindingErrors.length) {
        if (currentResult.reviewProposal?.token) await this.proposalEngine.discard(currentResult.reviewProposal.token);
        currentResult.reviewProposal = null;
        recordTaskObservation(currentResult.task, {
          type: "proposal_static_validation_failed",
          errors: bindingErrors,
          summary: "The CommonJS proposal was not applied because its cross-file bindings are inconsistent."
        });
        break;
      }
      const protectedTests = await findUnauthorizedExistingTestEdits(this.root, originalObjective.originalRequest, staged.changes);
      if (protectedTests.length) {
        const safeChanges = filterChangesByPath(staged.changes, protectedTests);
        if (!safeChanges.length) throw new Error("Autonomous run refused to modify existing tests that were not requested: " + protectedTests.join(", ") + ". Keep the tests unchanged and repair the implementation instead.");
        await this.proposalEngine.discard(currentResult.reviewProposal.token);
        const safeProposal = { ...staged, changes: safeChanges };
        staged = safeProposal;
        currentExecutor.proposal = safeProposal;
        currentResult.reviewProposal = await this.stageProposal(safeProposal, safeProposal.plan || currentResult.task?.plan || []);
        currentExecutor.taskState?.recordObservation({ type: "protected_test_edits_removed", paths: protectedTests, summary: "Unrequested edits to existing tests were discarded; implementation changes remain staged." });
        if (!currentResult.reviewProposal?.token) throw new Error("Could not restage the implementation after removing unrequested test edits.");
      }

      if (requestExplicitlyForbidsAllTestEdits(originalObjective.originalRequest)) {
        const forbiddenTestPaths = staged.changes.filter(change => isTestPath(change.path)).map(change => change.path);
        if (forbiddenTestPaths.length) {
          const safeChanges = filterChangesByPath(staged.changes, forbiddenTestPaths);
          await this.proposalEngine.discard(currentResult.reviewProposal.token);
          if (!safeChanges.length) {
            currentResult.reviewProposal = null;
            recordTaskObservation(currentResult.task, {
              type: "test_edits_refused",
              paths: forbiddenTestPaths,
              summary: "No test files were applied because the original request forbids test edits."
            });
            break;
          }
          staged = { ...staged, changes: safeChanges };
          currentExecutor.proposal = staged;
          currentResult.reviewProposal = await this.stageProposal(staged, staged.plan || currentResult.task?.plan || []);
          if (!currentResult.reviewProposal?.token) throw new Error("Could not restage implementation changes after removing forbidden test edits.");
          recordTaskObservation(currentResult.task, {
            type: "test_edits_refused",
            paths: forbiddenTestPaths,
            summary: "Test-file changes were excluded because the original request forbids test edits."
          });
        }
      }

      const writeResult = await this.proposalEngine.apply(currentResult.reviewProposal.token, []);
      applied.push(...writeResult.applied);
      if (writeResult.recoverySnapshot?.id) recoverySnapshots.push(writeResult.recoverySnapshot.id);
      const appliedTestPaths = writeResult.applied.filter(isTestPath);
      allObservations.push({
        type: "tool_result",
        tool: "test_write_audit",
        result: {
          changed: appliedTestPaths.length > 0,
          paths: appliedTestPaths,
          summary: appliedTestPaths.length ? "Test files applied: " + appliedTestPaths.join(", ") : "No test file paths were applied."
        }
      });
      const readPaths = [...new Set(allObservations.flatMap(item =>
        item?.type === "tool_result" && ["read_file", "read_file_range", "read_back_after_apply"].includes(item.tool) && typeof item.result?.path === "string"
          ? [item.result.path] : []
      ))];
      allObservations.push({
        type: "tool_result",
        tool: "file_write_audit",
        result: { appliedPaths: writeResult.applied, readPaths }
      });

      for (const change of staged.changes) {
        const safe = validateRelativePath(change.path);
        const absolute = path.resolve(this.root, safe);
        const relative = path.relative(path.resolve(this.root), absolute);
        if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
          throw new Error("Applied file path escaped the selected workspace during read-back verification.");
        }
        await assertParentInside(await fs.realpath(this.root), absolute);
        const actual = await fs.readFile(absolute, "utf8");
        if (actual !== change.content) throw new Error("Read-back verification failed for " + change.path + ".");
        readBackCount += 1;
        const observation = {
          type: "tool_result",
          tool: "read_back_after_apply",
          result: { path: change.path, content: actual.slice(0, 6000), byteLength: Buffer.byteLength(actual), verified: true }
        };
        allObservations.push(observation);
        if (currentExecutor.taskState) currentExecutor.taskState.recordObservation(observation);
      }

      if (!testPlan.commands.length) {
        checksSkipped = "No recognized project test/check command was found.";
        break;
      }
      const cycleChecks = [];
      for (const command of testPlan.commands) {
        try {
          const check = await currentExecutor.execute("run_tests", { command });
          cycleChecks.push(check);
          allChecks.push(check);
          allObservations.push({
            type: "tool_result",
            tool: "autonomous_test",
            result: { command: check.command, passed: check.passed, exitCode: check.exitCode, output: String(check.output || "").slice(0, 12000) }
          });
        } catch (error) {
          const blocked = error.code === "ENOENT" || /not found|not recognized/i.test(error.message);
          const check = { command, passed: false, blocked, exitCode: null, output: error.message };
          cycleChecks.push(check);
          allChecks.push(check);
          allObservations.push({ type: "tool_result", tool: "autonomous_test", result: check });
        }
      }
      const hardFailures = cycleChecks.filter(item => item.passed === false && !item.blocked);
      const unavailableChecks = cycleChecks.filter(item => item.blocked);
      let repairReason = "";
      let unmetCriteria = [];
      if (!hardFailures.length) {
        if (unavailableChecks.length) {
          checksSkipped = "A recognized test command could not start: " + unavailableChecks.map(item => item.command).join(", ");
          break;
        }
        const derived = buildAutonomousAcceptanceEvidence(originalObjective, allObservations, allChecks);
        const merged = new Map((Array.isArray(initialResult.evidence) ? initialResult.evidence : []).map(item => [item.criterionId, item]));
        for (const item of derived) if (!merged.has(item.criterionId) || merged.get(item.criterionId).status !== "passed") merged.set(item.criterionId, item);
        const preview = verifyAcceptanceEvidence(originalObjective, [...merged.values()], allChecks,
          [...allObservations, ...(currentExecutor.taskState?.observations || [])],
          { proposalRequired: requestRequiresCodeProposal(originalObjective), proposalPresent: applied.length > 0 });
        if (preview.complete) break;
        unmetCriteria = preview.criteria.filter(item => item.status !== "passed");
        repairReason = "Checks passed, but these original acceptance criteria remain unverified:\n" +
          unmetCriteria.map(item => "- " + item.id + ": " + item.description).join("\n");
      }
      if (repairAttempts >= 2) break;

      repairAttempts += 1;
      const failureDetails = hardFailures.map(item =>
        "COMMAND: " + item.command + "\nEXIT CODE: " + item.exitCode + "\nOUTPUT:\n" + String(item.output || "").slice(-10000)
      ).join("\n\n");
      const repairRequest = [
        "Repair the coding change that was just applied to this selected project workspace.",
        "Original task: " + originalObjective.originalRequest,
        hardFailures.length
          ? "The actual project test/check command failed after the change. Inspect the current files and exact failure, make the smallest correction, stage the repair, and do not claim success until checks are rerun."
          : "The checks passed but required acceptance evidence is missing. Inspect current files and test coverage, satisfy the original requirements, add or update tests only where the original request allows, and stage a focused repair. Do not weaken or remove existing assertions.",
        !hardFailures.length
          ? "Previously applied paths: " + applied.join(", ") + ". Do not repeat unchanged edits. For any unmet criterion requiring tests, inspect the current test files and add meaningful assertions for the requested cases; a passing unrelated test command is not coverage. Keep implementation and test changes consistent."
          : null,
        hardFailures.length ? "Observed failing output:\n" + failureDetails : repairReason
      ].filter(Boolean).join("\n\n");
      const repairDraft = createObjectiveDraft(repairRequest);
      const repairCriteria = unmetCriteria.length
        ? originalObjective.acceptanceCriteria.filter(item => unmetCriteria.some(unmet => unmet.id === item.id))
        : originalObjective.acceptanceCriteria;
      const repairObjective = establishObjective(repairDraft, {
        canonicalObjective: repairRequest,
        requirements: [...(originalObjective.requirements || []), ...unmetCriteria.map(item => item.description)],
        constraints: originalObjective.constraints || [],
        exclusions: originalObjective.exclusions || [],
        ambiguities: [],
        acceptanceCriteria: repairCriteria
      });

      currentExecutor = this.createExecutor(signal);
      const repairOrchestrator = new AgentOrchestrator({ model: this.model, executor: currentExecutor });
      currentResult = await repairOrchestrator.run(repairObjective, {
        ...options,
        signal,
        onEvent: event => this.checkpointEvent(event, options.onEvent)
      });
      if (!currentResult.proposal?.changes?.length) break;
      currentResult.reviewProposal = await this.stageProposal(currentResult.proposal, currentResult.task?.plan || []);
      if (!currentResult.reviewProposal?.token) break;
    }

    const finalTask = currentExecutor.taskState;
    const derivedEvidence = buildAutonomousAcceptanceEvidence(originalObjective, allObservations, allChecks);
    const suppliedEvidence = Array.isArray(initialResult.evidence) ? initialResult.evidence : [];
    const evidenceById = new Map(suppliedEvidence.map(item => [item.criterionId, item]));
    for (const item of derivedEvidence) if (!evidenceById.has(item.criterionId) || evidenceById.get(item.criterionId).status !== "passed") evidenceById.set(item.criterionId, item);
    const finalEvidence = [...evidenceById.values()];
    const verification = verifyAcceptanceEvidence(
      originalObjective,
      finalEvidence,
      allChecks,
      [...allObservations, ...(finalTask?.observations || [])],
      { proposalRequired: requestRequiresCodeProposal(originalObjective), proposalPresent: applied.length > 0 }
    );
    const testsFailed = allChecks.some(item => item.passed === false && !item.blocked);
    const checksUnavailable = allChecks.some(item => item.blocked);
    const complete = verification.complete && !testsFailed && !checksUnavailable;
    if (finalTask) {
      finalTask.recordObservation({
        type: "autonomous_execution",
        applied,
        readBackVerified: readBackCount,
        checks: allChecks.map(item => ({ command: item.command, passed: item.passed, blocked: item.blocked || false })),
        repairAttempts
      });
      finalTask.transition(complete ? "completed" : "partially_completed");
      currentResult.task = finalTask.snapshot();
    } else if (currentResult.task) {
      currentResult.task.status = complete ? "completed" : "partially_completed";
    }
    currentResult.status = complete ? "completed" : "partially_completed";
    currentResult.verification = verification;
    currentResult.reviewProposal = null;
    currentResult.autonomous = {
      applied: [...new Set(applied)],
      readBackVerified: readBackCount,
      recoverySnapshots,
      checks: allChecks,
      checksSkipped,
      repairAttempts,
      coverageGate,
      modelMetrics: typeof this.model.getPerformanceSnapshot === "function" ? this.model.getPerformanceSnapshot() : null,
      verificationComplete: complete
    };
    const checkSummary = allChecks.length
      ? allChecks.map(item => item.command + ": " + (item.passed ? "passed" : item.blocked ? "could not start" : "failed")).join("; ")
      : (checksSkipped || "No test/check command was run.");
    currentResult.summary = String(currentResult.summary || "Agent run finished.") +
      "\n\nAutonomous execution: applied " + applied.length + " file change(s); read-back verified " + readBackCount +
      " file(s). Checks: " + checkSummary + ". Automatic repair attempts: " + repairAttempts +
      ". Acceptance verification: " + (complete ? "passed" : "incomplete; unmet criteria remain unverified") + ".";
    return currentResult;
  }

  async resume(taskId, options = {}) {
    if (!this.taskStore) throw new Error("Task persistence is not configured.");
    const controller = new AbortController();
    this.activeController = controller;
    this.activeTaskId = taskId;
    try {
      const snapshot = await this.taskStore.load(taskId);
      const objective = snapshot.objective;
      if (!objective || typeof objective.originalRequest !== "string") throw new Error("Saved task objective is invalid.");
      if (snapshot.workspaceRoot !== path.resolve(this.root)) throw new Error("This saved task belongs to a different or unverified workspace.");
      const executor = this.createExecutor(controller.signal);
      const orchestrator = new AgentOrchestrator({ model: this.model, executor });
      const callerEvent = options.onEvent;
      let result = await orchestrator.run(objective, {
        ...options,
        signal: controller.signal,
        resumeSnapshot: snapshot,
        onEvent: event => this.checkpointEvent(event, callerEvent)
      });
      result.objective = objective;
      if (result.proposal && this.proposalEngine) {
        const normalizedPaths = normalizeExplicitExactContent(objective, result.proposal);
        if (normalizedPaths.length && Array.isArray(result.task?.observations)) {
          result.task.observations.push({ type: "tool_result", tool: "exact_content_normalization", result: { paths: normalizedPaths, summary: "Removed only surrounding whitespace to match the explicitly requested exact content." } });
        }
        result.reviewProposal = await this.stageProposal(result.proposal, result.task?.plan || []);
        if (this.autonomous && result.reviewProposal?.token) {
          result = await this.finishAutonomous(result, objective, executor, options, controller.signal);
        }
      }
      if (this.memoryStore && result.task) {
        await this.memoryStore.recordOutcome({
          paths: result.autonomous?.applied || [],
          tests: result.autonomous?.checks || result.task.testResults || [],
          status: result.status
        }).catch(error => { result.memoryWarning = "Project memory could not be updated: " + error.message; });
      }
      if (result.task) {
        try { await this.taskStore.save({ ...result.task, workspaceRoot: path.resolve(this.root) }); }
        catch (error) { result.persistenceWarning = "Task result could not be saved: " + error.message; }
      }
      return { ...result, objective, ...(this.persistenceWarning ? { persistenceWarning: this.persistenceWarning } : {}) };
    } finally {
      if (this.activeController === controller) {
        this.activeController = null;
        this.activeTaskId = null;
      }
    }
  }

  async listResumableTasks() {
    if (!this.taskStore) return [];
    const resumable = new Set(["failed", "partially_completed", "investigating", "testing", "recovering", "executing", "cancelled", "planning", "ready"]);
    const ids = await this.taskStore.list();
    const tasks = [];
    for (const id of ids) {
      try {
        const snapshot = await this.taskStore.load(id);
        if (snapshot.workspaceRoot !== path.resolve(this.root) || !resumable.has(snapshot.status) ||
            !Array.isArray(snapshot.conversation) || !snapshot.conversation.length) continue;
        tasks.push({ id, status: snapshot.status, originalRequest: snapshot.objective?.originalRequest || "Saved task",
          updatedAt: snapshot.updatedAt || snapshot.createdAt || "" });
      } catch {}
    }
    return tasks.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  async stageProposal(proposal, plan) {
    const root = await fs.realpath(this.root);
    if (this.autonomous && proposal.changes.some(change => String(change.path).startsWith("@external/"))) {
      throw new Error("Autonomous mode can only apply changes inside the selected workspace. External folder changes require review.");
    }
    const snapshots = [];
    for (const change of proposal.changes) {
      const currentRoots = this.authorizedRootsProvider ? await this.authorizedRootsProvider() : this.authorizedRoots;
      const target = await resolveAccessiblePath(root, change.path, currentRoots, true);
      const absolute = target.absolute;
      await assertParentInside(target.root, absolute);
      let originalHash = null;
      let originalContent = null;
      try {
        const leaf = await fs.lstat(absolute);
        if (leaf.isSymbolicLink()) throw new Error("Proposed destination cannot be a symbolic link.");
        const real = await fs.realpath(absolute);
        const existingRelative = path.relative(target.root, real);
        if (existingRelative.startsWith("..") || path.isAbsolute(existingRelative)) throw new Error("Proposed file escapes its authorized folder.");
        const stat = await fs.stat(real);
        if (!stat.isFile() || stat.size > 120000) throw new Error("Existing file is too large to replace.");
        const bytes = await fs.readFile(real);
        originalHash = crypto.createHash("sha256").update(bytes).digest("hex");
        originalContent = bytes.toString("utf8");
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      snapshots.push({ path: target.relativePath, displayPath: target.displayPath, grantId: target.grantId,
        content: change.content, originalHash, originalContent });
    }
    const token = crypto.randomUUID();
    this.proposalEngine.pending.set(token, { root, snapshots, expiresAt: Date.now() + 15 * 60 * 1000 });
    return { token, summary: proposal.summary, plan: plan.map(step => step.title), fileCount: snapshots.length,
      changes: snapshots.map(item => ({ path: item.displayPath, content: item.content, before: item.originalContent })) };
  }
}

module.exports = { AgentRuntime, extractRequestedFilePaths, extractExpectedText, proposeExplicitTestExpectationCorrection, normalizeExplicitExactContent, buildAutonomousAcceptanceEvidence, isTestPath, requestExplicitlyAllowsTestEdits, requestExplicitlyRequestsTestCoverage, requestExplicitlyForbidsAllTestEdits, proposalHasTestChanges, mergeSupplementalTestChanges, recordTaskObservation, findCommonJsProposalBindingErrors, findUnauthorizedExistingTestEdits, filterChangesByPath, filterUnchangedChanges };
