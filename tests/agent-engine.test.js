const test = require("node:test");
const assert = require("node:assert/strict");
const { validateRelativePath, validateProposal, extractJson, buildPrompt } = require("../src/agent/agent-engine");

test("accepts normal relative workspace paths", () => {
  assert.equal(validateRelativePath("src/utils/file.js"), require("node:path").join("src", "utils", "file.js"));
});

test("rejects traversal, absolute, hidden, and malformed paths", () => {
  for (const value of ["../outside.js", "src/../../outside.js", "/tmp/file.js", "C:\\secret.txt", ".env", "src//file.js", ""]) {
    assert.throws(() => validateRelativePath(value));
  }
});

test("extracts JSON from a fenced response", () => {
  assert.deepEqual(extractJson('```json\n{"ok":true}\n```'), { ok: true });
});

test("validates complete proposed file contents and rejects duplicates", () => {
  const valid = validateProposal(JSON.stringify({ summary: "Add a helper", plan: ["Create helper"], changes: [{ path: "src/helper.js", content: "module.exports = 1;\n" }] }));
  assert.equal(valid.changes.length, 1);
  assert.throws(() => validateProposal(JSON.stringify({ summary: "bad", plan: [], changes: [{ path: "a.js", content: "" }, { path: "a.js", content: "" }] })));
});

test("builds a prompt that includes task and workspace context", () => {
  const prompt = buildPrompt("Fix the parser", [{ path: "src/parser.js", content: "module.exports = {};" }]);
  assert.match(prompt, /Fix the parser/);
  assert.match(prompt, /src\/parser\.js/);
  assert.match(prompt, /COMPLETE replacement file content/);
});

test("agent applies an approved proposal only if the original file is unchanged", async () => {
  const fs = require("node:fs/promises");
  const os = require("node:os");
  const path = require("node:path");
  const crypto = require("node:crypto");
  const { AgentEngine } = require("../src/agent/agent-engine");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-agent-"));
  try {
    await fs.writeFile(path.join(root, "target.js"), "before", "utf8");
    const engine = new AgentEngine();
    engine.pending.set("approved-token", {
      root, expiresAt: Date.now() + 60000,
      snapshots: [{ path: "target.js", content: "after", originalHash: crypto.createHash("sha256").update("before").digest("hex") }]
    });
    const result = await engine.apply("approved-token");
    assert.deepEqual(result.applied, ["target.js"]);
    assert.equal(await fs.readFile(path.join(root, "target.js"), "utf8"), "after");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("agent refuses to apply a proposal when a file changed after review", async () => {
  const fs = require("node:fs/promises");
  const os = require("node:os");
  const path = require("node:path");
  const crypto = require("node:crypto");
  const { AgentEngine } = require("../src/agent/agent-engine");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-agent-stale-"));
  try {
    await fs.writeFile(path.join(root, "target.js"), "user edit", "utf8");
    const engine = new AgentEngine();
    engine.pending.set("stale-token", {
      root, expiresAt: Date.now() + 60000,
      snapshots: [{ path: "target.js", content: "model edit", originalHash: crypto.createHash("sha256").update("old contents").digest("hex") }]
    });
    await assert.rejects(engine.apply("stale-token"), /File changed since proposal was generated/);
    assert.equal(await fs.readFile(path.join(root, "target.js"), "utf8"), "user edit");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
