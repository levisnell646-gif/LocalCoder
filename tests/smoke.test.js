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

test("dependency installation permission workflow is wired through the desktop boundary", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const preload = await fs.readFile(path.join(__dirname, "..", "src", "preload.js"), "utf8");
  const html = await fs.readFile(path.join(__dirname, "..", "src", "index.html"), "utf8");
  assert.match(main, /dependencies:install/);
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
  assert.match(html, /each run needs confirmation/);
});


test("recovery browser and restore are connected through the native confirmation boundary", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const preload = await fs.readFile(path.join(__dirname, "..", "src", "preload.js"), "utf8");
  const renderer = await fs.readFile(path.join(__dirname, "..", "src", "renderer.js"), "utf8");
  const html = await fs.readFile(path.join(__dirname, "..", "src", "index.html"), "utf8");
  assert.match(main, /recovery:list/);
  assert.match(main, /recovery:restore/);
  assert.match(main, /Restore original files/);
  assert.match(main, /!snapshot\.restorable/);
  assert.match(preload, /listRecoverySnapshots/);
  assert.match(preload, /restoreRecoverySnapshot/);
  assert.match(renderer, /refreshRecoverySnapshots/);
  assert.match(renderer, /snapshot\.restorable/);
  assert.match(html, /id="view-recovery"/);
  assert.match(html, /id="recovery-list"/);
});


test("public web research is opt-in and protected by per-URL native approval", async () => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const main = await fs.readFile(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const runtime = await fs.readFile(path.join(__dirname, "..", "src", "agent", "agent-runtime.js"), "utf8");
  const renderer = await fs.readFile(path.join(__dirname, "..", "src", "renderer.js"), "utf8");
  const html = await fs.readFile(path.join(__dirname, "..", "src", "index.html"), "utf8");
  const registry = require("../src/agent/tool-registry");
  assert.ok(registry.getTool("read_public_webpage"));
  assert.match(main, /approveAgentNetwork/);
  assert.match(main, /Fetch this page/);
  assert.match(runtime, /allowNetwork === true/);
  assert.match(runtime, /networkApproval: this.allowNetwork/);
  assert.match(renderer, /allow-agent-network/);
  assert.match(html, /Allow public web research/);
});
