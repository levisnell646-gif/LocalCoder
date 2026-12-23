async function main() {
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync, spawnSync } = require("node:child_process");
const { AgentRuntime } = require("../src/agent/agent-runtime");

const repo = path.resolve(__dirname, "..");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-agent-benchmark-"));
const workspace = path.join(temp, "workspace");
const model = process.env.OLLAMA_MODEL || "qwen2.5-coder:3b";
const events = [];
const report = {
  benchmark: "LocalCoder Task 1 - self-edit whitespace utility",
  model,
  startedAt: new Date().toISOString(),
  agent: null,
  proposal: null,
  acceptance: {},
  tests: {},
  diff: "",
  errors: []
};

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
  return { passed: result.status === 0, status: result.status, stdout: result.stdout || "", stderr: result.stderr || "", error: result.error?.message || null };
}

try {
  await fs.cp(repo, workspace, {
    recursive: true,
    filter(source) {
      const rel = path.relative(repo, source);
      return rel !== ".git" && !rel.startsWith(".git" + path.sep) &&
        rel !== "node_modules" && !rel.startsWith("node_modules" + path.sep);
    }
  });

  const baseline = run("npm", ["test"], workspace);
  report.tests.baseline = { passed: baseline.passed, status: baseline.status, tail: (baseline.stdout + baseline.stderr).slice(-12000) };
  if (!baseline.passed) throw new Error("Baseline test suite failed before the agent started.");

  execFileSync("git", ["init", "-q"], { cwd: workspace });
  execFileSync("git", ["config", "user.email", "benchmark@localcoder.invalid"], { cwd: workspace });
  execFileSync("git", ["config", "user.name", "LocalCoder Benchmark"], { cwd: workspace });
  execFileSync("git", ["add", "-A"], { cwd: workspace });
  execFileSync("git", ["commit", "-qm", "Benchmark baseline"], { cwd: workspace });

  const task = [
    "Implement this small feature inside this repository.",
    "Create src/agent/text-utils.js exporting normalizeWhitespace(value). It must accept strings only and throw TypeError for all other inputs. Replace every consecutive sequence of spaces, tabs, CR, or LF with one ordinary space, then trim leading and trailing whitespace.",
    "Integrate it into src/agent/objective-engine.js so canonicalObjective is normalized when established. Do not modify originalRequest; preserve it exactly.",
    "Add tests in tests/text-utils.test.js for ordinary text, repeated spaces, tabs, newlines, empty strings, and invalid inputs. Include tests proving objective normalization and exact originalRequest preservation.",
    "Inspect conventions first. Make only necessary changes. Run npm test and npm run check using the validation tool. Fix failures. Do not claim success without actual evidence."
  ].join("\n");

  const runtime = new AgentRuntime({
    root: workspace,
    model,
    taskDirectory: path.join(temp, "tasks"),
    allowTests: true
  });

  const result = await runtime.run(task, {
    onEvent: async event => {
      events.push({
        type: event.type,
        iteration: event.iteration,
        tool: event.tool,
        error: event.error,
        summary: event.result?.summary
      });
    }
  });

  report.agent = {
    status: result.status,
    summary: result.summary || null,
    verification: result.verification || null,
    error: result.error || null,
    iterations: result.task?.iteration ?? null,
    taskErrors: result.task?.errors || [],
    events
  };

  if (result.proposal && Array.isArray(result.proposal.changes)) {
    report.proposal = {
      summary: result.proposal.summary,
      files: result.proposal.changes.map(change => change.path)
    };
    for (const change of result.proposal.changes) {
      if (typeof change.path !== "string" || typeof change.content !== "string") throw new Error("Agent proposal contained an invalid change.");
      const target = path.resolve(workspace, change.path);
      const rel = path.relative(workspace, target);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("Agent proposal attempted to escape benchmark workspace.");
      let cursor = workspace;
      for (const part of rel.split(path.sep).slice(0, -1)) {
        cursor = path.join(cursor, part);
        try {
          const stat = await fs.lstat(cursor);
          if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Unsafe directory in proposed path: " + change.path);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          await fs.mkdir(cursor);
        }
      }
      try {
        const stat = await fs.lstat(target);
        if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("Unsafe proposal destination: " + change.path);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await fs.writeFile(target, change.content, "utf8");
    }
  }

  const utilityPath = path.join(workspace, "src/agent/text-utils.js");
  const objectivePath = path.join(workspace, "src/agent/objective-engine.js");
  const checks = [];
  let utilityModule = null;
  try {
    await fs.access(utilityPath);
    utilityModule = require(utilityPath);
    checks.push(["utility file created", true]);
  } catch (error) {
    checks.push(["utility file created", false]);
    report.acceptance.utilityModuleError = error.message;
  }
  if (utilityModule) {
    const { normalizeWhitespace } = utilityModule;
    checks.push(["ordinary", typeof normalizeWhitespace === "function" && normalizeWhitespace("hello world") === "hello world"]);
    checks.push(["repeated whitespace", typeof normalizeWhitespace === "function" && normalizeWhitespace("  hello   world  ") === "hello world"]);
    checks.push(["tabs and newlines", typeof normalizeWhitespace === "function" && normalizeWhitespace("hello\t\n  world\r\nagain") === "hello world again"]);
    checks.push(["empty", typeof normalizeWhitespace === "function" && normalizeWhitespace("") === ""]);
    let invalidThrows = false;
    try { normalizeWhitespace(42); } catch (error) { invalidThrows = error instanceof TypeError; }
    checks.push(["invalid input TypeError", invalidThrows]);
  } else {
    for (const name of ["ordinary", "repeated whitespace", "tabs and newlines", "empty", "invalid input TypeError"]) checks.push([name, false]);
  }
  try {
    const objectiveModule = require(objectivePath);
    const original = "  Preserve this exact request.\n  ";
    const draft = objectiveModule.createObjectiveDraft(original);
    const established = objectiveModule.establishObjective(draft, {
      canonicalObjective: "  Add   a\t feature\n safely.  ",
      requirements: [], constraints: [], exclusions: [], ambiguities: [],
      acceptanceCriteria: [{ id: "AC-1", description: "Works", verification: "Run tests." }]
    });
    checks.push(["canonical objective normalized", established.canonicalObjective === "Add a feature safely."]);
    checks.push(["original request unchanged", established.originalRequest === original]);
  } catch (error) {
    checks.push(["canonical objective normalized", false]);
    checks.push(["original request unchanged", false]);
    report.acceptance.objectiveModuleError = error.message;
  }
  Object.assign(report.acceptance, Object.fromEntries(checks.map(([name, passed]) => [name, passed])));

  report.tests.final = {};
  for (const [name, args] of Object.entries({ npmTest: ["test"], npmCheck: ["run", "check"] })) {
    const result = run("npm", args, workspace);
    report.tests.final[name] = {
      passed: result.passed,
      status: result.status,
      tail: (result.stdout + result.stderr).slice(-16000),
      error: result.error
    };
  }

  const diff = run("git", ["diff", "--no-ext-diff", "--", "."], workspace);
  report.diff = diff.stdout.slice(0, 50000);
  const stat = run("git", ["diff", "--stat"], workspace);
  report.diffStat = stat.stdout;
  report.changedFiles = run("git", ["status", "--short"], workspace).stdout.trim().split("\n").filter(Boolean);
  report.finishedAt = new Date().toISOString();
  await fs.mkdir(path.join(repo, "benchmark-results"), { recursive: true });
  await fs.writeFile(path.join(repo, "benchmark-results", "task-1-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    status: report.agent?.status,
    model,
    summary: report.agent?.summary,
    iterations: report.agent?.iterations,
    taskErrors: report.agent?.taskErrors,
    events: report.agent?.events,
    proposalFiles: report.proposal?.files || [],
    changedFiles: report.changedFiles,
    acceptance: report.acceptance,
    tests: Object.fromEntries(Object.entries(report.tests.final).map(([key, value]) => [key, { passed: value.passed, status: value.status, error: value.error }])),
    report: "benchmark-results/task-1-report.json"
  }, null, 2));

  const allAcceptance = Object.values(report.acceptance).length > 0 && Object.values(report.acceptance).every(Boolean);
  const allTests = report.tests.final.npmTest?.passed && report.tests.final.npmCheck?.passed;
  if (!report.proposal || !allAcceptance || !allTests) process.exitCode = 1;
} catch (error) {
  report.errors.push(error.stack || error.message);
  report.finishedAt = new Date().toISOString();
  await fs.mkdir(path.join(repo, "benchmark-results"), { recursive: true });
  await fs.writeFile(path.join(repo, "benchmark-results", "task-1-report.json"), JSON.stringify(report, null, 2));
  console.error(error.stack || error.message);
  process.exitCode = 1;
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
