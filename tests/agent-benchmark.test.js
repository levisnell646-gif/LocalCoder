const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createFixture, runFixtureTests } = require("../scripts/benchmark-agent");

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
