'use strict';

// Bounded evaluation of literal-argument workspace calls for acceptance
// criteria such as "answer.txt contains the value returned by calculateTotal(0, 25)".
// The expression is parsed without eval, the referenced module runs in a child
// Node process with the permission model enabled (read-only workspace access,
// no child processes, no workers, no network), and every call has a hard timeout.
// This is a bounded helper process, not a full OS sandbox.

const fs = require('node:fs/promises');
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const WORKER_TIMEOUT_MS = 2000;
const LITERAL_ARGUMENT_LIMIT = 240;
const MAX_EXPRESSIONS = 4;
const MAX_ARGUMENTS = 8;
const MAX_CANDIDATES = 4;
const RESERVED_CALL_NAMES = new Set([
  "if", "for", "while", "switch", "catch", "function", "return", "require", "import",
  "assert", "expect", "test", "it", "describe", "console", "JSON", "Math", "Number",
  "String", "Boolean", "Array", "Object", "Promise", "Date", "RegExp", "Error",
  "parseInt", "parseFloat", "isNaN", "setTimeout", "setInterval", "eval", "Function"
]);

const WORKER_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const outWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = () => true;
process.stderr.write = () => true;
const payload = JSON.parse(process.env.LOCALCODER_COMPUTED_VALUE_PAYLOAD || "{}");
const emit = value => {
  try { outWrite("\\nLCV1:" + JSON.stringify(value) + "\\n"); } catch {}
  process.exit(0);
};
(async () => {
  try {
    const root = path.resolve(String(payload.root || ""));
    const target = path.resolve(root, String(payload.file || ""));
    const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
    const inside = process.platform === "win32"
      ? target.toLowerCase().startsWith(rootPrefix.toLowerCase())
      : target.startsWith(rootPrefix);
    if (!inside) return emit({ ok: false, error: "outside_workspace" });
    const loaded = require(target);
    let candidate = loaded;
    for (const key of Array.isArray(payload.memberPath) ? payload.memberPath : []) {
      candidate = candidate == null ? undefined : candidate[key];
    }
    if (typeof candidate !== "function") return emit({ ok: false, error: "not_exported" });
    const value = await candidate(...(Array.isArray(payload.args) ? payload.args : []));
    if (value === undefined) return emit({ ok: false, error: "undefined_result" });
    if (typeof value === "number" && !Number.isFinite(value)) return emit({ ok: false, error: "non_finite_result" });
    if (typeof value === "function" || typeof value === "symbol") return emit({ ok: false, error: "unsupported_result" });
    if (typeof value === "bigint") return emit({ ok: true, kind: "bigint", text: value.toString() });
    let json;
    try { json = JSON.stringify(value); } catch { return emit({ ok: false, error: "unserializable_result" }); }
    if (json === undefined) return emit({ ok: false, error: "undefined_result" });
    const text = typeof value === "string" ? value : (typeof value === "object" ? json : String(value));
    return emit({ ok: true, kind: "json", json, text });
  } catch (error) {
    return emit({ ok: false, error: "evaluation_error", message: String(error && error.message || error).slice(0, 200) });
  }
})();
`;

function normalizePath(value) {
  return String(value || "").replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function isTestLikePath(value) {
  const normalized = String(value || "").replace(/\\/g, "/");
  return /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)/i.test(normalized) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(normalized) ||
    /(?:^|\/)test_[^/]+\.py$/i.test(normalized);
}

function parseLiteralArguments(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return [];
  if (text.length > LITERAL_ARGUMENT_LIMIT) return null;
  let parsed;
  try { parsed = JSON.parse("[" + text + "]"); }
  catch { return null; }
  if (!Array.isArray(parsed) || parsed.length > MAX_ARGUMENTS) return null;
  const valid = parsed.every(item => item === null || ["string", "number", "boolean", "object"].includes(typeof item));
  return valid ? parsed : null;
}

function extractComputedExpressions(text) {
  const source = String(text || "");
  if (!source) return [];
  const results = [];
  const seen = new Set();
  for (const match of source.matchAll(/(^|[^A-Za-z0-9_$.])([A-Za-z_$][\w$]*)\(([^()]*)\)/g)) {
    const name = match[2];
    if (!name || name.length > 60 || RESERVED_CALL_NAMES.has(name)) continue;
    const args = parseLiteralArguments(match[3]);
    if (!args) continue;
    const expression = name + "(" + args.map(value => JSON.stringify(value)).join(", ") + ")";
    if (seen.has(expression)) continue;
    seen.add(expression);
    results.push({ name, args, expression });
    if (results.length >= MAX_EXPRESSIONS) break;
  }
  return results;
}

function evaluateWorkspaceCall({ root, file, memberPath, args, timeoutMs = WORKER_TIMEOUT_MS }) {
  const payload = JSON.stringify({ root, file, memberPath, args });
  const child = spawnSync(process.execPath, [
    "--permission",
    "--allow-fs-read=" + root,
    "-e",
    WORKER_SCRIPT
  ], {
    cwd: root,
    env: {
      LOCALCODER_COMPUTED_VALUE_PAYLOAD: payload,
      SystemRoot: process.env.SystemRoot || "",
      PATH: process.env.PATH || ""
    },
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  if (child.error) {
    const code = child.error.code === "ETIMEDOUT" ? "timeout" : "spawn_error";
    return { ok: false, error: code, message: String(child.error.message || "").slice(0, 160) };
  }
  const stdout = String(child.stdout || "");
  const marker = "\nLCV1:";
  const index = stdout.lastIndexOf(marker);
  if (index < 0) {
    return { ok: false, error: child.status === 0 ? "no_result_marker" : "worker_exit", exitCode: child.status };
  }
  const line = stdout.slice(index + marker.length).split(/\r?\n/)[0];
  try { return JSON.parse(line); }
  catch { return { ok: false, error: "invalid_result_payload" }; }
}

function escapedEvidenceValue(text) {
  const serialized = JSON.stringify(String(text ?? ""));
  return serialized === undefined ? "" : serialized.slice(1, -1);
}

async function collectComputedValueEvaluations(root, objective, observations, { timeoutMs = WORKER_TIMEOUT_MS, signal } = {}) {
  const results = [];
  const criteria = Array.isArray(objective?.acceptanceCriteria) ? objective.acceptanceCriteria : [];
  const requested = [];
  for (const criterion of criteria) {
    const criterionText = String(criterion?.description || "") + " " + String(criterion?.verification || "");
    for (const item of extractComputedExpressions(criterionText)) {
      if (!requested.some(existing => existing.expression === item.expression)) {
        requested.push({ ...item, criterionId: criterion.id, criterionText });
      }
      if (requested.length >= MAX_EXPRESSIONS) break;
    }
  }
  if (!requested.length) return results;

  const realRoot = await fs.realpath(root);
  const latestByPath = new Map();
  const readbacks = new Map();
  for (const observation of observations || []) {
    if (observation?.type !== "tool_result" || !observation.result || typeof observation.result.path !== "string") continue;
    const key = normalizePath(observation.result.path);
    if (!key) continue;
    if (observation.tool === "read_back_after_apply" && observation.result.verified === true && typeof observation.result.content === "string") {
      latestByPath.set(key, { path: observation.result.path, content: observation.result.content, tool: "read_back_after_apply" });
      readbacks.set(key, { path: observation.result.path, content: observation.result.content });
    } else if (observation.tool === "read_file" && typeof observation.result.content === "string" && !observation.result.error) {
      if (!latestByPath.has(key)) latestByPath.set(key, { path: observation.result.path, content: observation.result.content, tool: "read_file" });
    }
  }
  const usableReadbacks = [...readbacks.entries()];
  if (!usableReadbacks.length) return results;

  const candidates = [];
  for (const [key, entry] of latestByPath) {
    if (!/\.[cm]?js$/i.test(key) || isTestLikePath(key) || key.startsWith("@external/")) continue;
    if (entry.content.length > 200000) continue;
    let diskContent;
    try { diskContent = await fs.readFile(path.resolve(realRoot, entry.path), "utf8"); }
    catch { continue; }
    // The evaluated module must match the content that was actually observed.
    if (diskContent !== entry.content) continue;
    candidates.push({ key, ...entry });
  }

  for (const item of requested) {
    if (signal?.aborted) break;
    const expressionPattern = new RegExp("\\b" + item.name.replace(/[$]/g, "\\$&") + "\\b");
    const ordered = candidates
      .filter(candidate => expressionPattern.test(candidate.content))
      .sort((a, b) => Number(b.tool === "read_back_after_apply") - Number(a.tool === "read_back_after_apply"))
      .slice(0, MAX_CANDIDATES);
    if (!ordered.length) continue;

    const mentions = usableReadbacks.filter(([key, entry]) => {
      const text = item.criterionText.toLowerCase();
      const base = key.split("/").pop();
      return text.includes(key) || text.includes(base) || text.includes(entry.path.toLowerCase());
    });
    let targetOptions = mentions;
    if (!targetOptions.length && usableReadbacks.length === 1) targetOptions = usableReadbacks;
    if (targetOptions.length > 1) {
      const nonModule = targetOptions.filter(([key]) => !/\.[cm]?js$/i.test(key));
      if (nonModule.length === 1) targetOptions = nonModule;
    }
    if (targetOptions.length !== 1) continue;
    const [targetKey, target] = targetOptions[0];

    const successful = [];
    let firstFailure = null;
    for (const candidate of ordered) {
      if (signal?.aborted) break;
      const evaluated = evaluateWorkspaceCall({
        root: realRoot,
        file: candidate.path,
        memberPath: [item.name],
        args: item.args,
        timeoutMs
      });
      if (evaluated?.ok === true && typeof evaluated.text === "string") {
        successful.push({ candidate, evaluated });
      } else if (!firstFailure) {
        firstFailure = { file: candidate.path, error: evaluated?.error || "evaluation_failed", message: evaluated?.message || "" };
      }
    }
    if (!successful.length) {
      if (firstFailure) {
        results.push({
          type: "tool_result",
          tool: "computed_value_evaluation",
          result: {
            expression: item.expression,
            verified: false,
            matched: false,
            error: firstFailure.error,
            file: firstFailure.file,
            summary: item.expression + " could not be evaluated safely (" + firstFailure.error + ")."
          }
        });
      }
      continue;
    }
    const distinct = new Map();
    for (const entry of successful) distinct.set(entry.evaluated.kind + ":" + entry.evaluated.text, entry);
    if (distinct.size !== 1) {
      results.push({
        type: "tool_result",
        tool: "computed_value_evaluation",
        result: {
          expression: item.expression,
          verified: true,
          matched: false,
          error: "ambiguous_candidates",
          summary: item.expression + " returned different values from multiple workspace modules; result is ambiguous."
        }
      });
      continue;
    }
    const winner = [...distinct.values()][0];
    const expectedText = winner.evaluated.text;
    const originalRequest = String(objective?.originalRequest || "");
    const onlyValue = /\bonly\b/i.test(item.criterionText) || /\bonly\b/i.test(originalRequest);
    const trimmedContent = String(target.content || "").trim();
    const firstLine = String(target.content || "").split(/\r?\n/)[0].trim();
    const matched = onlyValue ? trimmedContent === expectedText : trimmedContent.includes(expectedText);
    const safeExpected = escapedEvidenceValue(expectedText);
    const safePath = normalizePath(target.path);
    const safeFile = normalizePath(winner.candidate.path);
    const evidenceSummary = item.expression + " in " + safeFile + " returned " + safeExpected + "; " +
      safePath + (matched ? " content matches the returned value." : " content does not match the returned value.");
    const firstLineSummary = "First line of " + safePath + " is " + escapedEvidenceValue(firstLine) + ".";
    const duplicate = results.some(entry => entry.tool === "computed_value_evaluation" &&
      entry.result?.verified === true && entry.result?.expression === item.expression &&
      normalizePath(entry.result?.targetPath) === targetKey &&
      entry.result?.observedContent === String(target.content || "").slice(0, 500));
    if (duplicate) continue;
    results.push({
      type: "tool_result",
      tool: "computed_value_evaluation",
      result: {
        expression: item.expression,
        file: safeFile,
        targetPath: targetKey,
        expectedText,
        observedContent: String(target.content || "").slice(0, 500),
        matched,
        verified: true,
        mode: onlyValue ? "only" : "contains",
        firstLineSummary,
        summary: evidenceSummary
      }
    });
  }
  return results;
}

module.exports = {
  extractComputedExpressions,
  parseLiteralArguments,
  evaluateWorkspaceCall,
  collectComputedValueEvaluations,
  escapedEvidenceValue,
  WORKER_TIMEOUT_MS
};
