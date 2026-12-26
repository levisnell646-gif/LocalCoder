const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { performance } = require("node:perf_hooks");
const { AgentRuntime } = require("../src/agent/agent-runtime");
const { AgentEngine } = require("../src/agent/agent-engine");

async function main() {
  const root = path.resolve(__dirname, "..");
  const workspace = await fs.mkdtemp(path.join(root, ".localcoder-multifile-"));
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-multifile-data-"));
  const proposalEngine = new AgentEngine({ recoveryDirectory: path.join(data, "recovery") });
  const started = performance.now();
  try {
    await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({ name: "practice-stats", private: true, scripts: { test: "node --test" } }, null, 2));
    await fs.writeFile(path.join(workspace, "stats.js"), 'function sum(values) { return values.reduce((total, value) => total + value, 0); }\nmodule.exports = { sum };\n');
    const originalSumDeclaration = 'function sum(values) { return values.reduce((total, value) => total + value, 0); }';
    await fs.writeFile(path.join(workspace, "index.js"), 'const { sum } = require("./stats");\nmodule.exports = { sum };\n');
    await fs.writeFile(path.join(workspace, "stats.test.js"), 'const test = require("node:test"); const assert = require("node:assert/strict"); const { sum } = require("./"); test("sum adds values", () => assert.equal(sum([2, 3]), 5));\n');
    const runtime = new AgentRuntime({ root: workspace, model: process.env.LOCALCODER_BENCH_MODEL || "qwen3:4b", autonomous: true, taskDirectory: path.join(data, "tasks"), memoryDirectory: path.join(data, "memory"), proposalEngine });
    const result = await runtime.run("Add an exported function average(values) in stats.js and re-export it from index.js. Add tests for empty input, all-positive numeric input, and mixed-sign numeric input containing both a positive and a negative number. The average of an empty array should be zero. Preserve the existing sum function.");
    let stats;
    let api;
    let moduleLoadError = null;
    try { stats = require(path.join(workspace, "stats.js")); api = require(path.join(workspace, "index.js")); }
    catch (error) { moduleLoadError = error.stack || error.message; }
    const statsSource = await fs.readFile(path.join(workspace, "stats.js"), "utf8");
    const sumFunctionPreserved = statsSource.includes(originalSumDeclaration);
    const independentlyCorrect = Boolean(stats && api && typeof stats.average === "function" && api.average === stats.average &&
      stats.average([]) === 0 && stats.average([2, 4]) === 3 && stats.average([-2, 4]) === 1 && api.sum([2, 3]) === 5);
    const testSource = await fs.readFile(path.join(workspace, "stats.test.js"), "utf8");
    const testStarts = [...testSource.matchAll(/\b(?:test|it)\s*\(/g)].map(match => match.index);
    const cases = testStarts.map((start, index) => testSource.slice(start, testStarts[index + 1] ?? testSource.length));
    const averageCases = cases.filter(source => /\b(?:assert|expect)\b/.test(source) && /\baverage\s*\(/.test(source));
    const hasEmptyCase = averageCases.some(source => /\baverage\s*\(\s*\[\s*\]\s*\)/.test(source));
    const numericCases = averageCases.flatMap(source => [...source.matchAll(/\baverage\s*\(\s*\[([^\]]*)\]\s*\)/g)].map(match => ({ source, values: (match[1].match(/-?\d+(?:\.\d+)?/g) || []).map(Number) })))
      .filter(item => item.values.length > 0);
    const hasPositiveCase = numericCases.some(item => item.values.every(value => value > 0));
    const hasMixedSignCase = numericCases.some(item => item.values.some(value => value > 0) && item.values.some(value => value < 0));
    const testsCoverRequirements = hasEmptyCase && hasPositiveCase && hasMixedSignCase;
    const { spawnSync } = require("node:child_process");
    const check = spawnSync(process.execPath, ["--test"], { cwd: workspace, encoding: "utf8", timeout: 30000 });
    const report = {
      category: "multi_file_feature",
      status: result.status,
      summary: result.summary,
      objective: result.objective,
      questions: result.questions || result.objective?.ambiguities || [],
      elapsed_ms: Math.round(performance.now() - started),
      modelMetrics: runtime.model.getPerformanceSnapshot?.() || null,
      independentlyCorrect,
      sumFunctionPreserved,
      testsCoverRequirements,
      testCoverageEvidence: { hasEmptyCase, hasPositiveCase, hasMixedSignCase, assertionsFound: averageCases.length },
      moduleLoadError,
      testExitCode: check.status,
      testOutput: (check.stdout + check.stderr).slice(-3000),
      applied: result.autonomous?.applied || [],
      checks: result.autonomous?.checks || [],
      coverageGate: result.autonomous?.coverageGate || null,
      sourceFiles: Object.fromEntries(await Promise.all(["stats.js", "index.js", "stats.test.js"].map(async name => [name, await fs.readFile(path.join(workspace, name), "utf8")]))),
      unmetCriteria: result.verification?.criteria?.filter(item => item.status !== "passed").map(item => ({ id: item.id, status: item.status, description: item.description })) || []
    };
    if (process.env.LOCALCODER_BENCH_OUTPUT) await fs.writeFile(path.resolve(process.env.LOCALCODER_BENCH_OUTPUT), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (result.status !== "completed" || !independentlyCorrect || !sumFunctionPreserved || !testsCoverRequirements || check.status !== 0) process.exitCode = 1;
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
