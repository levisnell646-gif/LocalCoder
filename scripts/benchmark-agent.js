const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { AgentRuntime } = require("../src/agent/agent-runtime");
const { AgentEngine } = require("../src/agent/agent-engine");
const { OllamaModel } = require("../src/agent/ollama-model");

const DEFAULT_MODEL = process.env.LOCALCODER_MODEL || "qwen3:4b";
const DEFAULT_TIMEOUT_MS = 180000;

async function createFixture(workspace) {
  await fs.mkdir(path.join(workspace, "src"), { recursive: true });
  await fs.mkdir(path.join(workspace, "test"), { recursive: true });
  await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({
    name: "localcoder-benchmark-fixture",
    version: "1.0.0",
    private: true,
    scripts: { test: "node --test test/math.test.js" }
  }, null, 2) + "\n");
  await fs.writeFile(path.join(workspace, "src", "math.js"),
    "function multiply(a, b) { return a + b; }\nmodule.exports = { multiply };\n");
  await fs.writeFile(path.join(workspace, "test", "math.test.js"),
    "const test = require('node:test');\n" +
    "const assert = require('node:assert/strict');\n" +
    "const { multiply } = require('../src/math');\n" +
    "test('multiply returns the product of positive values', () => assert.equal(multiply(3, 4), 12));\n" +
    "test('multiply handles negative values', () => assert.equal(multiply(-3, 4), -12));\n");
}

function hasPassingDisposableValidation(testResults) {
  return Array.isArray(testResults) && testResults.some(item =>
    item && item.workspaceCopy === true && item.command === "npm test" &&
    item.passed === true && item.exitCode === 0
  );
}

function runFixtureTests(workspace, timeout = 30000) {
  // Node's own test runner sets NODE_TEST_CONTEXT in test processes. Remove it
  // so this nested fixture run launches an independent test runner instead of
  // silently skipping the fixture's files.
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", "test/math.test.js"], {
    cwd: workspace,
    env: childEnv,
    encoding: "utf8",
    timeout,
    maxBuffer: 1024 * 1024,
    windowsHide: true
  });
  return {
    code: typeof result.status === "number" ? result.status : 1,
    output: [result.stdout || "", result.stderr || ""].filter(Boolean).join("\n"),
    error: result.error ? result.error.message : null
  };
}

async function ensureOllamaModel(model) {
  const response = await fetch("http://127.0.0.1:11434/api/tags", {
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error("Ollama returned HTTP " + response.status + ".");
  const data = await response.json();
  const available = (data.models || []).some(item => item.name === model);
  if (!available) throw new Error("Model '" + model + "' is not installed in Ollama. Run: ollama pull " + model);
}

async function runBenchmark({ model = DEFAULT_MODEL, timeoutMs = DEFAULT_TIMEOUT_MS, keep = false } = {}) {
  if (typeof model !== "string" || !model.trim()) throw new Error("Provide a local Ollama model name.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 10000 || timeoutMs > 600000) {
    throw new Error("The model timeout must be between 10,000 and 600,000 milliseconds.");
  }
  await ensureOllamaModel(model);

  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-agent-benchmark-"));
  const workspace = path.join(temporaryRoot, "fixture");
  const appData = path.join(temporaryRoot, "app-data");
  const approvedCommands = [];
  const toolEvents = [];
  const startedAt = Date.now();

  try {
    await createFixture(workspace);
    const baseline = runFixtureTests(workspace);
    if (baseline.code === 0) throw new Error("Benchmark fixture unexpectedly passed before the agent changed it.");
    if (baseline.error) throw new Error("Could not run the benchmark fixture: " + baseline.error);

    const proposalEngine = new AgentEngine({ recoveryDirectory: path.join(appData, "recovery") });
    const runtime = new AgentRuntime({
      root: workspace,
      model,
      modelAdapter: new OllamaModel({ model, timeoutMs }),
      taskDirectory: path.join(appData, "tasks"),
      allowTests: true,
      proposalEngine,
      commandApprovalProvider: async request => {
        const command = typeof request?.command === "string" ? request.command : "";
        approvedCommands.push(command);
        // This benchmark uses a freshly-created disposable fixture, and permits
        // only its fixed test command. No commands run against the user's project.
        return command === "npm test";
      }
    });

    console.log("Running LocalCoder benchmark with " + model + "…");
    const result = await runtime.run(
      "Fix the multiply function in src/math.js so it returns the mathematical product. Keep the public export unchanged and make sure both existing tests pass.",
      {
        onEvent: async event => {
          if (event.type === "tool_start") {
            toolEvents.push(event.tool);
            console.log("  Tool: " + event.tool);
          }
        }
      }
    );

    if (!result.reviewProposal?.token) {
      throw new Error("The agent did not stage a reviewable code proposal. Status: " + result.status +
        (result.error ? ". " + result.error : ""));
    }

    const validationPassed = hasPassingDisposableValidation(result.task?.testResults);
    if (!validationPassed) {
      throw new Error("The agent staged a proposal but did not produce a passing disposable-copy validation result.");
    }

    const applied = await proposalEngine.apply(result.reviewProposal.token);
    const finalTests = runFixtureTests(workspace);
    if (finalTests.code !== 0) {
      throw new Error("The proposal was applied to the disposable fixture, but its tests failed:\n" + finalTests.output);
    }

    return {
      model,
      status: "passed",
      elapsedMs: Date.now() - startedAt,
      iterations: result.task?.iteration || null,
      toolsUsed: toolEvents,
      approvedCommands,
      proposalFiles: applied.applied,
      disposableValidationPassed: validationPassed,
      postApplyTestsPassed: true,
      testOutput: finalTests.output.trim(),
      workspace: keep ? workspace : "temporary fixture removed"
    };
  } finally {
    if (!keep) await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const model = args.find(value => !value.startsWith("--")) || DEFAULT_MODEL;
  const keep = args.includes("--keep");
  try {
    const report = await runBenchmark({ model, keep });
    console.log("\nBENCHMARK REPORT");
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error("\nBENCHMARK FAILED: " + error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { createFixture, runFixtureTests, ensureOllamaModel, hasPassingDisposableValidation, runBenchmark };
