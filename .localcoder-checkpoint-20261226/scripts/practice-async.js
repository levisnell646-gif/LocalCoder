const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { performance } = require("node:perf_hooks");
const { spawnSync } = require("node:child_process");
const { AgentRuntime } = require("../src/agent/agent-runtime");
const { AgentEngine } = require("../src/agent/agent-engine");

async function main() {
  const root = path.resolve(__dirname, "..");
  const workspace = await fs.mkdtemp(path.join(root, ".localcoder-practice-async-"));
  const taskData = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-async-task-"));
  const proposalEngine = new AgentEngine({ recoveryDirectory: path.join(taskData, "recovery") });
  const started = performance.now();
  try {
    await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({ name: "practice-async-return", private: true, scripts: { test: "node --test" } }, null, 2));
    await fs.writeFile(path.join(workspace, "profile.js"), "async function loadProfile(id, fetchProfile) { fetchProfile(id); }\nmodule.exports = { loadProfile };\n");
    await fs.writeFile(path.join(workspace, "profile.test.js"), [
      'const test = require("node:test");',
      'const assert = require("node:assert/strict");',
      'const { loadProfile } = require("./profile");',
      'test("returns the fetched profile", async () => { const expected = { id: "p-1", name: "Ada" }; const actual = await loadProfile("p-1", async id => ({ ...expected, id })); assert.deepEqual(actual, expected); });',
      'test("propagates fetch failures", async () => { await assert.rejects(loadProfile("p-2", async () => { throw new Error("offline"); }), /offline/); });',
      ""
    ].join("\n"));
    const originalTests = await fs.readFile(path.join(workspace, "profile.test.js"), "utf8");
    const runtime = new AgentRuntime({
      root: workspace,
      model: process.env.LOCALCODER_BENCH_MODEL || "qwen3:4b",
      autonomous: true,
      taskDirectory: path.join(taskData, "tasks"),
      memoryDirectory: path.join(taskData, "memory"),
      proposalEngine
    });
    const result = await runtime.run("Fix the asynchronous loadProfile bug so it returns the profile produced by fetchProfile. Preserve propagation of fetch failures. Do not modify tests; run the existing tests and verify the behavior.");
    const source = await fs.readFile(path.join(workspace, "profile.js"), "utf8");
    const testsUnchanged = await fs.readFile(path.join(workspace, "profile.test.js"), "utf8") === originalTests;
    const check = spawnSync(process.execPath, ["--test"], { cwd: workspace, encoding: "utf8", timeout: 30000 });
    let independentBehavior = false;
    try {
      const { loadProfile } = require(path.join(workspace, "profile.js"));
      const expected = { id: "p-1", name: "Ada" };
      independentBehavior = JSON.stringify(await loadProfile("p-1", async id => ({ ...expected, id }))) === JSON.stringify(expected);
      let propagated = false;
      try { await loadProfile("p-2", async () => { throw new Error("offline"); }); }
      catch (error) { propagated = error.message === "offline"; }
      independentBehavior &&= propagated;
    } catch { independentBehavior = false; }
    const report = {
      category: "asynchronous_bug_fix",
      status: result.status,
      summary: result.summary,
      elapsed_ms: Math.round(performance.now() - started),
      modelMetrics: runtime.model.getPerformanceSnapshot?.() || null,
      applied: result.autonomous?.applied || [],
      checks: result.autonomous?.checks || [],
      verification: result.verification,
      source,
      testsUnchanged,
      independentBehavior,
      testExitCode: check.status,
      testOutput: (check.stdout + check.stderr).slice(-3000)
    };
    if (process.env.LOCALCODER_BENCH_OUTPUT) await fs.writeFile(path.resolve(process.env.LOCALCODER_BENCH_OUTPUT), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (result.status !== "completed" || !testsUnchanged || !independentBehavior || check.status !== 0) process.exitCode = 1;
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
    await fs.rm(taskData, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
