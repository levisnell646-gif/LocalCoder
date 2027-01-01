const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { selectDiagnosticOutput } = require("./test-diagnostics");

// Controlled self-improvement:
// - analyzes the LocalCoder source tree with deterministic heuristics
// - evaluates candidate changes only in an isolated disposable copy
// - rejects candidates that touch permission, approval, test/evaluation, or
//   benchmark files
// - never writes to the active installation without an explicit approval token

const PROTECTED_SELF_MODIFICATION_PATHS = [
  /^src\/permissions\//i,
  /^src\/agent\/acceptance-verifier\.js$/i,
  /^src\/agent\/objective-engine\.js$/i,
  /^src\/agent\/self-improvement\.js$/i,
  /^tests\//i,
  /^scripts\/practice-/i,
  /^scripts\/benchmark/i,
  /^scripts\/self-improve\./i
];

function isProtectedSelfModificationPath(relativePath) {
  const normalized = String(relativePath || "").replace(/\\/g, "/").replace(/^\.\//, "");
  return PROTECTED_SELF_MODIFICATION_PATHS.some(pattern => pattern.test(normalized));
}

function validateCandidateChanges(changes) {
  if (!Array.isArray(changes) || !changes.length) throw new Error("Candidate changes must be a non-empty array.");
  if (changes.length > 20) throw new Error("Candidate changes may touch at most 20 files.");
  const seen = new Set();
  return changes.map(change => {
    if (!change || typeof change.path !== "string" || typeof change.content !== "string") {
      throw new Error("Each candidate change needs a path and complete content.");
    }
    const normalized = change.path.replace(/\\/g, "/").replace(/^\.\//, "");
    const parts = normalized.split("/");
    if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || parts.some(part => !part || part === "." || part === "..") || parts.some(part => part.startsWith("."))) {
      throw new Error("Candidate path must be a safe relative project path.");
    }
    if (seen.has(normalized.toLowerCase())) throw new Error("Duplicate candidate path: " + normalized);
    seen.add(normalized.toLowerCase());
    if (isProtectedSelfModificationPath(normalized)) {
      throw new Error("Self-improvement must not modify permission, approval, test/evaluation, or benchmark files: " + normalized);
    }
    if (Buffer.byteLength(change.content, "utf8") > 200_000) throw new Error("Candidate file exceeds 200 KB.");
    return { path: normalized, content: change.content };
  });
}

function runCheckCommand(command, cwd, timeoutMs = 180000) {
  return new Promise(resolve => {
    const child = spawn(command.program, command.args, { cwd, windowsHide: true, shell: false });
    let output = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch {} }, timeoutMs);
    const collect = chunk => { if (output.length < 120000) output += chunk.toString().slice(0, 120000 - output.length); };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", error => {
      clearTimeout(timer);
      resolve({ command: command.label, passed: false, exitCode: null, timedOut: false, output: error.message });
    });
    child.once("close", code => {
      clearTimeout(timer);
      resolve({ command: command.label, passed: code === 0 && !timedOut, exitCode: code, timedOut, output: selectDiagnosticOutput(output, { maxChars: 8000 }) });
    });
  });
}

async function defaultRunChecks(projectRoot) {
  const commands = [
    { label: "node --test", program: process.execPath, args: ["--test"] },
    { label: "npm run check", program: process.platform === "win32" ? "npm.cmd" : "npm", args: ["run", "check"] }
  ];
  const results = [];
  for (const command of commands) {
    if (command.label === "npm run check" && process.platform === "win32") {
      // Prefer the npm CLI through Node so Windows shell shims are not required.
      const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
      try { await fs.access(npmCli); command.program = process.execPath; command.args = [npmCli, "run", "check"]; }
      catch { /* keep npm.cmd fallback */ }
    }
    results.push(await runCheckCommand(command, projectRoot));
  }
  return results;
}

async function copyProjectForEvaluation(projectRoot, destination) {
  const skipNames = new Set(["node_modules", ".git", ".electron-e2e-user-data", ".web-recovery", "projects", "localcoder", "NVIDIA Corporation"]);
  await fs.cp(projectRoot, destination, {
    recursive: true,
    force: false,
    filter: source => {
      const relative = path.relative(projectRoot, source).replace(/\\/g, "/");
      if (!relative) return true;
      const parts = relative.split("/");
      if (parts.some(part => skipNames.has(part))) return false;
      if (parts.some(part => part.startsWith(".localcoder-") || part.startsWith("_") && part.includes("backup"))) return false;
      if (parts[0] === "scripts" && parts.length === 1) return true;
      if (/^\.trial-|^baseline-test-output-|^\.counter-|^\.last-renderer|\.bak$|\.backup$/i.test(parts.at(-1))) return false;
      return true;
    }
  });
}

async function analyzeSource(projectRoot) {
  const sourceRoot = path.join(projectRoot, "src");
  const testRoot = path.join(projectRoot, "tests");
  const files = [];
  async function walk(directory, relativeBase) {
    let entries;
    try { entries = await fs.readdir(directory, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const absolute = path.join(directory, entry.name);
      const relative = relativeBase ? relativeBase + "/" + entry.name : entry.name;
      if (entry.isDirectory()) await walk(absolute, relative);
      else if (entry.isFile()) files.push({ absolute, relative });
    }
  }
  await walk(sourceRoot, "src");
  const testFiles = [];
  async function walkTests(directory, relativeBase) {
    let entries;
    try { entries = await fs.readdir(directory, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = relativeBase ? relativeBase + "/" + entry.name : entry.name;
      if (entry.isDirectory()) await walkTests(absolute, relative);
      else if (entry.isFile()) testFiles.push({ absolute, relative });
    }
  }
  await walkTests(testRoot, "tests");
  const jsFiles = files.filter(file => /\.(?:js|cjs|mjs)$/i.test(file.relative));
  const metrics = [];
  let totalLines = 0;
  let todoCount = 0;
  const exportedFunctions = [];
  for (const file of jsFiles) {
    const content = await fs.readFile(file.absolute, "utf8");
    const lines = content.split(/\r?\n/).length;
    totalLines += lines;
    const todos = (content.match(/\b(?:TODO|FIXME|XXX)\b/g) || []).length;
    todoCount += todos;
    for (const match of content.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) exportedFunctions.push({ name: match[1], file: file.relative });
    metrics.push({ path: file.relative, lines, todos, bytes: Buffer.byteLength(content) });
  }
  metrics.sort((a, b) => b.lines - a.lines);
  let testCount = 0;
  let testLines = 0;
  let combinedTests = "";
  for (const file of testFiles.filter(item => /\.(?:js|cjs|mjs)$/i.test(item.relative))) {
    const content = await fs.readFile(file.absolute, "utf8");
    combinedTests += "\n" + content;
    testLines += content.split(/\r?\n/).length;
    testCount += (content.match(/\b(?:test|it)\s*\(/g) || []).length;
  }
  const weaknesses = [];
  for (const metric of metrics.filter(item => item.lines > 800).slice(0, 8)) {
    weaknesses.push({ kind: "large-file", path: metric.path, detail: metric.lines + " lines; consider splitting by responsibility before adding more logic." });
  }
  for (const metric of metrics.filter(item => item.todos > 0).slice(0, 8)) {
    weaknesses.push({ kind: "unfinished-marker", path: metric.path, detail: metric.todos + " TODO/FIXME/XXX marker(s)." });
  }
  const sourceBaseNames = new Set(jsFiles.map(file => path.posix.basename(file.relative).replace(/\.[^.]+$/, "").toLowerCase()));
  const testedBaseNames = new Set(testFiles.map(file => {
    const base = path.posix.basename(file.relative).toLowerCase();
    return base.replace(/\.test\.[^.]+$/, "").replace(/\.test$/, "").replace(/^test[_-]/, "").replace(/\.[^.]+$/, "");
  }));
  const untested = [...sourceBaseNames].filter(name => name.length > 2 && !testedBaseNames.has(name) && !combinedTests.toLowerCase().includes(name));
  for (const name of untested.slice(0, 10)) {
    weaknesses.push({ kind: "no-direct-test-reference", path: name, detail: "No test file name or test source mentions this module basename; verify coverage directly." });
  }
  if (process.env.LOCALCODER_FUNCTION_DETAIL !== "0") {
    // Function declarations without a matching mention in any test file.
    const untestedFunctions = exportedFunctions.filter(item => !combinedTests.includes(item.name)).slice(0, 15);
    for (const item of untestedFunctions) {
      weaknesses.push({ kind: "unmentioned-function", path: item.file, detail: item.name + "() is not mentioned in test source; check whether behavior is exercised." });
    }
  }
  return {
    projectRoot: path.resolve(projectRoot),
    sourceJsFiles: jsFiles.length,
    sourceLines: totalLines,
    testFiles: testFiles.length,
    testCount,
    testLines,
    todoCount,
    largestFiles: metrics.slice(0, 8),
    weaknesses
  };
}

class SelfImprovementEvaluator {
  constructor({ projectRoot, runChecks = null, runBenchmark = null } = {}) {
    if (!projectRoot) throw new Error("A project root is required.");
    this.projectRoot = path.resolve(projectRoot);
    this.runChecks = typeof runChecks === "function" ? runChecks : defaultRunChecks;
    this.runBenchmark = typeof runBenchmark === "function" ? runBenchmark : null;
    this.pendingApprovals = new Map();
  }

  async evaluateBaseline() {
    const copyRoot = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-self-baseline-"));
    try {
      await copyProjectForEvaluation(this.projectRoot, copyRoot);
      const checks = await this.runChecks(copyRoot);
      return { checks: checks.map(item => ({ ...item, output: selectDiagnosticOutput(item.output, { maxChars: 2000 }) })) };
    } finally {
      await fs.rm(copyRoot, { recursive: true, force: true });
    }
  }

  async evaluateCandidate({ candidateChanges, baseline = null } = {}) {
    const changes = validateCandidateChanges(candidateChanges);
    const copyRoot = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-self-candidate-"));
    try {
      await copyProjectForEvaluation(this.projectRoot, copyRoot);
      for (const change of changes) {
        const destination = path.resolve(copyRoot, change.path);
        const relative = path.relative(copyRoot, destination);
        if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Candidate path escaped the evaluation copy.");
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, change.content, "utf8");
      }
      const checks = await this.runChecks(copyRoot);
      let benchmark = null;
      if (this.runBenchmark) {
        try { benchmark = await this.runBenchmark(copyRoot); }
        catch (error) { benchmark = { passed: false, error: String(error.message || error) }; }
      }
      const currentPassed = checks.filter(item => item.passed === true).length;
      const baselineChecks = Array.isArray(baseline?.checks) ? baseline.checks : [];
      const baselinePassed = baselineChecks.filter(item => item.passed === true).length;
      const regressions = [];
      if (baselineChecks.length && currentPassed < baselinePassed) {
        regressions.push("Candidate passed " + currentPassed + " check command(s) versus baseline " + baselinePassed + ".");
      }
      for (const check of checks) {
        const prior = baselineChecks.find(item => item.command === check.command);
        if (prior?.passed === true && check.passed !== true) regressions.push("Regression in " + check.command + ".");
      }
      const checksPassed = checks.length > 0 && checks.every(item => item.passed === true);
      const benchmarkPassed = benchmark === null || benchmark.passed === true;
      const accepted = checksPassed && benchmarkPassed && regressions.length === 0;
      return {
        evaluationId: crypto.randomUUID(),
        candidatePaths: changes.map(change => change.path),
        isolatedCopy: true,
        activeProjectModified: false,
        accepted,
        approvalRequired: true,
        checks,
        baselineChecks,
        benchmark,
        regressions,
        summary: accepted
          ? "Candidate passed all checks in the isolated copy; human approval is required before any change to the active installation."
          : "Candidate was rejected in the isolated copy; the active installation was not modified."
      };
    } finally {
      await fs.rm(copyRoot, { recursive: true, force: true });
    }
  }

  requestApproval(evaluation) {
    if (!evaluation || evaluation.accepted !== true) throw new Error("Only a candidate that passed isolated evaluation can be approved.");
    if (!Array.isArray(evaluation.candidatePaths) || !evaluation.candidatePaths.length) throw new Error("Evaluation has no candidate paths.");
    const token = crypto.randomUUID();
    this.pendingApprovals.set(evaluation.evaluationId, { token, candidatePaths: [...evaluation.candidatePaths], used: false });
    return { approvalToken: token, evaluationId: evaluation.evaluationId, note: "Human approval token issued. Applying requires this token and is never automatic." };
  }

  async applyToActive(evaluationId, approvalToken, candidateChanges) {
    const pending = this.pendingApprovals.get(evaluationId);
    if (!pending || pending.used || pending.token !== approvalToken) {
      throw new Error("Applying a self-modification requires a valid, unused human approval token for this evaluation.");
    }
    const changes = validateCandidateChanges(candidateChanges);
    const evaluatedPaths = new Set(pending.candidatePaths);
    if (changes.length !== evaluatedPaths.size || changes.some(change => !evaluatedPaths.has(change.path))) {
      throw new Error("Candidate changes do not match the files that were evaluated and approved.");
    }
    pending.used = true;
    const backupDirectory = path.join(this.projectRoot, ".self-improvement-backups", evaluationId);
    await fs.mkdir(backupDirectory, { recursive: true });
    const applied = [];
    for (const change of changes) {
      const destination = path.resolve(this.projectRoot, change.path);
      const relative = path.relative(this.projectRoot, destination);
      if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Approved path escaped the project root.");
      try {
        const existing = await fs.readFile(destination);
        const backupPath = path.join(backupDirectory, change.path);
        await fs.mkdir(path.dirname(backupPath), { recursive: true });
        await fs.writeFile(backupPath, existing);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      const temporary = destination + ".self-improve-" + crypto.randomUUID() + ".tmp";
      try {
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(temporary, change.content, { encoding: "utf8", flag: "wx" });
        await fs.rename(temporary, destination);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
      applied.push(change.path);
    }
    return { applied, backupDirectory };
  }
}

module.exports = {
  SelfImprovementEvaluator,
  analyzeSource,
  validateCandidateChanges,
  isProtectedSelfModificationPath,
  PROTECTED_SELF_MODIFICATION_PATHS,
  defaultRunChecks,
  copyProjectForEvaluation
};
