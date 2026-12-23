const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createFixture, runFixtureTests, hasPassingDisposableValidation } = require("../scripts/benchmark-agent");

test("benchmark fixture fails before a code fix and passes after the multiply fix", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-benchmark-test-"));
  try {
    await createFixture(root);
    const before = runFixtureTests(root);
    assert.notEqual(before.code, 0);
    await fs.writeFile(path.join(root, "src", "math.js"),
      "function multiply(a, b) { return a * b; }\nmodule.exports = { multiply };\n");
    const after = runFixtureTests(root);
    assert.equal(after.code, 0, after.output);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});


test("benchmark accepts the actual fixed-command pass result shape and rejects incomplete evidence", () => {
  assert.equal(hasPassingDisposableValidation([
    { command: "npm test", exitCode: 0, passed: true, workspaceCopy: true }
  ]), true);
  assert.equal(hasPassingDisposableValidation([
    { command: "npm test", exitCode: 1, passed: false, workspaceCopy: true }
  ]), false);
  assert.equal(hasPassingDisposableValidation([
    { command: "npm test", exitCode: 0, passed: true, workspaceCopy: false }
  ]), false);
  assert.equal(hasPassingDisposableValidation([
    { command: "npm run check", exitCode: 0, passed: true, workspaceCopy: true }
  ]), false);
});
