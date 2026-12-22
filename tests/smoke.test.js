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
