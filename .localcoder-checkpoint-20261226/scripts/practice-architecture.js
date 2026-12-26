const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { performance } = require("node:perf_hooks");
const { AgentRuntime } = require("../src/agent/agent-runtime");
const { AgentEngine } = require("../src/agent/agent-engine");

async function main() {
  const root = path.resolve(__dirname, "..");
  const workspace = await fs.mkdtemp(path.join(root, ".localcoder-practice-architecture-"));
  const taskData = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-architecture-task-"));
  const engine = new AgentEngine({ recoveryDirectory: path.join(taskData, "recovery") });
  const started = performance.now();
  try {
    await fs.writeFile(path.join(workspace, "package.json"), JSON.stringify({ name: "practice-architecture", private: true }, null, 2));
    await fs.writeFile(path.join(workspace, "app.js"), 'const { routeRequest } = require("./router");\nasync function handle(request) { return routeRequest(request); }\nmodule.exports = { handle };\n');
    await fs.writeFile(path.join(workspace, "router.js"), 'const { findUser } = require("./users");\nasync function routeRequest(request) { if (request.path !== "/users") return { status: 404 }; const user = await findUser(request.query.id); return { status: 200, body: user }; }\nmodule.exports = { routeRequest };\n');
    await fs.writeFile(path.join(workspace, "users.js"), 'const records = new Map([["u-1", { id: "u-1", name: "Ada" }]]);\nasync function findUser(id) { return records.get(id) || null; }\nmodule.exports = { findUser };\n');
    const before = new Map(await Promise.all(["app.js", "router.js", "users.js"].map(async name => [name, await fs.readFile(path.join(workspace, name), "utf8")])));
    const runtime = new AgentRuntime({ root: workspace, model: process.env.LOCALCODER_BENCH_MODEL || "qwen3:4b", autonomous: true,
      taskDirectory: path.join(taskData, "tasks"), memoryDirectory: path.join(taskData, "memory"), proposalEngine: engine });
    const result = await runtime.run("Explain the request path for GET /users?id=u-1 from app.js through storage and back to the caller. Name the files and functions involved, describe the not-found result, and do not modify any files.");
    const after = new Map(await Promise.all(["app.js", "router.js", "users.js"].map(async name => [name, await fs.readFile(path.join(workspace, name), "utf8")])));
    const answer = result.summary || "";
    const hasRequestFlow = /app\.js/.test(answer) && /router\.js/.test(answer) && /users\.js/.test(answer) && /routeRequest/.test(answer) && /findUser/.test(answer);
    const hasResultPaths = /404/.test(answer) && /200/.test(answer);
    const noChanges = [...before].every(([name, text]) => after.get(name) === text) && !(result.autonomous?.applied?.length);
    const report = { category: "architecture_explanation", status: result.status, elapsed_ms: Math.round(performance.now() - started), summary: answer,
      hasRequestFlow, hasResultPaths, noChanges, unmetCriteria: result.verification?.criteria?.filter(item => item.status !== "passed"),
      modelMetrics: runtime.model.getPerformanceSnapshot?.() || null,
      model: process.env.LOCALCODER_BENCH_MODEL || "qwen3:4b" };
    if (process.env.LOCALCODER_BENCH_OUTPUT) await fs.writeFile(path.resolve(process.env.LOCALCODER_BENCH_OUTPUT), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (result.status !== "completed" || !hasRequestFlow || !hasResultPaths || !noChanges) process.exitCode = 1;
  } finally {
    await fs.rm(workspace, { recursive: true, force: true });
    await fs.rm(taskData, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
