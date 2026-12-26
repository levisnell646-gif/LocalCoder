const test = require("node:test");
const assert = require("node:assert/strict");
test("project metadata declares local desktop entry point and test command", () => {
  const pkg = require("../package.json");
  assert.equal(pkg.main, "src/main.js");
  assert.equal(pkg.scripts.test, "node --test");
  assert.ok(pkg.devDependencies.electron);
});
test("Electron entry files exist", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  for (const file of ["main.js", "preload.js", "index.html", "renderer.js", "styles.css"]) {
    await assert.doesNotReject(fs.access(path.join(__dirname, "..", "src", file)));
  }
});

test("chat form routes normal messages through the multi-step agent", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const renderer = await fs.readFile(path.join(__dirname, "..", "src", "renderer.js"), "utf8");
  const handler = renderer.match(/\$\("chat-form"\)\.addEventListener\("submit",[\s\S]*?\n\}\);/);
  assert.ok(handler, "chat form submit handler should exist");
  assert.match(handler[0], /await runAgent\(\)/);
  assert.doesNotMatch(handler[0], /requestProposal\(/);
});
test("dependency installation permission workflow is wired through the desktop boundary", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const preload = await fs.readFile(path.join(__dirname, "..", "src", "preload.js"), "utf8");
  const html = await fs.readFile(path.join(__dirname, "..", "src", "index.html"), "utf8");
  assert.match(main, /dependencies:install/);
  assert.match(main, /buildNpmSpawnSpec/);
  assert.match(main, /normalizeSpawnCwd/);
  assert.match(main, /Install project dependencies\?/);
  assert.match(preload, /installDependencies/);
  assert.match(html, /id="install-dependencies"/);
});

test("additional folder permissions are wired through native dialogs and the preload boundary", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const preload = await fs.readFile(path.join(__dirname, "..", "src", "preload.js"), "utf8");
  const renderer = await fs.readFile(path.join(__dirname, "..", "src", "renderer.js"), "utf8");
  const html = await fs.readFile(path.join(__dirname, "..", "src", "index.html"), "utf8");
  assert.match(main, /folders:add/);
  assert.match(main, /showOpenDialog/);
  assert.match(main, /Authorize an additional folder/);
  assert.match(main, /folders:revoke/);
  assert.match(preload, /listAuthorizedFolders/);
  assert.match(preload, /addAuthorizedFolder/);
  assert.match(preload, /revokeAuthorizedFolder/);
  assert.match(renderer, /renderAuthorizedFolders/);
  assert.match(html, /id="authorized-folder-list"/);
});


test("approved writes create recovery snapshots and protect LocalCoder private app data", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const engine = await fs.readFile(path.join(__dirname, "..", "src", "agent", "agent-engine.js"), "utf8");
  const renderer = await fs.readFile(path.join(__dirname, "..", "src", "renderer.js"), "utf8");
  assert.match(main, /recoveryDirectory/);
  assert.match(main, /protectedRoots/);
  assert.match(engine, /recoveryStore\.save/);
  assert.match(renderer, /Recovery snapshot saved/);
});


test("workspace selection rejects overlap with a folder grant created before selection", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  assert.match(main, /assertWorkspaceDoesNotOverlapGrants/);
});


test("project-script execution is registered and requires native command confirmation", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const html = await fs.readFile(path.join(__dirname, "..", "src", "index.html"), "utf8");
  const registry = require("../src/agent/tool-registry");
  assert.ok(registry.getTool("run_project_script"));
  assert.match(main, /approveAgentCommand/);
  assert.match(main, /Run this command/);
  assert.match(html, /Autonomous mode/);
  assert.match(html, /id="autonomous-mode"/);
  assert.match(main, /autonomous: payload.autonomous === true/);
});

test("Autonomous mode is off by default", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const html = await fs.readFile(path.join(__dirname, "..", "src", "index.html"), "utf8");
  assert.match(html, /<input id="autonomous-mode" type="checkbox"(?![^>]*\bchecked\b)[^>]*>/);
});

test("Electron disables hardware acceleration before app readiness", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const disableIndex = main.indexOf("app.disableHardwareAcceleration()");
  const readyIndex = main.indexOf("app.whenReady()");
  assert.ok(disableIndex >= 0, "hardware acceleration fallback must be configured");
  assert.ok(readyIndex > disableIndex, "hardware acceleration must be disabled before app readiness");
});

test("Workspace picker uses a detached native dialog", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  assert.match(main, /dialog\.showOpenDialog\(\{ properties: \["openDirectory", "createDirectory"\] \}\)/);
  assert.doesNotMatch(main, /dialog\.showOpenDialog\(mainWindow, \{ properties: \["openDirectory", "createDirectory"\] \}\)/);
});

test("Electron workspace simulation requires an explicit E2E flag and still enforces workspace restrictions", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const start = main.indexOf('ipcMain.handle("workspace:choose"');
  const end = main.indexOf('ipcMain.handle("workspace:list"', start);
  const handler = main.slice(start, end);
  assert.match(handler, /process\.env\.LOCALCODER_E2E === "1"/);
  assert.match(handler, /process\.env\.LOCALCODER_E2E_WORKSPACES/);
  assert.match(handler, /e2eWorkspace === "__LOCALCODER_E2E_NATIVE_DIALOG__"/);
  assert.match(handler, /e2eWorkspace && !useNativePicker && process\.env\.LOCALCODER_E2E === "1"/);
  assert.match(handler, /if \(useNativePicker\) logWorkspaceDiagnostic/);
  assert.match(handler, /await fs\.realpath\(e2eWorkspace\)/);
  assert.match(handler, /pathsOverlap\(selectedRoot, privateRoot\)/);
  assert.match(handler, /assertWorkspaceDoesNotOverlapGrants\(selectedRoot, await folderPermissions\.list\(\)\)/);
  assert.match(handler, /await dialog\.showOpenDialog/);
});

test("native picker default path is available only to the explicit E2E harness", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const source = await fs.readFile(path.join(__dirname, "..", "src", "native-picker.js"), "utf8");
  assert.match(source, /process\.env\.LOCALCODER_E2E === "1"/);
  assert.match(source, /path\.isAbsolute\(process\.env\.LOCALCODER_E2E_NATIVE_PICK_PATH\)/);
  assert.match(source, /defaultPath: testPickPath/);
  assert.match(source, /dialog\.showOpenDialog\(\{ properties: \["openDirectory", "createDirectory"\]/);
});

test("Workspace selection performs only essential tree loading", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const renderer = await fs.readFile(path.join(__dirname, "..", "src", "renderer.js"), "utf8");
  const start = renderer.indexOf("async function openWorkspace()");
  const end = renderer.indexOf("async function renderTree(", start);
  assert.ok(start >= 0 && end > start, "workspace initialization function must exist");
  const body = renderer.slice(start, end);
  assert.equal(body.includes('await renderTree(".")'), true);
  assert.equal(body.includes("refreshResumableTasks(") || body.includes("refreshAuthorizedFolders(") || body.includes("refreshRecoverySnapshots(") || body.includes("setTimeout("), false);
  assert.match(body, /Load saved tasks/);
});

test("Workspace startup defers saved-task IPC until the Resume button is used", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const renderer = await fs.readFile(path.join(__dirname, "..", "src", "renderer.js"), "utf8");
  const start = renderer.indexOf("async function openWorkspace()");
  const end = renderer.indexOf("async function renderTree(", start);
  assert.ok(start >= 0 && end > start);
  const open = renderer.slice(start, end);
  assert.doesNotMatch(open, /refreshResumableTasks\(|refreshAuthorizedFolders\(|refreshRecoverySnapshots\(/);
  assert.match(open, /Load saved tasks/);
  assert.match(renderer, /const loaded = await refreshResumableTasks\(\)/);
  assert.ok(renderer.indexOf("const loaded = await refreshResumableTasks()") < renderer.indexOf("await resumeAgent();"));
});

test("workspace selection is single-flight and clears the prior workspace task and file view", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const renderer = await fs.readFile(path.join(__dirname, "..", "src", "renderer.js"), "utf8");
  const start = renderer.indexOf("async function openWorkspace()");
  const end = renderer.indexOf("async function renderTree(", start);
  assert.ok(start >= 0 && end > start);
  const open = renderer.slice(start, end);
  assert.match(open, /if \(workspaceSelectionInProgress\) return/);
  assert.match(open, /workspaceSelectionInProgress = true/);
  assert.match(open, /finally \{[\s\S]*workspaceSelectionInProgress = false/);
  assert.match(open, /resumableTaskId = null/);
  assert.match(open, /\$\("file-view"\)\.hidden = true/);
});
