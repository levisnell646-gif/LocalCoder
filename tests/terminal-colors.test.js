const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { runFixedCommand } = require("../src/agent/tool-executor");

test("terminal colors do not hide evidence or turn failed commands into passes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-colors-"));
  try {
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({
      name: "color-fixture", private: true, scripts: { test: "node report.cjs" }
    }));
    for (const code of [0, 1]) {
      await fs.writeFile(path.join(root, "report.cjs"),
        "console.log('\\x1b[32m\\u2714 example\\x1b[39m'); process.exitCode = " + code);
      const result = await runFixedCommand(root, "npm test");
      assert.match(result.output, /^\u2714 example\r?$/m);
      assert.equal(result.exitCode, code);
      assert.equal(result.passed, code === 0);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
