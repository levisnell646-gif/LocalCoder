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
