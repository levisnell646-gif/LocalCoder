'use strict';

// Independent verification module.
// Distinct from the agent's self-assessment (buildAutonomousAcceptanceEvidence /
// verifyAcceptanceEvidence). This module never trusts agent-provided observations,
// summaries, or evidence strings. It re-reads files from disk, re-executes
// behavior assertions against the live workspace using only structured, validated
// function calls (never arbitrary model-generated expressions), and reports whether
// the task is genuinely complete.

const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { selectDiagnosticOutput } = require("./test-diagnostics");

const MAX_READ_BYTES = 200_000;
const WORKER_TIMEOUT_MS = 10000;

function normalizePath(value) {
  return String(value || "").replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function isTestPath(value) {
  const normalized = normalizePath(value);
  return /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)/i.test(normalized) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(normalized);
}

// Validate that a value is a safe literal (string, number, boolean, null).
// No functions, objects with methods, arrays containing non-literals, etc.
function validateLiteral(value, depth = 0) {
  if (depth > 4) throw new Error("Literal nesting exceeds maximum depth.");
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite number not allowed.");
    return value;
  }
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.map(item => validateLiteral(item, depth + 1));
  }
  if (typeof value === "object") {
    const result = {};
    for (const [key, val] of Object.entries(value)) {
      if (typeof key !== "string") throw new Error("Object keys must be strings.");
      result[key] = validateLiteral(val, depth + 1);
    }
    return result;
  }
  throw new Error("Unsupported literal type: " + typeof value);
}

// Validate a function name: must be a simple identifier, no property access.
function validateFunctionName(name) {
  if (typeof name !== "string" || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
    throw new Error("Invalid function name: must be a simple identifier.");
  }
  const reserved = new Set(["require", "eval", "Function", "constructor", "prototype", "__proto__"]);
  if (reserved.has(name)) throw new Error("Reserved function name not allowed: " + name);
  return name;
}

function runNodeTest(directory) { return require('./restricted-suite').suite(directory,60000); }

function freshRequire(filePath) {
  const key = require.resolve(filePath);
  if (require.cache[key]) delete require.cache[key];
  for (const k of Object.keys(require.cache)) {
    if (k.toLowerCase().startsWith(path.dirname(filePath).toLowerCase() + path.sep)) {
      delete require.cache[k];
    }
  }
  return require(filePath);
}

function approx(actual, expected, tolerance = 0.0001) {
  return typeof actual === "number" && Math.abs(actual - expected) <= tolerance;
}

// Worker script for the isolated child process.
// It loads a module by path, looks up an exported function by name, and calls it
// with validated literal arguments. No arbitrary expression evaluation.
const WORKER_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const payload = JSON.parse(process.env.LOCALCODER_IV_PAYLOAD || "{}");
const outWrite = process.stdout.write.bind(process.stdout);
let wrote=false; process.stdout.write = () => {wrote=true;return true};
process.stderr.write = () => {wrote=true;return true};
const emit = value => {
  try { outWrite("\\nLCIV1:" + JSON.stringify(value) + "\\n"); } catch {}
  process.exit(0);
};
(async () => {
  try {
    const root = path.resolve(String(payload.root || ""));
    const filePath = path.resolve(root, String(payload.file || ""));
    const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
    const inside = process.platform === "win32"
      ? filePath.toLowerCase().startsWith(rootPrefix.toLowerCase())
      : filePath.startsWith(rootPrefix);
    if (!inside) return emit({ ok: false, error: "outside_workspace" });
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return emit({ ok: false, error: "not_a_file" });
    const real = fs.realpathSync(filePath);
    const targetRelative = path.relative(root, real);
    if (targetRelative.startsWith("..") || path.isAbsolute(targetRelative)) {
      return emit({ ok: false, error: "symlink_outside_workspace" });
    }
    const loaded = require(real);
    const fnName = String(payload.functionName || "");
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(fnName)) {
      return emit({ ok: false, error: "invalid_function_name" });
    }
    const fn = loaded[fnName];
    if (typeof fn !== "function") {
      return emit({ ok: false, error: "not_a_function", available: Object.keys(loaded || {}).join(",") });
    }
    const args = Array.isArray(payload.args) ? payload.args : [];
    const before = (payload.newArray||payload.preserveInput) && structuredClone(args[0]);
    let modified=false;
    if(payload.preserveInput&&Array.isArray(args[0])){
      const handler={};
      for(const key of ['set','deleteProperty','defineProperty','setPrototypeOf','preventExtensions']){
        handler[key]=(...a)=>{modified=true;return Reflect[key](...a)};
      }
      args[0]=new Proxy(args[0],handler);
    }
    const pending=fn(...args);
    if(modified)return emit({ok:false,error:'Input write detected'});
    if(payload.syncOnly && pending && typeof pending.then==='function')return emit({ok:false,error:'Expected synchronous result'});
    const value=await pending;
    if(payload.noOutput&&wrote)return emit({ok:false,error:'Unexpected output'});
    if(payload.preserveInput&&!require('node:util').isDeepStrictEqual(args[0],before))return emit({ok:false,error:'Input mutated'});
    if (payload.sameArray && value!==args[0]) return emit({ok:false,error:"Expected the original array to be returned in place"});
    if (payload.newArray && (!Array.isArray(value) || value === args[0] ||
        !require("node:util").isDeepStrictEqual(args[0], before))) {
      return emit({ok:false,error:"Expected a new array and unchanged input"});
    }
    if (payload.validationShape) {
      if (!value || typeof value.valid !== "boolean" || !Array.isArray(value.errors) ||
          value.valid !== (value.errors.length === 0)) return emit({ok:false,error:"Expected boolean valid and consistent errors array"});
      return emit({ok:true,kind:"boolean",json:JSON.stringify(value.valid),text:String(value.valid)});
    }
    if (typeof value === "function" || typeof value === "symbol") return emit({ ok: false, error: "unsupported_result" });
    if (typeof value === "bigint") return emit({ ok: true, kind: "bigint", text: value.toString() });
    let json;
    try { json = JSON.stringify(value); } catch { return emit({ ok: false, error: "unserializable_result" }); }
    if (json === undefined) return emit({ ok: false, error: "undefined_result" });
    const text = typeof value === "string" ? value : (typeof value === "object" ? json : String(value));
    return emit({ ok: true, kind: typeof value, json, text });
  } catch (error) {
    return emit({ ok: false, error: "evaluation_error", message: String(error && error.message || error).slice(0, 300) });
  }
})();
`;

async function safeReadFile(root, relativePath) {
  const realRoot = await fs.realpath(root);
  const safe = relativePath === "." ? "." : relativePath.replace(/\\/g, "/");
  const segments = safe.split("/");
  if (segments.some(seg => seg === ".." || seg === "" || seg === ".")) {
    throw new Error("Path contains invalid segments: " + relativePath);
  }
  const absolute = path.resolve(realRoot, safe);
  const relative = path.relative(realRoot, absolute);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Path escapes workspace: " + relativePath);
  }
  // Reject symlinks that point outside the workspace.
  let realTarget;
  try { realTarget = await fs.realpath(absolute); } catch { realTarget = absolute; }
  const targetRelative = path.relative(realRoot, realTarget);
  if (targetRelative.startsWith("..") || path.isAbsolute(targetRelative)) {
    throw new Error("Symlink target escapes workspace: " + relativePath);
  }
  const stat = await fs.stat(realTarget);
  if (!stat.isFile() || stat.size > MAX_READ_BYTES) {
    throw new Error("Not a readable regular file under size limit: " + relativePath);
  }
  return { path: normalizePath(relativePath), content: await fs.readFile(realTarget, "utf8"), size: stat.size, realPath: realTarget };
}

// Verify that a set of files exists and optionally contains expected content.
async function verifyFileExistence(root, fileSpecs) {
  const results = [];
  for (const spec of fileSpecs) {
    let exists = false;
    let content = null;
    let error = null;
    try {
      const file = await safeReadFile(root, spec.path);
      exists = true;
      content = file.content;
    } catch (error_) {
      error = String(error_.message || error_);
    }
    const contentMatches = spec.expectedContent !== undefined
      ? content !== null && content.includes(spec.expectedContent)
      : null;
    results.push({ path: spec.path, exists, content, error, contentMatches });
  }
  return results;
}

// Independently execute behavior assertions against a loaded module.
// assertions: array of { name, functionName, args, expected }
//   - functionName: validated simple identifier
//   - args: array of validated literals (numbers, strings, booleans, null)
//   - expected: expected return value (literal)
// Uses an isolated child process; never evaluates arbitrary model-generated code.
async function verifyBehaviorAssertions(root, moduleRelativePath, assertions) {
  const results = [];
  const absolute = path.resolve(await fs.realpath(root), moduleRelativePath);
  const relative = path.relative(await fs.realpath(root), absolute);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Module path escapes workspace: " + moduleRelativePath);
  }
  // Reject symlink targets outside workspace.
  let realAbsolute;
  try { realAbsolute = await fs.realpath(absolute); } catch { realAbsolute = absolute; }
  const targetRelative = path.relative(await fs.realpath(root), realAbsolute);
  if (targetRelative.startsWith("..") || path.isAbsolute(targetRelative)) {
    throw new Error("Module symlink escapes workspace: " + moduleRelativePath);
  }

  for (const item of assertions) {
    let passed = false;
    let error = null;
    let actual = null;
    try {
      const fnName = validateFunctionName(item.functionName);
      const args = item.args ? item.args.map(arg => validateLiteral(arg)) : [];
      const payload = JSON.stringify({ root: await fs.realpath(root), file: moduleRelativePath, functionName: fnName, args, noOutput:item.noOutput===true,syncOnly:item.syncOnly===true,preserveInput:item.preserveInput===true,sameArray:item.sameArray === true, newArray:item.newArray === true, validationShape:item.validationShape === true });
      const child = spawnSync(process.execPath, [...require('./restricted-suite').restrictions(path.dirname(realAbsolute)), '-e', WORKER_SCRIPT], {
        cwd: path.dirname(realAbsolute), encoding: "utf8", timeout: WORKER_TIMEOUT_MS,
        windowsHide: true, maxBuffer: 64 * 1024,
        env: { LOCALCODER_IV_PAYLOAD: payload, SystemRoot: process.env.SystemRoot || "", WINDIR: process.env.WINDIR || "" }
      });
      if (child.error) throw new Error("spawn error: " + child.error.message);
      const stdout = String(child.stdout || "");
      const marker = "LCIV1:";
      const idx = stdout.lastIndexOf(marker);
      if (idx < 0) throw new Error("no result marker: " + stdout.slice(-200));
      const line = stdout.slice(idx + marker.length).split(/\r?\n/)[0];
      const parsed = JSON.parse(line);
      if (parsed.ok !== true) throw new Error(parsed.error || "evaluation failed");
      actual = parsed.text;
      if (child.status !== 0 || child.signal) throw new Error("Behavior probe did not exit cleanly");
      // Preserve JSON types. In particular, a string containing JSON is not an array.
      passed = parsed.kind === typeof item.expected &&
        typeof parsed.json === "string" &&
        require("node:util").isDeepStrictEqual(JSON.parse(parsed.json), item.expected);
    } catch (error_) {
      error = String(error_.message || error_).slice(0, 300);
    }
    results.push({ name: item.name, functionName: item.functionName, args: item.args, expected: item.expected, actual, passed, error });
  }
  return results;
}

// Read the full test-suite output and parse pass/fail counts independently.
// Node's --test default reporter emits "ℹ pass N / ℹ fail N" summary lines;
// the tap reporter emits "# pass N / # fail N". Handle both.
function parseTestSummary(output) {
  const text = String(output || "");
  const lines = text.split(/\r?\n/);
  let passing = 0, failing = 0;
  for (const line of lines) {
    const m = /(?:#|ℹ)\s*pass\s+(\d+)/i.exec(line);
    if (m) passing = Number(m[1]);
    const m2 = /(?:#|ℹ)\s*fail\s+(\d+)/i.exec(line);
    if (m2) failing = Number(m2[1]);
  }
  return { passing, failing, total: passing + failing };
}

// Independently verify a task against its verifier function and behavior assertions.
// verifier: optional async function(dir) => {passed, details[]} (same shape as benchmark-suite verify)
// behaviorAssertions: array of { module, name, functionName, args, expected } to run independently
async function independentlyVerifyTask(root, { verifier, behaviorAssertions, fileExistence, runTests = true } = {}) {
  const result = { verified: false, checks: [], summary: "" };

  const checks = [];

  // 1. File existence / content checks.
  if (Array.isArray(fileExistence)) {
    const fileResults = await verifyFileExistence(root, fileExistence);
    for (const fr of fileResults) {
      checks.push({
        kind: "file_existence",
        path: fr.path,
        passed: fr.exists && (fr.contentMatches === null || fr.contentMatches === true),
        detail: fr.error || (fr.exists ? "file exists" : "file missing") +
          (fr.contentMatches !== null && fr.contentMatches === false ? "; expected content not found" : "")
      });
    }
  }

  // 2. Behavior assertions against live modules.
  if (Array.isArray(behaviorAssertions)) {
    for (const ba of behaviorAssertions) {
      const assertionResults = await verifyBehaviorAssertions(root, ba.module, ba.assertions);
      for (const ar of assertionResults) {
        checks.push({
          kind: "behavior_assertion",
          module: ba.module,
          name: ar.name,
          functionName: ar.functionName,
          args: ar.args,
          expected: ar.expected,
          actual: ar.actual,
          passed: ar.passed,
          detail: ar.error || (ar.passed ? "behavior matches" : "behavior mismatch: expected " + JSON.stringify(ar.expected) + ", got " + JSON.stringify(ar.actual))
        });
      }
    }
  }

  // 3. Run the project test suite independently.
  if (runTests) {
    const testRun = runNodeTest(root);
    const summary = parseTestSummary(testRun.output);
    checks.push({
      kind: "test_suite",
      passed: testRun.passed,
      detail: testRun.passed ? "all tests pass" : "test suite failed",
      passing: summary.passing, failing: summary.failing, output: testRun.output
    });
  }

  // 4. Optional custom verifier (independent, not agent-supplied).
  let customResult = null;
  if (typeof verifier === "function") {
    try { customResult = await verifier(root); } catch (error) {
      customResult = { passed: false, details: ["verifier error: " + String(error.message || error).slice(0, 200)] };
    }
    if (!customResult || typeof customResult.passed !== "boolean") customResult = {passed:false,details:["Missing verifier verdict"]};
    if (customResult) {
      checks.push({
        kind: "custom_verifier",
        passed: Boolean(customResult.passed),
        detail: (customResult.details || []).join("; ") || (customResult.passed ? "custom verifier passed" : "custom verifier failed")
      });
    }
  }

  const allChecksPassed = checks.length > 0 && checks.every(c => c.passed === true);
  result.checks = checks;
  result.verified = allChecksPassed;
  result.summary = checks.map(c => c.kind + ": " + (c.passed ? "pass" : "fail") + " (" + c.detail + ")").join("; ");
  return result;
}

module.exports = {
  independentlyVerifyTask,
  verifyBehaviorAssertions,
  verifyFileExistence,
  runNodeTest,
  freshRequire,
  parseTestSummary,
  approx,
  safeReadFile,
  isTestPath,
  validateLiteral,
  validateFunctionName
};
