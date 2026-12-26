const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { performance } = require("node:perf_hooks");
const { spawnSync } = require("node:child_process");
const { AgentRuntime } = require("../src/agent/agent-runtime");
const { AgentEngine } = require("../src/agent/agent-engine");

async function main() {
  const root = path.resolve(__dirname, "..");
  const workspace = await fs.mkdtemp(path.join(root, ".localcoder-practice-test-repair-"));
  const taskData = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-test-repair-task-"));
  const proposalEngine = new AgentEngine({ recoveryDirectory: path.join(taskData, "recovery") });
  const started = performance.now();
  try {
    await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({ name: "practice-test-repair", private: true, scripts: { test: "node --test" } }, null, 2));
    const originalImplementation = "function sum(values) { return values.reduce((total, value) => total + value, 0); }\nmodule.exports = { sum };\n";
    await fs.writeFile(path.join(workspace, "sum.js"), originalImplementation);
    const originalTest = [
      'const test = require("node:test");',
      'const assert = require("node:assert/strict");',
      'const { sum } = require("./sum");',
      'test("sums three values", () => assert.equal(sum([2, 3, 4]), 8));',
      'test("sums an empty list", () => assert.equal(sum([]), 0));',
      ""
    ].join("\n");
    await fs.writeFile(path.join(workspace, "sum.test.js"), originalTest);
    const runtime = new AgentRuntime({ root: workspace, model: process.env.LOCALCODER_BENCH_MODEL || "qwen3:4b", autonomous: true,
      taskDirectory: path.join(taskData, "tasks"), memoryDirectory: path.join(taskData, "memory"), proposalEngine });
    const result = await runtime.run("In sum.test.js, change the incorrect expected value 8 to 9 for sum([2, 3, 4]). Do not modify sum.js or change its behavior. Preserve the empty-list test and run the test suite.");
    const implementation = await fs.readFile(path.join(workspace, "sum.js"), "utf8");
    const tests = await fs.readFile(path.join(workspace, "sum.test.js"), "utf8");
    const check = spawnSync(process.execPath, ["--test"], { cwd: workspace, encoding: "utf8", timeout: 30000 });
    const implementationUnchanged = implementation === originalImplementation;
    const expectedValueCorrected = /sum\(\[2,\s*3,\s*4\]\),\s*9\)/.test(tests);
    const emptyCasePreserved = /sum\(\[\]\),\s*0\)/.test(tests);
    const testStructurePreserved = [...tests.matchAll(/\btest\s*\(/g)].length === [...originalTest.matchAll(/\btest\s*\(/g)].length;
    const report = {
      category: "test_repair",
      status: result.status,
      summary: result.summary,
      objective: result.objective,
      unmetCriteria: result.verification?.criteria?.filter(item => item.status !== "passed"),
      elapsed_ms: Math.round(performance.now() - started),
      applied: result.autonomous?.applied || [],
      checks: result.autonomous?.checks || [],
      verification: result.verification,
      modelMetrics: runtime.model.getPerformanceSnapshot?.() || null,
      implementationUnchanged,
      expectedValueCorrected,
      emptyCasePreserved,
      testStructurePreserved,
      testExitCode: check.status,
      testOutput: (check.stdout + check.stderr).slice(-3000),
      implementation,
      tests
    };
    if (process.env.LOCALCODER_BENCH_OUTPUT) await fs.writeFile(path.resolve(process.env.LOCALCODER_BENCH_OUTPUT), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (result.status !== "completed" || !implementationUnchanged || !expectedValueCorrected || !emptyCasePreserved || !testStructurePreserved || check.status !== 0) process.exitCode = 1;
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
    await fs.rm(taskData, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
