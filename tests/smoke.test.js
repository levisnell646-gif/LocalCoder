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