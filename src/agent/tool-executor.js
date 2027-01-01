const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const vm = require("node:vm");
const { validateRelativePath, assertParentInside } = require("./agent-engine");
const { getTool } = require("./tool-registry");
const { searchWeb } = require("./research-tools");
const { buildFileIndexIncremental, buildDependencyGraph, selectRelevantTests } = require("./project-index");
const { normalizeToolArguments } = require("./tool-arguments");
const { resolveAccessiblePath, listAccessibleRoots } = require("../permissions/folder-permissions");
const { isMissingScript } = require("../permissions/check-runner");
const { buildNodeSandboxExecution } = require("./sandboxed-test-runner");

const MAX_READ_BYTES = 80_000;
const MAX_RANGE_READ_BYTES = 2_000_000;
const MAX_RANGE_LINES = 400;
const MAX_RANGE_RESULT_BYTES = 40_000;
const MAX_SEARCH_FILES = 1200;
const MAX_SEARCH_BYTES = 2_000_000;
const SOURCE_PATTERN = /\.(js|cjs|mjs|ts|tsx|jsx|json|md|html|css|py|rs|go|java|cs|txt|yml|yaml|toml|sh|ps1)$/i;
const IGNORED = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", "vendor", "target", "venv", ".venv"]);

function missingFileError(requestedPath, originalError) {
  const error = new Error("File " + JSON.stringify(String(requestedPath)) + " does not exist in the workspace. If the request asks to create it, use propose_changes with the complete file content instead of reading it again.");
  error.code = "ENOENT";
  error.cause = originalError;
  return error;
}

async function safeRoot(root) { return fs.realpath(root); }

async function resolveInside(root, relativePath, allowMissing = false) {
  const normalizedRoot = await safeRoot(root);
  const safe = relativePath === "." ? "." : validateRelativePath(relativePath);
  const absolute = path.resolve(normalizedRoot, safe);
  const relative = path.relative(normalizedRoot, absolute);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Path is outside the workspace.");
  if (allowMissing) {
    await assertParentInside(normalizedRoot, absolute);
    return absolute;
  }
  const realTarget = await fs.realpath(absolute);
  const targetRelative = path.relative(normalizedRoot, realTarget);
  if (targetRelative.startsWith("..") || path.isAbsolute(targetRelative)) throw new Error("Symlinks outside the workspace are not allowed.");
  return absolute;
}

async function walkFiles(root, start = ".", maxFiles = MAX_SEARCH_FILES) {
  const base = await resolveInside(root, start);
  const queue = [{ absolute: base, relative: start === "." ? "" : start.replace(/\\/g, "/") }];
  const files = [];
  let visited = 0;
  const fileLimit = Math.max(0, Math.min(MAX_SEARCH_FILES, Number.isInteger(maxFiles) ? maxFiles : MAX_SEARCH_FILES));
  while (queue.length && files.length < fileLimit && visited < 500) {
    const current = queue.shift();
    visited += 1;
    const entries = await fs.readdir(current.absolute, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || IGNORED.has(entry.name)) continue;
      const absolute = path.join(current.absolute, entry.name);
      const relative = current.relative ? current.relative + "/" + entry.name : entry.name;
      if (entry.isDirectory()) queue.push({ absolute, relative });
      else if (entry.isFile() && SOURCE_PATTERN.test(entry.name)) files.push({ absolute, path: relative });
      if (files.length >= fileLimit) break;
    }
  }
  return files;
}

function terminateProcessTree(child) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    killer.on("error", () => child.kill());
  } else {
    try { process.kill(-child.pid, "SIGKILL"); }
    catch { child.kill("SIGKILL"); }
  }
}

const NPM_SCRIPT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,63}$/;

const EXTENDED_WINDOWS_PATH_PREFIX = "\\\\?\\";

function normalizeSpawnCwd(root) {
  return process.platform === "win32" && typeof root === "string" && root.startsWith(EXTENDED_WINDOWS_PATH_PREFIX)
    ? root.slice(4) : root;
}

function resolveNodeExecutable(options = {}) {
  const platform = options.platform || process.platform;
  const execPath = options.execPath || process.execPath;
  const env = options.env || process.env;
  const existsSync = options.existsSync || fsSync.existsSync;
  if (platform !== "win32") return "node";
  if (path.win32.basename(execPath).toLowerCase() === "node.exe" && existsSync(execPath)) return execPath;
  const searchPath = env.PATH || env.Path || "";
  for (const directory of searchPath.split(path.win32.delimiter).filter(Boolean)) {
    const candidate = path.win32.join(directory, "node.exe");
    if (existsSync(candidate)) return candidate;
  }
  return "node.exe";
}

function resolveNpmCliPath(options = {}) {
  const env = options.env || process.env;
  const existsSync = options.existsSync || fsSync.existsSync;
  const candidates = [];
  if (typeof env.npm_execpath === "string" && env.npm_execpath.trim()) candidates.push(env.npm_execpath);
  const searchPath = env.PATH || env.Path || "";
  for (const directory of searchPath.split(path.win32.delimiter).filter(Boolean)) {
    candidates.push(path.win32.join(directory, "node_modules", "npm", "bin", "npm-cli.js"));
  }
  const match = candidates.find(candidate => existsSync(candidate));
  if (!match) throw new Error("Could not locate npm CLI. Add the Node installation folder containing npm to PATH.");
  return match;
}

function buildNpmSpawnSpec(args, options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== "win32") return { program: "npm", args: [...args], shell: false };
  return { program: resolveNodeExecutable(options), args: [resolveNpmCliPath(options), ...args], shell: false };
}
function runSpawnedCommand(root, command, program, args, windowsShell = false, timeoutMs = 120000, signal, environment = undefined) {
  if (signal?.aborted) return Promise.reject(new Error("Command cancelled."));
  return new Promise((resolve, reject) => {
    const npmCommand = process.platform === "win32" && program === "npm" ? buildNpmSpawnSpec(args) : null;
    const executable = npmCommand ? npmCommand.program
      : process.platform === "win32" && windowsShell ? program + ".cmd" : program;
    const spawnArgs = npmCommand ? npmCommand.args : args;
    const child = spawn(executable, spawnArgs, {
      cwd: normalizeSpawnCwd(root), windowsHide: true,
      shell: npmCommand ? false : process.platform === "win32" && windowsShell,
      detached: process.platform !== "win32",
      ...(environment ? { env: environment } : {})
    });
    let output = "";
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => { timedOut = true; terminateProcessTree(child); }, timeoutMs);
    const abort = () => terminateProcessTree(child);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const collect = chunk => {
      if (output.length < 160000) output += chunk.toString().slice(0, 160000 - output.length);
    };
    const finish = (error, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else {
        const cleanOutput = require("node:util").stripVTControlCharacters(output);
        const emptySuite = command === "npm test" && /^(?:ℹ|#)\s+tests\s+0\s*$/m.test(cleanOutput)
          && !/^(?:ℹ|#)\s+tests\s+[1-9]\d*\s*$/m.test(cleanOutput);
        const passed = !signal?.aborted && !timedOut && code === 0 && !emptySuite;
        resolve({ command, exitCode: code, passed, timedOut, cancelled: Boolean(signal?.aborted),
          output: cleanOutput + (emptySuite ? "\nNo tests were discovered. Check test file names and test declarations." : "") + (signal?.aborted ? "\nCommand cancelled." : timedOut ? "\nCommand timed out." : "") });
      }
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", error => finish(error));
    child.once("close", code => finish(null, code));
  });
}

function runFixedCommand(root, command, timeoutMs = 120000, signal) {
  const allowed = new Map([
    ["npm test", ["npm", ["test"], true]], ["npm run check", ["npm", ["run", "check"], true]],
    ["python -m pytest", ["python", ["-m", "pytest"]]], ["python3 -m pytest", ["python3", ["-m", "pytest"]]],
    ["pytest", ["pytest", []]], ["cargo test", ["cargo", ["test"]]], ["go test ./...", ["go", ["test", "./..."]]],
    ["mvn test", ["mvn", ["test"], true]], ["dotnet test", ["dotnet", ["test"]]],
    ["git status --short", ["git", ["status", "--short"]]], ["git diff --check", ["git", ["diff", "--check"]]], ["git diff --stat", ["git", ["diff", "--stat"]]]
  ]);
  if (!allowed.has(command)) throw new Error("Command is not on the fixed safe-command allowlist.");
  const [program, args, windowsShell = false] = allowed.get(command);
  return runSpawnedCommand(root, command, program, args, windowsShell, timeoutMs, signal);
}

async function getNpmScriptInfo(root, scriptName) {
  if (typeof scriptName !== "string" || !NPM_SCRIPT_NAME.test(scriptName)) {
    throw new Error("Project script names must use letters, numbers, colon, underscore or hyphen (maximum 64 characters).");
  }
  const realRoot = await fs.realpath(root);
  const packagePath = path.join(realRoot, "package.json");
  const realPackagePath = await fs.realpath(packagePath);
  const relative = path.relative(realRoot, realPackagePath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("The project package.json must remain inside the selected workspace.");
  }
  const stat = await fs.stat(realPackagePath);
  if (!stat.isFile() || stat.size > 1000000) throw new Error("The project package.json is not a safe readable file.");
  let packageData;
  try { packageData = JSON.parse(await fs.readFile(realPackagePath, "utf8")); }
  catch (error) { throw new Error("Could not read project scripts from package.json: " + error.message); }
  const scripts = packageData && packageData.scripts;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts) ||
      !Object.prototype.hasOwnProperty.call(scripts, scriptName) || typeof scripts[scriptName] !== "string") {
    throw new Error("The project does not define an npm script named " + scriptName + ".");
  }
  return {
    script: scriptName,
    command: "npm run " + scriptName,
    scriptBody: scripts[scriptName],
    preScriptBody: typeof scripts["pre" + scriptName] === "string" ? scripts["pre" + scriptName] : null,
    postScriptBody: typeof scripts["post" + scriptName] === "string" ? scripts["post" + scriptName] : null,
    hasPreHook: typeof scripts["pre" + scriptName] === "string",
    hasPostHook: typeof scripts["post" + scriptName] === "string"
  };
}

async function runNpmScript(root, scriptInfo, timeoutMs = 180000, signal) {
  const current = await getNpmScriptInfo(root, scriptInfo?.script);
  if (current.scriptBody !== scriptInfo.scriptBody ||
      current.preScriptBody !== scriptInfo.preScriptBody || current.postScriptBody !== scriptInfo.postScriptBody) {
    throw new Error("The project script changed after approval. Review and approve the updated command before running it.");
  }
  return runSpawnedCommand(root, current.command, "npm", ["run", current.script], true, timeoutMs, signal);
}

function isTestFilePath(value) {
  const normalized = String(value || "").replace(/\\/g, "/");
  return /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)/i.test(normalized) || /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(normalized);
}

async function projectUsesNodeTestRunner(root) {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
    return /\bnode\s+(?:--test|--experimental-test)/.test(String(pkg?.scripts?.test || ""));
  } catch { return false; }
}

function normalizeNodeTestImports(content) {
  const text = String(content || "");
  if (/require\s*\(\s*['"](?:jest|vitest|mocha|tap|ava)['"]\s*\)|from\s+['"](?:jest|vitest|mocha|tap|ava)['"]/.test(text)) return { content: text, changed: false };
  const hasTestCalls = source => /(^|[^.\w$])(?:test|it|describe|before|after|beforeEach|afterEach)\s*\(/m.test(source);
  let updated = text;
  let changed = false;
  if (!hasTestCalls(updated)) {
    // A plain script with named test functions is not discovered as separate
    // tests by node --test. Register each test function with the runner.
    const testFunctions = [...updated.matchAll(/^function\s+(test[A-Za-z0-9_$]*)\s*\(/gm)].map(match => match[1]);
    if (testFunctions.length < 2) return { content: text, changed: false };
    updated = updated.replace(/\nif\s*\(\s*require\.main\s*===\s*module\s*\)\s*\{[\s\S]*?\n\}[ \t]*(?:\r?\n)?$/, "\n");
    updated = updated.trimEnd() + "\n\n" + testFunctions.map(name => "test('" + name + "', " + name + ");").join("\n") + "\n";
    changed = true;
  }
  const insertAfterStrict = (source, prefix) => {
    const strictMatch = /^\s*(['"])use strict\1;?[^\n]*\n/.exec(source);
    return strictMatch ? source.slice(0, strictMatch[0].length) + prefix + source.slice(strictMatch[0].length) : prefix + source;
  };
  const usesAssert = /(^|[^.\w$])assert\s*\./.test(updated);
  const hasValidAssertImport = source => /require\s*\(\s*['"](?:node:)?assert(?:\/strict)?['"]\s*\)|from\s+['"](?:node:)?assert(?:\/strict)?['"]/.test(source);
  // Node's test runner does not export assert itself. Move a mistaken
  // assert binding from node:test to node:assert/strict.
  const destructuredTest = /(?:const|let|var)\s*\{\s*([^}]*)\s*\}\s*=\s*require\(\s*(['"])node:test\2\s*\)\s*;?/.exec(updated);
  if (destructuredTest) {
    const fields = destructuredTest[1].split(",").map(field => field.trim()).filter(Boolean);
    const invalidAssertFields = fields.filter(field => /^(?:assert|strict)(?:\s*:.*)?$/.test(field));
    if (invalidAssertFields.length) {
      const remaining = fields.filter(field => !invalidAssertFields.includes(field));
      const replacement = [];
      if (remaining.length) replacement.push("const { " + remaining.join(", ") + " } = require('node:test');");
      replacement.push("const assert = require('node:assert/strict');");
      updated = updated.replace(destructuredTest[0], replacement.join("\n"));
      changed = true;
    }
  }
  if (/\b(?:const|let|var)\s+assert\s*=\s*require\(\s*(['"])node:test\1\s*\)\s*;?/.test(updated)) {
    updated = updated.replace(/\b(?:const|let|var)\s+assert\s*=\s*require\(\s*(['"])node:test\1\s*\)\s*;?/, "const assert = require('node:assert/strict');");
    changed = true;
  }
  const needsAssert = usesAssert && !hasValidAssertImport(updated);
  const hasNodeTestImport = source => /require\s*\(\s*['"]node:test['"]\s*\)|from\s+['"]node:test['"]/.test(source);
  if (hasNodeTestImport(updated)) {
    if (needsAssert) {
      updated = insertAfterStrict(updated, "const assert = require('node:assert/strict');\n");
      changed = true;
    }
    return { content: updated, changed };
  }
  const needed = [];
  for (const [name, pattern] of [
    ["test", /(^|[^.\w$])test\s*\(/m],
    ["it", /(^|[^.\w$])it\s*\(/m],
    ["describe", /(^|[^.\w$])describe\s*\(/m],
    ["before", /(^|[^.\w$])before\s*\(/m],
    ["after", /(^|[^.\w$])after\s*\(/m],
    ["beforeEach", /(^|[^.\w$])beforeEach\s*\(/m],
    ["afterEach", /(^|[^.\w$])afterEach\s*\(/m]
  ]) if (pattern.test(updated)) needed.push(name);
  if (!needed.length) return { content: updated, changed };
  const lines = [];
  if (needsAssert) lines.push("const assert = require('node:assert/strict');");
  lines.push("const { " + needed.join(", ") + " } = require('node:test');");
  updated = insertAfterStrict(updated, lines.join("\n") + "\n");
  return { content: updated, changed: true };
}

function normalizeNewCommonJsExport(content) {
  const text = String(content || "");
  if (!text) return text;
  const declarations = new Set([...text.matchAll(/\b(?:class|function)\s+([A-Za-z_$][\w$]*)\b/g)].map(match => match[1]));
  const direct = /(?:^|\n)\s*module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?[ \t]*(?:\n|$)/.exec(text);
  if (!direct || !declarations.has(direct[1])) return text;
  const name = direct[1];
  const alreadyNamed = new RegExp("(?:module\\.exports\\s*=\\s*\\{[^}]*\\b" + name + "\\b|module\\.exports\\." + name + "\\s*=|exports\\." + name + "\\s*=)").test(text);
  if (alreadyNamed) return text;
  return text.replace(/(module\.exports\s*=\s*[A-Za-z_$][\w$]*\s*;?)/, "$1\nmodule.exports." + name + " = " + name + ";");
}

function normalizeConstReassignments(content) {
  const text = String(content || "");
  const names = new Set();
  for (const match of text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=(?![=>])/g)) {
    const name = match[1];
    const rest = text.slice(match.index + match[0].length);
    const reassign = new RegExp("(^|[^.\\w$])" + name.replace(/\$/g, "\\$") + "\\s*(?:[+\\-*/]?=)(?![=>])");
    if (reassign.test(rest)) names.add(name);
  }
  if (!names.size) return text;
  let updated = text;
  for (const name of names) {
    const escaped = name.replace(/\$/g, "\\$");
    updated = updated.replace(new RegExp("\\bconst\\s+(" + escaped + ")\\s*=", "g"), "let $1 =");
  }
  return updated;
}

function normalizeTestAssertions(content) {
  let changed = false;
  const updated = String(content || "").replace(/\bassert\.(strictEqual|equal)\(([^\n;]*?),\s*(\{[^\n;]*\}|\[[^\n;]*\])\s*\)/g, (match, mode, left, right) => {
    changed = true;
    return "assert." + (mode === "strictEqual" ? "deepStrictEqual" : "deepEqual") + "(" + left + ", " + right + ")";
  });
  return { content: updated, changed };
}

// Some model responses leave a closing JSON envelope after the last test.
// Only strip punctuation after a complete statement if the original fails parsing.
function cleanTestEnvelope(file, source) {
  if (!/\.(?:test|spec)\.(?:js|cjs)$/i.test(file)) return source;
  const tail = /(\}\);)['"]\}{1,3}\]\}{1,5}\{?\s*$/.exec(source);
  if (!tail) return source;
  try { new vm.Script(source); return source; } catch {}
  const candidate = source.slice(0, tail.index + tail[1].length) + "\n";
  try { new vm.Script(candidate); return candidate; } catch { return source; }
}

function validateJavaScriptProposal(filePath, content) {
  if (!/\.(?:js|cjs)$/i.test(filePath)) return;
  // Validate CommonJS-style JavaScript without executing proposed code.
  // ESM files are checked by the project's module-aware validation command.
  if (/^\s*(?:import\s|export\s)/m.test(content)) return;
  try { new vm.Script(content, { filename: filePath }); }
  catch (error) {
    const line = /:([0-9]+)\n/.exec(String(error.stack || ""))?.[1];
    const excerpt = line ? String(content).split(/\r?\n/)[Number(line) - 1]?.trim().slice(0, 140) : "";
    throw new Error("JavaScript syntax error in " + filePath + (line ? " at line " + line : "") + ": " + error.message + (excerpt ? " near " + JSON.stringify(excerpt) : "") + ". Fix the quoted string or escape sequence and resubmit valid JavaScript.");
  }
}

class ToolExecutor {
  constructor({ root, taskState, commandApproval = false, signal, authorizedRoots = [], authorizedRootsProvider = null, autonomous = false, memoryStore = null, sandboxTests = false } = {}) {
    if (!root) throw new Error("A workspace root is required.");
    this.root = root;
    this.taskState = taskState;
    this.commandApproval = commandApproval;
    this.autonomous = autonomous === true;
    this.sandboxTests = sandboxTests === true;
    this.memoryStore = memoryStore;
    this.signal = signal;
    this.authorizedRoots = Array.isArray(authorizedRoots) ? authorizedRoots : [];
    this.authorizedRootsProvider = typeof authorizedRootsProvider === "function" ? authorizedRootsProvider : null;
    this.proposal = null;
    // Per-executor incremental index state. File contents are re-read only when
    // the on-disk mtime or size changes, and unchanged files reuse their parsed
    // symbols/imports in the next incremental index.
    this.indexCache = { previousIndex: [], fileContents: new Map() };
  }

  async checkAutonomousDelta(changes) {
    // Give the model one correction turn before handing an empty diff to
    // the runtime. Its final unchanged-file filter remains authoritative.
    if (!this.autonomous || this.noChangeFeedbackSent || !changes.length) return;
    for (const { path, content } of changes) {
      const target = await this.resolvePath(path, true);
      try {
        const stat = await fs.stat(target.absolute);
        if (!stat.isFile() || stat.size > MAX_READ_BYTES ||
            await fs.readFile(target.absolute, "utf8") !== content) return;
      } catch (error) {
        if (error.code === "ENOENT") return;
        throw error;
      }
    }
    this.noChangeFeedbackSent = true;
    const error = new Error("No changes staged. Proposed contents match the current files: " +
      changes.map(change => change.path).join(", ") +
      ". Compare the implementation to the requested behavior. If a fix is needed, use propose_edits with an exact find and a different replacement. Do not make cosmetic changes or edit tests to force a difference. If already correct, verify and report that.");
    error.code = "UNCHANGED_PROPOSAL";
    throw error;
  }

  async loadIndexedFiles(files) {
    const indexedFiles = [];
    let totalBytes = 0;
    for (const file of files) {
      if (totalBytes >= MAX_SEARCH_BYTES) break;
      try {
        const stat = await fs.stat(file.absolute);
        if (stat.size > MAX_READ_BYTES || totalBytes + stat.size > MAX_SEARCH_BYTES) continue;
        const cached = this.indexCache.fileContents.get(file.absolute);
        let content;
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          content = cached.content;
        } else {
          content = await fs.readFile(file.absolute, "utf8");
          if (this.indexCache.fileContents.size >= 800) {
            const oldest = this.indexCache.fileContents.keys().next().value;
            this.indexCache.fileContents.delete(oldest);
          }
          this.indexCache.fileContents.set(file.absolute, { mtimeMs: stat.mtimeMs, size: stat.size, content });
        }
        totalBytes += stat.size;
        indexedFiles.push({ path: file.path, content });
      } catch {}
    }
    return { indexedFiles, totalBytes };
  }

  isToolAvailable(name) {
    if (name !== "run_tests" && name !== "run_project_script" && name !== "validate_proposal") return true;
    return this.autonomous || this.commandApproval === true || typeof this.commandApproval === "function";
  }

  async currentAuthorizedRoots() {
    return this.authorizedRootsProvider ? await this.authorizedRootsProvider() : this.authorizedRoots;
  }

  async resolvePath(requestedPath, allowMissing = false) {
    let normalized = String(requestedPath || ".").trim().replace(/\\/g, "/");
    if (normalized.length >= 2 && /^(['"`]).*\1$/.test(normalized)) normalized = normalized.slice(1, -1).trim();
    while (normalized.startsWith("./")) normalized = normalized.slice(2);
    if (!normalized) normalized = ".";
    const segments = normalized.split("/").filter(Boolean);
    const ignoredSegment = segments.find(segment => IGNORED.has(segment.toLowerCase()));
    if (ignoredSegment) {
      throw new Error("Access to ignored dependency/build directory " + ignoredSegment + " is disabled. Inspect project source files instead.");
    }
    const roots = await this.currentAuthorizedRoots();
    const attempts = [normalized];
    const addAttempt = value => {
      const cleaned = String(value || "").replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
      if (cleaned && !attempts.includes(cleaned)) attempts.push(cleaned);
    };
    let rootName = "";
    try { rootName = path.basename(await fs.realpath(this.root)); } catch {}
    // Small models sometimes copy the @external alias shape for a workspace
    // file. When the first segment is not an authorized grant ID, retry the
    // same relative path inside the workspace (never outside it).
    if (normalized.startsWith("@external/")) {
      const parts = normalized.split("/");
      if (!roots.some(item => item?.id === parts[1])) {
        const remainder = parts.slice(1).filter(part => part && part !== ".").join("/");
        if (remainder) {
          addAttempt(remainder);
          // The model can also combine the alias with the workspace folder
          // name: @external/<workspace-name>/<relative-path>.
          if (rootName && remainder.toLowerCase().startsWith(rootName.toLowerCase() + "/")) {
            addAttempt(remainder.slice(rootName.length + 1));
          }
        }
      }
    }
    // Models also sometimes prefix a relative path with the workspace folder
    // name. Retry without that prefix so the path still resolves inside the root.
    if (rootName && normalized.toLowerCase().startsWith(rootName.toLowerCase() + "/")) {
      addAttempt(normalized.slice(rootName.length + 1));
    }
    let firstError = null;
    for (const attempt of attempts) {
      try { return await resolveAccessiblePath(this.root, attempt, roots, allowMissing); }
      catch (error) { if (!firstError) firstError = error; }
    }
    throw firstError || new Error("A relative workspace path is required.");
  }

  async walkAccessibleFiles(requestedPath = ".") {
    const target = await this.resolvePath(requestedPath);
    const files = await walkFiles(target.root, target.relativePath || ".");
    return files.map(file => ({ ...file, path: target.grantId ? "@external/" + target.grantId + "/" + file.path : file.path }));
  }

  async walkAllAccessibleFiles(workspaceRoot) {
    const roots = await listAccessibleRoots(workspaceRoot, await this.currentAuthorizedRoots());
    const discovered = [];
    for (const item of roots) {
      const remaining = MAX_SEARCH_FILES - discovered.length;
      if (remaining <= 0) break;
      const files = await walkFiles(item.path, ".", remaining);
      discovered.push(...files.map(file => ({ ...file, path: item.prefix ? item.prefix + "/" + file.path : file.path })));
    }
    return discovered.slice(0, MAX_SEARCH_FILES);
  }

  async requestCommandApproval(command, purpose, details = {}) {
    if (this.autonomous) {
      const fixed = new Set(["npm test", "npm run check", "python -m pytest", "python3 -m pytest", "pytest", "cargo test", "go test ./...", "mvn test", "dotnet test"]);
      if (purpose === "test" && fixed.has(command)) return true;
      if (purpose === "project-script") {
        const safeScripts = new Set(["test", "check", "lint", "typecheck", "type-check", "test:unit", "test:integration"]);
        if (safeScripts.has(details.script) && !details.hasPreHook && !details.hasPostHook) return true;
        throw new Error("Autonomous mode only runs test/check/lint/typecheck scripts without pre/post lifecycle hooks.");
      }
      if (purpose === "proposal-validation" && fixed.has(command)) return true;
      throw new Error("Autonomous mode does not permit this command.");
    }
    if (!this.commandApproval) throw new Error("Command execution requires explicit approval in the agent controls.");
    if (typeof this.commandApproval === "function") {
      const approved = await this.commandApproval({ command, purpose, ...details });
      if (approved !== true) throw new Error("The user declined command execution: " + command);
    }
  }

  async execute(name, args = {}) {
    if (!getTool(name)) throw new Error("Unknown tool: " + name);
    // Recover from common local-model argument aliases and numeric strings
    // before the normal strict validation below.
    args = normalizeToolArguments(name, args);
    const root = await safeRoot(this.root);
    let nodeTestProject;
    const normalizeTestChange = async (safePath, content) => {
      if (!isTestFilePath(safePath)) return content;
      if (nodeTestProject === undefined) nodeTestProject = await projectUsesNodeTestRunner(root);
      if (!nodeTestProject) return content;
      const normalized = normalizeNodeTestImports(content);
      let result = normalized.changed ? normalized.content : content;
      const assertions = normalizeTestAssertions(result);
      if (assertions.changed) result = assertions.content;
      return result;
    };
    let result;
    if (name === "list_authorized_folders") {
      const folders = await this.currentAuthorizedRoots();
      result = folders.map(folder => ({ id: folder.id, name: folder.name, alias: "@external/" + folder.id, access: "read; proposed edits require approval" }));
    } else if (name === "list_files") {
      const directory = typeof args.path === "string" ? args.path : ".";
      const target = await this.resolvePath(directory);
      const entries = await fs.readdir(target.absolute, { withFileTypes: true });
      result = entries.filter(entry => !entry.name.startsWith(".") && !IGNORED.has(entry.name))
        .map(entry => ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" }))
        .sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1);
    } else if (name === "read_file") {
      if (typeof args.path !== "string") throw new Error("A relative file path is required.");
      let target;
      try { target = await this.resolvePath(args.path); }
      catch (error) {
        if (error?.code === "ENOENT") throw missingFileError(args.path, error);
        throw error;
      }
      const stat = await fs.stat(target.absolute);
      if (!stat.isFile() || stat.size > MAX_READ_BYTES) throw new Error("Only regular files under 80 KB can be read. Use read_file_range for larger text files.");
      result = { path: target.displayPath, content: await fs.readFile(target.absolute, "utf8"), bytes: stat.size };
    } else if (name === "read_file_range") {
      if (typeof args.path !== "string") throw new Error("A relative file path is required.");
      const startLine = args.startLine;
      const endLine = args.endLine;
      if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
        throw new Error("startLine and endLine must be valid 1-based line numbers.");
      }
      if (endLine - startLine + 1 > MAX_RANGE_LINES) {
        throw new Error("A line-range read is limited to " + MAX_RANGE_LINES + " lines. Request a smaller range.");
      }
      let target;
      try { target = await this.resolvePath(args.path); }
      catch (error) {
        if (error?.code === "ENOENT") throw missingFileError(args.path, error);
        throw error;
      }
      const stat = await fs.stat(target.absolute);
      if (!stat.isFile() || stat.size > MAX_RANGE_READ_BYTES) {
        throw new Error("Line-range reading supports regular text files up to 2 MB.");
      }
      const fullContent = await fs.readFile(target.absolute, "utf8");
      const lines = fullContent.split(/\r?\n/);
      if (startLine > lines.length) {
        throw new Error("startLine " + startLine + " is beyond the file's " + lines.length + " lines.");
      }
      const actualEndLine = Math.min(endLine, lines.length);
      const content = lines.slice(startLine - 1, actualEndLine).join("\n");
      if (Buffer.byteLength(content, "utf8") > MAX_RANGE_RESULT_BYTES) {
        throw new Error("That line range exceeds 40 KB. Request a smaller range.");
      }
      result = {
        path: target.displayPath,
        startLine,
        endLine: actualEndLine,
        totalLines: lines.length,
        content,
        bytes: Buffer.byteLength(content, "utf8"),
        fileBytes: stat.size
      };
    } else if (name === "search_files") {
      if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 300) throw new Error("Search query must contain 1–300 characters.");
      const searchDirectory = typeof args.path === "string" ? args.path : ".";
      try {
        const target = await this.resolvePath(searchDirectory);
        const stat = await fs.stat(target.absolute);
        if (!stat.isDirectory()) {
          throw new Error("search_files path " + JSON.stringify(searchDirectory) + " is a file, not a directory. Use read_file to inspect a single file, or search_files with path \".\".");
        }
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      const files = await this.walkAccessibleFiles(searchDirectory);
      const matches = [];
      let bytes = 0;
      for (const file of files) {
        if (matches.length >= 80 || bytes >= MAX_SEARCH_BYTES) break;
        try {
          const stat = await fs.stat(file.absolute);
          if (stat.size > MAX_READ_BYTES || bytes + stat.size > MAX_SEARCH_BYTES) continue;
          const content = await fs.readFile(file.absolute, "utf8");
          bytes += stat.size;
          const lines = content.split(/\r?\n/);
          for (let index = 0; index < lines.length; index += 1) {
            if (lines[index].toLowerCase().includes(args.query.toLowerCase())) {
              matches.push({ path: file.path, line: index + 1, text: lines[index].slice(0, 500) });
              if (matches.length >= 80) break;
            }
          }
        } catch {}
      }
      result = { query: args.query, matches, filesScanned: files.length };
    } else if (name === "find_symbol" || name === "find_references" || name === "inspect_imports" || name === "discover_tests" || name === "map_dependencies" || name === "select_relevant_tests") {
      const files = await this.walkAllAccessibleFiles(root);
      const { indexedFiles } = await this.loadIndexedFiles(files);
      const incremental = buildFileIndexIncremental(indexedFiles, this.indexCache.previousIndex);
      const index = incremental.index;
      this.indexCache.previousIndex = index;
      this.indexCache.lastIncrementalStats = incremental.stats;
      if (name === "find_symbol") {
        if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 200) throw new Error("A symbol search query is required.");
        const query = args.query.toLowerCase();
        result = index.flatMap(file => file.symbols).filter(symbol => symbol.name.toLowerCase().includes(query)).slice(0, 100);
      } else if (name === "find_references") {
        if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 200) throw new Error("A reference search query is required.");
        const filesToSearch = typeof args.path === "string" ? indexedFiles.filter(file => file.path.startsWith(args.path.replace(/\\/g, "/"))) : indexedFiles;
        const matches = [];
        const needle = args.query.toLowerCase();
        for (const file of filesToSearch) {
          const lines = file.content.split(/\r?\n/);
          for (let line = 0; line < lines.length; line += 1) {
            if (lines[line].toLowerCase().includes(needle)) {
              matches.push({ path: file.path, line: line + 1, text: lines[line].slice(0, 500) });
              if (matches.length >= 100) break;
            }
          }
          if (matches.length >= 100) break;
        }
        matches.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
        result = { query: args.query, matches, filesScanned: filesToSearch.length, truncated: matches.length >= 100, semantic: false };
      } else if (name === "inspect_imports") {
        result = index.filter(file => !args.path || file.path === args.path).map(file => ({ path: file.path, imports: file.imports }));
      } else if (name === "map_dependencies") {
        result = buildDependencyGraph(indexedFiles);
      } else if (name === "select_relevant_tests") {
        result = selectRelevantTests(indexedFiles, args.paths);
      } else {
        result = { files: index.filter(file => file.isTest).map(file => file.path), scanned: index.length };
      }
    } else if (name === "read_project_config") {
      const names = ["package.json", "pyproject.toml", "Cargo.toml", "go.mod", "pom.xml", "build.gradle", "README.md"];
      const configs = [];
      for (const filename of names) {
        try {
          const absolute = await resolveInside(root, filename);
          const stat = await fs.stat(absolute);
          if (stat.isFile() && stat.size <= MAX_READ_BYTES) configs.push({ path: filename, content: await fs.readFile(absolute, "utf8") });
        } catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      result = configs;
    } else if (name === "git_status" || name === "git_diff") {
      result = await runFixedCommand(root, name === "git_status" ? "git status --short" : "git diff --stat");
    } else if (name === "web_search") {
      result = await searchWeb(args.query, { signal: this.signal, limit: args.limit });
    } else if (name === "search_memory") {
      if (!this.memoryStore) throw new Error("Project memory is not configured.");
      result = await this.memoryStore.search(args.query, 6);
    } else if (name === "remember_fact") {
      if (!this.memoryStore) throw new Error("Project memory is not configured.");
      result = await this.memoryStore.remember(args.text, args.source || "agent", args.tags || []);
    } else if (name === "run_project_script") {
      const info = await getNpmScriptInfo(root, args.script);
      if (this.autonomous && !new Set(["test", "check", "lint", "typecheck", "type-check", "test:unit", "test:integration"]).has(info.script)) {
        throw new Error("Autonomous mode only runs test/check/lint/typecheck npm scripts.");
      }
      await this.requestCommandApproval(info.command, "project-script", info);
      result = await runNpmScript(root, info, 180000, this.signal);
      if (this.taskState) this.taskState.testResults.push(result);
    } else if (name === "run_tests") {
      if (!["npm test", "npm run check", "python -m pytest", "python3 -m pytest", "pytest", "cargo test", "go test ./...", "mvn test", "dotnet test"].includes(args.command)) throw new Error("Test command is not on the fixed allowlist.");
      if (this.sandboxTests && args.command !== "npm test" && args.command !== "npm run check") {
        const error = new Error("Sandboxed candidate evaluation supports only direct local Node npm test/check scripts; refusing unsandboxed command: " + args.command);
        error.code = "SANDBOX_UNSUPPORTED";
        throw error;
      }
      if ((args.command === "npm test" || args.command === "npm run check") && await isMissingScript(root, args.command)) {
        const scriptName = args.command === "npm test" ? "test" : "check";
        result = { command: args.command, skipped: true, passed: null, exitCode: null,
          output: "Skipped: package.json does not define the \"" + scriptName + "\" script." };
      } else if (this.sandboxTests) {
        const scriptName = args.command === "npm test" ? "test" : "check";
        const info = await getNpmScriptInfo(root, scriptName);
        if (info.hasPreHook || info.hasPostHook) throw new Error("Autonomous npm test/check refuses pre/post lifecycle hooks.");
        await this.requestCommandApproval(args.command, "test");
        const sandboxExecution = await buildNodeSandboxExecution(root, info.scriptBody);
        try {
          const validation = await runSpawnedCommand(root, args.command, process.execPath, sandboxExecution.args, false, 120000, this.signal, sandboxExecution.env);
          result = { ...validation, sandboxed: true, sandbox: sandboxExecution.sandbox, realWorkspaceModified: false };
        } finally {
          await sandboxExecution.cleanup();
        }
      } else {
        if (this.autonomous && (args.command === "npm test" || args.command === "npm run check")) {
          const scriptName = args.command === "npm test" ? "test" : "check";
          const info = await getNpmScriptInfo(root, scriptName);
          if (info.hasPreHook || info.hasPostHook) throw new Error("Autonomous npm test/check refuses pre/post lifecycle hooks.");
        }
        await this.requestCommandApproval(args.command, "test");
        result = await runFixedCommand(root, args.command, 120000, this.signal);
      }
      if (this.taskState) this.taskState.testResults.push(result);
    } else if (name === "validate_proposal") {
      if (!this.proposal || !Array.isArray(this.proposal.changes) || !this.proposal.changes.length) throw new Error("There is no staged proposal to validate.");
      if (this.proposal.changes.some(change => change.path.startsWith("@external/"))) throw new Error("Validation of proposals that modify separately authorized folders is not supported yet. Validate selected-workspace changes separately.");
      if (!["npm test", "npm run check", "python -m pytest", "python3 -m pytest", "pytest", "cargo test", "go test ./...", "mvn test", "dotnet test"].includes(args.command)) throw new Error("Test command is not on the fixed allowlist.");
      const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-validation-"));
      try {
        await fs.cp(root, sandbox, { recursive: true, force: false, filter: source => {
          try { if (fsSync.lstatSync(source).isSymbolicLink()) return false; }
          catch { return false; }
          const relative = path.relative(root, source).split(path.sep);
          return !relative.some(part =>
            part === ".git" || part === "node_modules" || IGNORED.has(part) ||
            part === ".env" || (part.startsWith(".env.") && !part.endsWith(".example")) ||
            /secret|credential/i.test(part) || /\\.(pem|key|p12|pfx)$/i.test(part)
          );
        }});
        for (const change of this.proposal.changes) {
          const destination = path.resolve(sandbox, validateRelativePath(change.path));
          const relative = path.relative(sandbox, destination);
          if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Proposal path escapes validation workspace.");
          await fs.mkdir(path.dirname(destination), { recursive: true });
          await fs.writeFile(destination, change.content, { encoding: "utf8", flag: "w" });
        }
        if ((args.command === "npm test" || args.command === "npm run check") && await isMissingScript(sandbox, args.command)) {
          const scriptName = args.command === "npm test" ? "test" : "check";
          result = { command: args.command, skipped: true, passed: null, exitCode: null,
            output: "Skipped: the proposed workspace package.json does not define the \"" + scriptName + "\" script.",
            workspaceCopy: true, realWorkspaceModified: false,
            proposalFiles: this.proposal.changes.map(change => change.path) };
        } else {
          await this.requestCommandApproval(args.command, "proposal-validation");
          const validation = await runFixedCommand(sandbox, args.command, 120000, this.signal);
          result = { ...validation, workspaceCopy: true, osSandboxed: false, realWorkspaceModified: false, warning: "The command runs with the current user's operating-system permissions and may access network resources or files outside this copy. Review project test scripts before approving execution.", proposalFiles: this.proposal.changes.map(change => change.path) };
        }
        if (this.taskState) this.taskState.testResults.push(result);
      } finally {
        await fs.rm(sandbox, { recursive: true, force: true });
      }
    } else if (name === "propose_edits") {
      if (!args || typeof args.summary !== "string" || !args.summary.trim() || !Array.isArray(args.changes) || !args.changes.length || args.changes.length > 8) {
        throw new Error("An edit proposal needs a summary and between 1 and 8 files.");
      }
      const seen = new Set();
      const changes = [];
      const normalizedTestImports = [];
      const normalizedExports = [];
      for (const change of args.changes) {
        if (!change || typeof change.path !== "string" || !Array.isArray(change.edits) || !change.edits.length || change.edits.length > 30) {
          throw new Error("Each edited file needs a path and between 1 and 30 targeted edits.");
        }
        const safe = validateRelativePath(change.path);
        if (seen.has(safe.toLowerCase())) throw new Error("Duplicate proposed path.");
        seen.add(safe.toLowerCase());
        const stagedExisting = this.proposal?.changes.find(item => item.path === safe);
        let content;
        if (stagedExisting) {
          content = stagedExisting.content;
        } else {
          let target;
          try {
            target = await this.resolvePath(safe);
          } catch (error) {
            if (error.code === "ENOENT") {
              throw new Error("The target file does not exist. Use propose_changes with the complete new file content; propose_edits is only for files that already exist and have been read.");
            }
            throw error;
          }
          const absolute = target.absolute;
          const stat = await fs.stat(absolute);
          if (!stat.isFile() || stat.size > MAX_READ_BYTES) throw new Error("Targeted edits require an existing regular file under 80 KB.");
          content = await fs.readFile(absolute, "utf8");
        }
        for (const edit of change.edits) {
          if (!edit || typeof edit.find !== "string" || !edit.find.length || typeof edit.replace !== "string") {
            throw new Error("Every targeted edit needs non-empty find text and replacement text.");
          }
          const occurrences = content.split(edit.find).length - 1;
          const expected = edit.expectedOccurrences === undefined ? 1 : edit.expectedOccurrences;
          if (!Number.isInteger(expected) || expected < 1 || expected > 20 || occurrences !== expected) {
            throw new Error("Targeted edit for " + safe + " expected " + expected + " occurrence(s), found " + occurrences + ".");
          }
          content = content.split(edit.find).join(edit.replace);
        }
        if (Buffer.byteLength(content) > 120000) throw new Error("A proposed file exceeds 120 KB.");
        const normalizedContent = await normalizeTestChange(safe, content);
        if (normalizedContent !== content) normalizedTestImports.push(safe);
        content = normalizedContent;
        if (/\.[cm]?js$/i.test(safe)) {
          const normalizedConsts = normalizeConstReassignments(content);
          if (normalizedConsts !== content) content = normalizedConsts;
          const normalizedExport = normalizeNewCommonJsExport(content);
          if (normalizedExport !== content) { content = normalizedExport; normalizedExports.push(safe); }
        }
        validateJavaScriptProposal(safe, content);
        changes.push({ path: safe, content });
      }
      const merged = new Map((this.proposal?.changes || []).map(item => [item.path, item]));
      for (const change of changes) merged.set(change.path, change);
      await this.checkAutonomousDelta([...merged.values()]);
      this.proposal = { summary: args.summary.trim(), changes: [...merged.values()], editMode: "targeted" };
      result = { stagedForHumanReview: true, editMode: "targeted", files: this.proposal.changes.map(item => item.path), note: "Exact-match edits were composed into proposed file contents, preserving other staged files. No files were written; human approval is required." };
      if (normalizedTestImports.length) result.normalizedTestImports = normalizedTestImports;
      if (normalizedExports.length) result.normalizedExports = normalizedExports;
    } else if (name === "propose_changes") {
      if (!args || typeof args.summary !== "string" || !args.summary.trim() || !Array.isArray(args.changes) || !args.changes.length || args.changes.length > 8) {
        throw new Error("A proposal needs a summary and between 1 and 8 changes.");
      }
      const seen = new Set();
      const changes = [];
      const normalizedTestImports = [];
      const normalizedExports = [];
      for (const change of args.changes) {
        if (!change || typeof change.path !== "string" || typeof change.content !== "string") throw new Error("Each proposed change needs a path and complete content.");
        const safe = validateRelativePath(change.path);
        if (seen.has(safe.toLowerCase())) throw new Error("Duplicate proposed path.");
        seen.add(safe.toLowerCase());
        if (Buffer.byteLength(change.content) > 120000) throw new Error("A proposed file exceeds 120 KB.");
        await this.resolvePath(safe, true);
        let content = await normalizeTestChange(safe, cleanTestEnvelope(safe, change.content));
        if (content !== change.content) normalizedTestImports.push(safe);
        if (/\.[cm]?js$/i.test(safe)) {
          const normalizedConsts = normalizeConstReassignments(content);
          if (normalizedConsts !== content) content = normalizedConsts;
          const normalizedExport = normalizeNewCommonJsExport(content);
          if (normalizedExport !== content) { content = normalizedExport; normalizedExports.push(safe); }
        }
        validateJavaScriptProposal(safe, content);
        changes.push({ path: safe, content });
      }
      await this.checkAutonomousDelta(changes);
      this.proposal = { summary: args.summary.trim(), changes };
      result = { stagedForHumanReview: true, files: changes.map(item => item.path), note: "No files were written. Human approval is required." };
      if (normalizedTestImports.length) result.normalizedTestImports = normalizedTestImports;
      if (normalizedExports.length) result.normalizedExports = normalizedExports;
    }
    if (this.taskState) {
      this.taskState.recordAction({ type: "tool", tool: name, arguments: args, success: true });
      this.taskState.recordObservation({ type: "tool_result", tool: name, result });
      if (name === "propose_changes" || name === "propose_edits") {
        this.taskState.recordObservation({
          type: "proposal_staged",
          summary: this.proposal.summary,
          files: this.proposal.changes.map(change => ({
            path: change.path,
            contentExcerpt: change.content.slice(0, 6000),
            contentLength: change.content.length
          }))
        });
      }
    }
    return result;
  }
}

module.exports = { cleanTestEnvelope, ToolExecutor, resolveInside, walkFiles, runFixedCommand, runNpmScript, getNpmScriptInfo, NPM_SCRIPT_NAME, terminateProcessTree, validateJavaScriptProposal, normalizeNodeTestImports, normalizeTestAssertions, normalizeNewCommonJsExport, normalizeConstReassignments, normalizeSpawnCwd, resolveNodeExecutable, resolveNpmCliPath, buildNpmSpawnSpec };
