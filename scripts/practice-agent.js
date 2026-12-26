const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { performance } = require("node:perf_hooks");
const { AgentRuntime } = require("../src/agent/agent-runtime");
const { AgentEngine } = require("../src/agent/agent-engine");

async function main() {
const root = path.resolve(__dirname, "..");
const workspace = await fs.mkdtemp(path.join(root, ".localcoder-practice-"));
const taskData = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-agent-task-"));
const recovery = new AgentEngine({ recoveryDirectory: path.join(taskData, "recovery") });
const started = performance.now();
const events = [];
try {
  await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({ name: "practice-clamp", private: true, scripts: { test: "node --test" } }, null, 2));
  await fs.writeFile(path.join(workspace, "clamp.js"), "function clamp(value, min, max) { return Math.max(value, min, max); }\nmodule.exports = { clamp };\n");
  await fs.writeFile(path.join(workspace, "clamp.test.js"), 'const test = require("node:test"); const assert = require("node:assert/strict"); const { clamp } = require("./clamp"); test("clamps values below the minimum", () => assert.equal(clamp(-2, 0, 5), 0)); test("clamps values above the maximum", () => assert.equal(clamp(8, 0, 5), 5)); test("preserves values between the minimum and maximum", () => assert.equal(clamp(3, 0, 5), 3));\n');
  const originalTests = await fs.readFile(path.join(workspace, "clamp.test.js"), "utf8");
  const runtime = new AgentRuntime({ root: workspace, model: process.env.LOCALCODER_BENCH_MODEL || "qwen3:4b", autonomous: true, taskDirectory: path.join(taskData, "tasks"), memoryDirectory: path.join(taskData, "memory"), proposalEngine: recovery });
  const result = await runtime.run("Fix the clamp bug so values below min return min, values above max return max, and in-range values are unchanged. Run the existing tests and verify the change.", { onEvent: event => { events.push({ type: event.type, tool: event.tool, status: event.task?.status }); console.log(JSON.stringify(events.at(-1))); } });
  const finalSource = await fs.readFile(path.join(workspace, "clamp.js"), "utf8");
  const finalTests = await fs.readFile(path.join(workspace, "clamp.test.js"), "utf8");
  const testsUnchanged = finalTests === originalTests;
  let tests;
  try { const { spawnSync } = require("node:child_process"); const child = spawnSync(process.execPath, ["--test"], { cwd: workspace, encoding: "utf8", timeout: 30000 }); tests = { code: child.status, output: (child.stdout + child.stderr).slice(-4000) }; }
  catch (error) { tests = { error: error.message }; }
  const independentBehavior = (() => { try { const { clamp } = require(path.join(workspace, "clamp.js")); return clamp(-2, 0, 5) === 0 && clamp(8, 0, 5) === 5 && clamp(3, 0, 5) === 3; } catch { return false; } })();
  const report = { status: result.status, summary: result.summary, unmetCriteria: result.verification?.criteria?.filter(item => item.status !== "passed").map(({ id, description, status, evidence }) => ({ id, description, status, evidence })), objective: result.objective, autonomous: result.autonomous, elapsed_ms: Math.round(performance.now() - started), events: events.length, source: finalSource, testsUnchanged, independentBehavior, tests };
  if (process.env.LOCALCODER_BENCH_OUTPUT) await fs.writeFile(path.resolve(process.env.LOCALCODER_BENCH_OUTPUT), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (result.status !== "completed" || tests.code !== 0 || !testsUnchanged || !independentBehavior) process.exitCode = 1;
} finally {
  await fs.rm(workspace, { recursive: true, force: true });
  await fs.rm(taskData, { recursive: true, force: true });
}
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
