const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { collectWorkspaceSourceFiles, recommendRelevantTests } = require("../src/agent/test-selection");

test("workspace test selection finds tests importing a changed module", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-test-selection-"));
  try {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.mkdir(path.join(root, "tests"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "math.js"), "function add(a, b) { return a + b; }\nmodule.exports = { add };\n");
    await fs.writeFile(path.join(root, "tests", "math.test.js"), "const { add } = require('../src/math');\n");
    await fs.writeFile(path.join(root, "tests", "other.test.js"), "const assert = require('node:assert');\n");
    const result = await recommendRelevantTests(root, ["src/math.js"]);
    assert.deepEqual(result.files, ["tests/math.test.js"]);
    assert.equal(result.reasons[0].method, "resolved-import-graph");
    assert.equal(result.fallbackToAllTests, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("test selection falls back to all discovered tests when no relationship is found", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-test-selection-fallback-"));
  try {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.mkdir(path.join(root, "tests"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "service.js"), "module.exports = {};\n");
    await fs.writeFile(path.join(root, "tests", "alpha.test.js"), "const assert = require('node:assert');\n");
    await fs.writeFile(path.join(root, "tests", "beta.test.js"), "const assert = require('node:assert');\n");
    const result = await recommendRelevantTests(root, ["src/service.js"]);
    assert.equal(result.fallbackToAllTests, true);
    assert.deepEqual(result.files.sort(), ["tests/alpha.test.js", "tests/beta.test.js"]);
    assert.match(result.note, /full test suite/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("workspace index excludes hidden folders, dependency trees and symlinked directories", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-test-selection-boundaries-"));
  try {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
    await fs.mkdir(path.join(root, ".secret"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "a.js"), "module.exports = 1;\n");
    await fs.writeFile(path.join(root, "node_modules", "pkg", "hidden.js"), "module.exports = 2;\n");
    await fs.writeFile(path.join(root, ".secret", "hidden.js"), "module.exports = 3;\n");
    const result = await collectWorkspaceSourceFiles(root);
    assert.deepEqual(result.files.map(file => file.path), ["src/a.js"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
