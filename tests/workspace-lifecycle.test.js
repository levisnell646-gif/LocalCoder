const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");

async function createWorkspaceHarness(chooseWorkspace) {
  const source = await fs.readFile(path.join(__dirname, "..", "src", "renderer.js"), "utf8");
  const start = source.indexOf("async function openWorkspace()");
  const end = source.indexOf("async function renderTree(", start);
  assert.ok(start >= 0 && end > start, "openWorkspace function should be present");

  const elements = new Map();
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, { disabled: false, hidden: false, textContent: "" });
    return elements.get(id);
  };
  const treeLoads = [];
  const context = {
    console: { info() {}, error() {} },
    alert: message => { throw new Error("Unexpected renderer alert: " + message); },
    document: { getElementById },
    $: getElementById,
    window: { localcoder: { chooseWorkspace } },
    renderTree: async path => { treeLoads.push(path); },
    resumableTaskId: "task-from-previous-workspace"
  };
  vm.runInNewContext(
    "let resumableTaskId = 'task-from-previous-workspace'; let workspaceSelectionInProgress = false;\n" +
    source.slice(start, end) + "\nglobalThis.openWorkspace = openWorkspace; globalThis.getResumableTaskId = () => resumableTaskId;",
    context,
    { filename: "renderer-openWorkspace.js", timeout: 1000 }
  );
  return { context, elements, treeLoads };
}

test("workspace picker ignores overlapping clicks while initialization is pending", async () => {
  let chooseCalls = 0;
  let releasePicker;
  const picker = new Promise(resolve => { releasePicker = resolve; });
  const harness = await createWorkspaceHarness(() => { chooseCalls += 1; return picker; });

  const first = harness.context.openWorkspace();
  const second = harness.context.openWorkspace();
  assert.equal(chooseCalls, 1);
  assert.equal(harness.elements.get("choose-workspace").disabled, true);
  releasePicker({ name: "new-project" });
  await Promise.all([first, second]);

  assert.deepEqual(harness.treeLoads, ["."]);
  assert.equal(harness.context.getResumableTaskId(), null);
  assert.equal(harness.elements.get("file-view").hidden, true);
  assert.equal(harness.elements.get("choose-workspace").disabled, false);
  assert.equal(harness.elements.get("welcome-open").disabled, false);
});

test("cancelling workspace selection leaves the existing workspace state intact and unlocks the picker", async () => {
  const harness = await createWorkspaceHarness(async () => null);
  await harness.context.openWorkspace();

  assert.equal(harness.context.getResumableTaskId(), "task-from-previous-workspace");
  assert.deepEqual(harness.treeLoads, []);
  assert.equal(harness.elements.get("choose-workspace").disabled, false);
  assert.equal(harness.elements.get("welcome-open").disabled, false);
});
