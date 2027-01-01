const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { ToolExecutor } = require("../src/agent/tool-executor");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(__dirname, ".delta-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "value.txt"), "old");
  return new ToolExecutor({ root, autonomous: true });
}
const original = { path: "value.txt", content: "old" };
const propose = (agent, ...changes) => agent.execute("propose_changes", { summary: "update", changes });
const edit = (agent, replace) => agent.execute("propose_edits", {
  summary: "change value", changes: [{ path: original.path, edits: [{ find: "old", replace }] }]
});

test("unchanged autonomous proposal receives feedback before staging a real edit", async t => {
  const agent = await fixture(t);
  await assert.rejects(propose(agent, original), /No changes staged.*value.txt/);
  assert.equal(agent.proposal, null);
  await edit(agent, "new");
  assert.equal(agent.proposal.changes[0].content, "new");
  assert.equal(await fs.readFile(path.join(agent.root, original.path), "utf8"), "old");
});

test("unchanged targeted edit gets only one recovery hint per executor", async t => {
  const agent = await fixture(t);
  await assert.rejects(edit(agent, "old"), /No changes staged/);
  await edit(agent, "old");
  assert.equal(agent.noChangeFeedbackSent, true);
});

test("mixed proposals and manual review keep normal staging behavior", async t => {
  const agent = await fixture(t);
  await propose(agent, original, { path: "fresh.txt", content: "new" });
  assert.equal(agent.proposal.changes.length, 2);
  const manual = new ToolExecutor({ root: agent.root });
  await propose(manual, original);
  assert.equal(manual.proposal.changes.length, 1);
});

test("runtime recovers from an identical first proposal and verifies the corrected implementation", async () => {
  const { TASKS, runTask } = require("../scripts/benchmark-suite");
  const base = TASKS.find(item => item.id === "bugfix-clamp-range");
  const unchanged = [{ path: "range.js", content: base.fixture["range.js"] }];
  const task = { ...base, mock: { attempts: [unchanged, base.mock.changes] } };
  const result = await runTask(task, { mode: "mock", timeoutMs: 15000 });
  assert.equal(result.stages[0].testsUnchanged, true);
  assert.equal(result.stages[0].verification.passed, true);
  assert.equal(result.everyStageRanTests, true);
  assert.equal(result.requestCount, 2);
});
