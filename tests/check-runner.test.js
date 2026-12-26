"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { isMissingScript } = require("../src/permissions/check-runner");

test("only scripts declared in package.json are run", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "checks-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  assert.equal(await isMissingScript(root, "npm test"), true);
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  assert.equal(await isMissingScript(root, "npm test"), false);
  assert.equal(await isMissingScript(root, "npm run check"), true);
  assert.equal(await isMissingScript(root, "git diff --stat"), false);
  await fs.writeFile(path.join(root, "package.json"), "not json");
  await assert.rejects(isMissingScript(root, "npm test"), SyntaxError);
});

test("agent test runner skips an npm command when its script is not declared", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "checks-agent-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  const { ToolExecutor } = require("../src/agent/tool-executor");
  let approvalRequests = 0;
  const executor = new ToolExecutor({ root, commandApproval: async () => { approvalRequests += 1; return true; } });

  const result = await executor.execute("run_tests", { command: "npm run check" });
  assert.equal(result.skipped, true);
  assert.equal(result.passed, null);
  assert.equal(result.exitCode, null);
  assert.match(result.output, /does not define the "check" script/);
  assert.equal(approvalRequests, 0, "a skipped command should not request permission to execute");
});

test("proposal validation checks the proposed package.json before attempting an npm command", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "checks-validation-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  const { ToolExecutor } = require("../src/agent/tool-executor");
  let approvalRequests = 0;
  const executor = new ToolExecutor({ root, commandApproval: async () => { approvalRequests += 1; return true; } });
  await executor.execute("propose_changes", {
    summary: "Change a source file for validation testing",
    changes: [{ path: "math.js", content: "function add(a, b) { return a + b; }\nmodule.exports = { add };\n" }]
  });

  const result = await executor.execute("validate_proposal", { command: "npm run check" });
  assert.equal(result.skipped, true);
  assert.equal(result.passed, null);
  assert.equal(result.workspaceCopy, true);
  assert.equal(result.realWorkspaceModified, false);
  assert.match(result.output, /does not define the "check" script/);
  assert.equal(approvalRequests, 0, "a missing script should not trigger command approval");
  await assert.rejects(fs.access(path.join(root, "math.js")), { code: "ENOENT" }, "validation must not write the real workspace");
});
