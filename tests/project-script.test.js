const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ToolExecutor, getNpmScriptInfo, runNpmScript } = require("../src/agent/tool-executor");

async function createProject(scripts) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-project-scripts-"));
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({
    name: "localcoder-script-fixture",
    version: "1.0.0",
    scripts
  }, null, 2));
  return root;
}

test("project scripts must be declared in the selected package.json and use safe names", async () => {
  const root = await createProject({ verify: "node --version" });
  try {
    const info = await getNpmScriptInfo(root, "verify");
    assert.equal(info.command, "npm run verify");
    assert.equal(info.scriptBody, "node --version");
    await assert.rejects(getNpmScriptInfo(root, "missing"), /does not define an npm script/);
    await assert.rejects(getNpmScriptInfo(root, "verify && whoami"), /script names must use/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("approved project scripts run with argument-based npm invocation and report evidence", async () => {
  const root = await createProject({
    preverify: "node --version",
    verify: "node --version",
    postverify: "node --version"
  });
  const approvals = [];
  try {
    const executor = new ToolExecutor({
      root,
      commandApproval: async request => {
        approvals.push(request);
        return true;
      }
    });
    const result = await executor.execute("run_project_script", { script: "verify" });
    assert.equal(result.command, "npm run verify");
    assert.equal(result.passed, true);
    assert.match(result.output, /v\d+\./);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].command, "npm run verify");
    assert.equal(approvals[0].hasPreHook, true);
    assert.equal(approvals[0].hasPostHook, true);
    assert.equal(approvals[0].preScriptBody, "node --version");
    assert.equal(approvals[0].postScriptBody, "node --version");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("declining native command approval prevents the npm process from starting", async () => {
  const root = await createProject({ verify: "node --version" });
  let approvals = 0;
  try {
    const executor = new ToolExecutor({
      root,
      commandApproval: async () => { approvals += 1; return false; }
    });
    await assert.rejects(executor.execute("run_project_script", { script: "verify" }), /declined command execution/);
    assert.equal(approvals, 1);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("project scripts are rechecked after approval to detect package.json changes", async () => {
  const root = await createProject({ verify: "node --version" });
  try {
    const info = await getNpmScriptInfo(root, "verify");
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({
      name: "localcoder-script-fixture", version: "1.0.0", scripts: { verify: "node -e 1" }
    }));
    await assert.rejects(runNpmScript(root, info), /changed after approval/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("script execution stays disabled unless the agent command permission is enabled", async () => {
  const root = await createProject({ verify: "node --version" });
  try {
    const executor = new ToolExecutor({ root, commandApproval: false });
    await assert.rejects(executor.execute("run_project_script", { script: "verify" }), /requires explicit approval/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("project-script approval becomes invalid if a pre or post lifecycle hook changes", async () => {
  const root = await createProject({
    preverify: "node --version",
    verify: "node --version",
    postverify: "node --version"
  });
  try {
    const info = await getNpmScriptInfo(root, "verify");
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({
      name: "localcoder-script-fixture",
      version: "1.0.0",
      scripts: { preverify: "node --version", verify: "node --version", postverify: "node -e 1" }
    }));
    await assert.rejects(runNpmScript(root, info), /changed after approval/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("running fixed test commands can be cancelled", async () => {
  const root = await createProject({
    test: 'node -e "setTimeout(() => process.exit(0), 15000)"'
  });
  const controller = new AbortController();
  try {
    const executor = new ToolExecutor({ root, commandApproval: true, signal: controller.signal });
    const running = executor.execute("run_tests", { command: "npm test" });
    await new Promise(resolve => setTimeout(resolve, 500));
    controller.abort();

    const result = await running;
    assert.equal(result.cancelled, true);
    assert.equal(result.passed, false);
    assert.match(result.output, /Command cancelled\./);
  } finally {
    controller.abort();
    await fs.rm(root, { recursive: true, force: true });
  }
});
