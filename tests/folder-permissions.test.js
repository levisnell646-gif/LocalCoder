const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { FolderPermissionStore, resolveAccessiblePath, pathsOverlap } = require("../src/permissions/folder-permissions");
const { ToolExecutor } = require("../src/agent/tool-executor");

test("folder permissions persist, list and revoke explicit grants", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-permissions-"));
  const workspace = path.join(base, "workspace");
  const external = path.join(base, "external");
  const settings = path.join(base, "settings", "folders.json");
  await fs.mkdir(workspace);
  await fs.mkdir(external);
  try {
    const store = new FolderPermissionStore(settings);
    const first = await store.add(external, workspace);
    assert.equal(first.length, 1);
    assert.equal(first[0].name, "external");
    assert.ok(first[0].id);
    const reloaded = await new FolderPermissionStore(settings).list();
    assert.deepEqual(reloaded.map(item => item.id), [first[0].id]);
    await assert.rejects(store.add(external, workspace), /overlaps an already authorized folder/);
    const revoked = await store.revoke(first[0].id);
    assert.deepEqual(revoked, []);
    assert.deepEqual(await store.list(), []);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("folder permissions reject overlapping roots including the selected workspace", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-overlap-"));
  const workspace = path.join(base, "workspace");
  const child = path.join(workspace, "child");
  await fs.mkdir(child, { recursive: true });
  try {
    const store = new FolderPermissionStore(path.join(base, "settings.json"));
    assert.equal(pathsOverlap(workspace, child), true);
    await assert.rejects(store.add(child, workspace), /overlaps the selected workspace/);
    await assert.rejects(store.add(base, workspace), /overlaps the selected workspace/);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("external paths require an explicit grant alias and remain inside the granted root", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-alias-"));
  const workspace = path.join(base, "workspace");
  const external = path.join(base, "external");
  await fs.mkdir(workspace);
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, "hello.js"), "module.exports = 1;");
  const grants = [{ id: "folder-123", path: external, name: "external" }];
  try {
    const target = await resolveAccessiblePath(workspace, "@external/folder-123/hello.js", grants);
    assert.equal(target.root, await fs.realpath(external));
    assert.equal(target.displayPath, "@external/folder-123/hello.js");
    await assert.rejects(resolveAccessiblePath(workspace, "@external/unknown/hello.js", grants), /not currently authorized/);
    await assert.rejects(resolveAccessiblePath(workspace, "@external/folder-123/../workspace/secret.txt", grants), /traversal|empty path segments/);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("agent can list, read and search explicitly authorized folders by alias", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-external-tools-"));
  const workspace = path.join(base, "workspace");
  const external = path.join(base, "external");
  await fs.mkdir(workspace);
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, "helper.js"), "function externalHelper() { return 'authorized'; }");
  try {
    const executor = new ToolExecutor({ root: workspace, authorizedRoots: [{ id: "allowed", path: external, name: "external" }] });
    const listed = await executor.execute("list_files", { path: "@external/allowed" });
    assert.ok(listed.some(entry => entry.name === "helper.js"));
    const read = await executor.execute("read_file", { path: "@external/allowed/helper.js" });
    assert.match(read.content, /authorized/);
    assert.equal(read.path, "@external/allowed/helper.js");
    const search = await executor.execute("search_files", { path: "@external/allowed", query: "externalHelper" });
    assert.equal(search.matches[0].path, "@external/allowed/helper.js");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("permission provider is consulted again for each external read after revocation", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-live-revoke-"));
  const workspace = path.join(base, "workspace");
  const external = path.join(base, "external");
  await fs.mkdir(workspace);
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, "sample.txt"), "this is a permission test");
  let grants = [{ id: "live", path: external, name: "external" }];
  try {
    const executor = new ToolExecutor({ root: workspace, authorizedRootsProvider: async () => grants });
    const allowed = await executor.execute("read_file", { path: "@external/live/sample.txt" });
    assert.match(allowed.content, /permission test/);
    grants = [];
    await assert.rejects(executor.execute("read_file", { path: "@external/live/sample.txt" }), /not currently authorized/);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("external-folder proposals require approval and are blocked after revocation", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-external-proposal-"));
  const workspace = path.join(base, "workspace");
  const external = path.join(base, "external");
  await fs.mkdir(workspace);
  await fs.mkdir(external);
  const grants = [{ id: "grant-test", name: "external", path: external }];
  try {
    const { AgentEngine } = require("../src/agent/agent-engine");
    const { AgentRuntime } = require("../src/agent/agent-runtime");
    const engine = new AgentEngine();
    const runtime = new AgentRuntime({ root: workspace, modelAdapter: {}, proposalEngine: engine, authorizedRoots: grants });
    const executor = new ToolExecutor({ root: workspace, authorizedRoots: grants });
    await executor.execute("propose_changes", {
      summary: "Create external helper",
      changes: [{ path: "@external/grant-test/src/helper.js", content: "module.exports = 42;" }]
    });
    const staged = await runtime.stageProposal(executor.proposal, [{ title: "Create helper" }]);
    await assert.rejects(fs.access(path.join(external, "src", "helper.js")));
    await assert.rejects(engine.apply(staged.token, []), /revoked/);
    const executor2 = new ToolExecutor({ root: workspace, authorizedRoots: grants });
    await executor2.execute("propose_changes", {
      summary: "Create external helper",
      changes: [{ path: "@external/grant-test/src/helper.js", content: "module.exports = 42;" }]
    });
    const staged2 = await runtime.stageProposal(executor2.proposal, [{ title: "Create helper" }]);
    const applied = await engine.apply(staged2.token, grants);
    assert.deepEqual(applied.applied, ["@external/grant-test/src/helper.js"]);
    assert.equal(await fs.readFile(path.join(external, "src", "helper.js"), "utf8"), "module.exports = 42;");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("agent can discover authorized-folder aliases and cannot propose replacing the folder root", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-folder-discovery-"));
  const workspace = path.join(base, "workspace");
  const external = path.join(base, "external");
  await fs.mkdir(workspace);
  await fs.mkdir(external);
  const grants = [{ id: "discover", path: external, name: "external" }];
  try {
    const executor = new ToolExecutor({ root: workspace, authorizedRoots: grants });
    const available = await executor.execute("list_authorized_folders", {});
    assert.deepEqual(available, [{ id: "discover", name: "external", alias: "@external/discover", access: "read; proposed edits require approval" }]);
    await assert.rejects(executor.execute("propose_changes", {
      summary: "Unsafe folder-root proposal",
      changes: [{ path: "@external/discover", content: "not a file path" }]
    }), /folder root is not a file/);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});


test("folder permission store blocks private app data and filters previously saved grants", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-protected-data-"));
  const workspace = path.join(base, "workspace");
  const protectedRoot = path.join(base, "localcoder-data");
  const nested = path.join(protectedRoot, "tasks");
  await fs.mkdir(workspace);
  await fs.mkdir(nested, { recursive: true });
  try {
    const settings = path.join(base, "settings.json");
    await fs.writeFile(settings, JSON.stringify({
      version: 1,
      folders: [{ id: "legacy-private", path: nested, name: "tasks", addedAt: new Date().toISOString() }]
    }));
    const store = new FolderPermissionStore(settings, { protectedRoots: [protectedRoot] });
    assert.deepEqual(await store.list(), []);
    await assert.rejects(store.add(nested, workspace), /private application data/);
    await assert.rejects(store.add(base, workspace), /private application data/);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("protected app-data paths are canonicalized even before the protected directory exists", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-protected-canonical-"));
  const workspace = path.join(base, "workspace");
  const protectedRoot = path.join(base, "app-data-not-created-yet");
  const candidate = path.join(protectedRoot, "tasks");
  await fs.mkdir(workspace);
  await fs.mkdir(candidate, { recursive: true });
  try {
    const store = new FolderPermissionStore(path.join(base, "settings.json"), { protectedRoots: [protectedRoot] });
    await assert.rejects(store.add(candidate, workspace), /private application data/);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});


test("a workspace cannot overlap a folder that was authorized before workspace selection", () => {
  const { assertWorkspaceDoesNotOverlapGrants } = require("../src/permissions/folder-permissions");
  assert.throws(() => assertWorkspaceDoesNotOverlapGrants("/projects/shared", [
    { id: "grant", path: "/projects/shared/external" }
  ]), /overlaps an already authorized folder/);
  assert.throws(() => assertWorkspaceDoesNotOverlapGrants("/projects", [
    { id: "grant", path: "/projects/shared" }
  ]), /overlaps an already authorized folder/);
  assert.equal(assertWorkspaceDoesNotOverlapGrants("/projects/current", [
    { id: "grant", path: "/other/location" }
  ]), true);
});
