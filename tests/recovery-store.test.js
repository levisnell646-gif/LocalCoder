const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { RecoveryStore } = require("../src/permissions/recovery-store");
const { AgentEngine } = require("../src/agent/agent-engine");

test("recovery snapshots store original bytes and describe files that did not exist", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-recovery-store-"));
  const recoveryRoot = path.join(base, "recovery");
  const original = Buffer.from([0, 1, 2, 255, 10]);
  try {
    const store = new RecoveryStore(recoveryRoot);
    const snapshot = await store.save({
      workspaceRoot: path.join(base, "workspace"),
      files: [
        { path: "existing.bin", displayPath: "existing.bin", originalContent: original, originalHash: crypto.createHash("sha256").update(original).digest("hex") },
        { path: "new.js", displayPath: "new.js", originalContent: null, originalHash: null }
      ]
    });
    const manifest = JSON.parse(await fs.readFile(path.join(snapshot.directory, "manifest.json"), "utf8"));
    assert.equal(manifest.version, 2);
    assert.equal(manifest.id, snapshot.id);
    assert.equal(manifest.files.length, 2);
    assert.equal(manifest.files[0].existedBefore, true);
    assert.deepEqual(await fs.readFile(path.join(snapshot.directory, manifest.files[0].backupFile)), original);
    assert.equal(manifest.files[1].existedBefore, false);
    assert.equal(manifest.files[1].backupFile, null);
    assert.equal(typeof store.remove, "undefined");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("approved proposal application creates recovery snapshot before changing workspace files", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-recovery-apply-"));
  const workspace = path.join(base, "workspace");
  const recoveryRoot = path.join(base, "app-data", "recovery");
  await fs.mkdir(workspace, { recursive: true });
  const existingPath = path.join(workspace, "existing.txt");
  await fs.writeFile(existingPath, "before");
  const original = Buffer.from("before");
  const engine = new AgentEngine({ recoveryDirectory: recoveryRoot });
  const token = "recovery-apply-test";
  engine.pending.set(token, {
    root: workspace,
    expiresAt: Date.now() + 60000,
    snapshots: [
      { path: "existing.txt", displayPath: "existing.txt", content: "after", originalHash: crypto.createHash("sha256").update(original).digest("hex"), originalContent: original },
      { path: "new.txt", displayPath: "new.txt", content: "new file", originalHash: null, originalContent: null }
    ]
  });
  try {
    const result = await engine.apply(token);
    assert.equal(await fs.readFile(existingPath, "utf8"), "after");
    assert.equal(await fs.readFile(path.join(workspace, "new.txt"), "utf8"), "new file");
    assert.ok(result.recoverySnapshot.id);
    const manifest = JSON.parse(await fs.readFile(path.join(result.recoverySnapshot.directory, "manifest.json"), "utf8"));
    assert.equal(manifest.files[0].existedBefore, true);
    assert.equal(await fs.readFile(path.join(result.recoverySnapshot.directory, manifest.files[0].backupFile), "utf8"), "before");
    assert.equal(manifest.files[1].existedBefore, false);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("proposal application stops before writes when recovery snapshot creation fails", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-recovery-failure-"));
  const workspace = path.join(base, "workspace");
  await fs.mkdir(workspace, { recursive: true });
  const target = path.join(workspace, "keep.txt");
  await fs.writeFile(target, "unchanged");
  const blocker = path.join(base, "not-a-directory");
  await fs.writeFile(blocker, "block");
  const original = Buffer.from("unchanged");
  const engine = new AgentEngine({ recoveryDirectory: path.join(blocker, "recovery") });
  const token = "recovery-failure-test";
  engine.pending.set(token, {
    root: workspace,
    expiresAt: Date.now() + 60000,
    snapshots: [{ path: "keep.txt", displayPath: "keep.txt", content: "must-not-write", originalHash: crypto.createHash("sha256").update(original).digest("hex"), originalContent: original }]
  });
  try {
    await assert.rejects(engine.apply(token), /recovery snapshot/);
    assert.equal(await fs.readFile(target, "utf8"), "unchanged");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});


test("a failed multi-file apply rolls back files already written", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-recovery-rollback-"));
  const workspace = path.join(base, "workspace");
  await fs.mkdir(workspace, { recursive: true });
  const firstPath = path.join(workspace, "first.txt");
  const secondPath = path.join(workspace, "second.txt");
  await fs.writeFile(firstPath, "first-before");
  await fs.writeFile(secondPath, "second-before");
  const firstOriginal = Buffer.from("first-before");
  const secondOriginal = Buffer.from("second-before");
  const engine = new AgentEngine({ recoveryDirectory: path.join(base, "app-data", "recovery") });
  const token = "recovery-rollback-test";
  engine.pending.set(token, {
    root: workspace,
    expiresAt: Date.now() + 60000,
    snapshots: [
      { path: "first.txt", displayPath: "first.txt", content: "first-after", originalHash: crypto.createHash("sha256").update(firstOriginal).digest("hex"), originalContent: firstOriginal },
      { path: "second.txt", displayPath: "second.txt", content: "second-after", originalHash: crypto.createHash("sha256").update(secondOriginal).digest("hex"), originalContent: secondOriginal }
    ]
  });

  const originalRename = fs.rename;
  try {
    fs.rename = async (source, destination) => {
      if (path.basename(destination).toLowerCase() === "second.txt") {
        const error = new Error("simulated second-file write failure");
        error.code = "EIO";
        throw error;
      }
      return originalRename(source, destination);
    };
    await assert.rejects(engine.apply(token), /Previously completed writes were rolled back/);
    assert.equal(await fs.readFile(firstPath, "utf8"), "first-before");
    assert.equal(await fs.readFile(secondPath, "utf8"), "second-before");
    assert.ok(await fs.readdir(path.join(base, "app-data", "recovery")));
  } finally {
    fs.rename = originalRename;
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("recovery restore restores originals and removes files created by the proposal", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-restore-"));
  const workspace = path.join(base, "workspace");
  const store = new RecoveryStore(path.join(base, "recovery"));
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(workspace, "existing.txt"), "after");
  await fs.writeFile(path.join(workspace, "new.txt"), "new file");
  try {
    const snapshot = await store.save({ workspaceRoot: workspace, files: [
      { path: "existing.txt", content: "after", originalContent: Buffer.from("before") },
      { path: "new.txt", content: "new file", originalContent: null }
    ] });
    const restored = await store.restore(snapshot.id, { workspaceRoot: workspace });
    assert.deepEqual(restored.restored, ["existing.txt", "new.txt"]);
    assert.equal(await fs.readFile(path.join(workspace, "existing.txt"), "utf8"), "before");
    await assert.rejects(fs.access(path.join(workspace, "new.txt")));
    const repeated = await store.restore(snapshot.id, { workspaceRoot: workspace });
    assert.equal(repeated.restored.length, 0);
    assert.equal(repeated.alreadyRestored, 2);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("recovery restore refuses all changes if any target was edited after the snapshot", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-restore-conflict-"));
  const workspace = path.join(base, "workspace");
  const store = new RecoveryStore(path.join(base, "recovery"));
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(workspace, "one.txt"), "after-one");
  await fs.writeFile(path.join(workspace, "two.txt"), "user-edit");
  try {
    const snapshot = await store.save({ workspaceRoot: workspace, files: [
      { path: "one.txt", content: "after-one", originalContent: Buffer.from("before-one") },
      { path: "two.txt", content: "after-two", originalContent: Buffer.from("before-two") }
    ] });
    await assert.rejects(store.restore(snapshot.id, { workspaceRoot: workspace }), /changed after the snapshot/);
    assert.equal(await fs.readFile(path.join(workspace, "one.txt"), "utf8"), "after-one");
    assert.equal(await fs.readFile(path.join(workspace, "two.txt"), "utf8"), "user-edit");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("recovery restore is bound to the original workspace", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-restore-root-"));
  const workspace = path.join(base, "workspace"), other = path.join(base, "other");
  await fs.mkdir(workspace, { recursive: true }); await fs.mkdir(other, { recursive: true });
  try {
    const store = new RecoveryStore(path.join(base, "recovery"));
    const snapshot = await store.save({ workspaceRoot: workspace, files: [{ path: "new.txt", content: "after", originalContent: null }] });
    await assert.rejects(store.restore(snapshot.id, { workspaceRoot: other }), /different workspace/);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});


test("recovery snapshot lists are scoped to the selected workspace and mark legacy snapshots unavailable", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-recovery-list-"));
  const workspace = path.join(base, "workspace"), other = path.join(base, "other");
  await fs.mkdir(workspace, { recursive: true }); await fs.mkdir(other, { recursive: true });
  const store = new RecoveryStore(path.join(base, "recovery"));
  try {
    const snapshot = await store.save({ workspaceRoot: workspace, files: [
      { path: "file.txt", content: "after", originalContent: Buffer.from("before") }
    ] });
    const listed = await store.list({ workspaceRoot: workspace });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, snapshot.id);
    assert.equal(listed[0].restorable, true);
    assert.deepEqual(await store.list({ workspaceRoot: other }), []);

    const manifestPath = path.join(snapshot.directory, "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    manifest.version = 1;
    for (const item of manifest.files) delete item.appliedHash;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const legacy = await store.list({ workspaceRoot: workspace });
    assert.equal(legacy[0].restorable, false);
    assert.match(legacy[0].reason, /integrity metadata/);
    await assert.rejects(store.restore(snapshot.id, { workspaceRoot: workspace }), /integrity data/);
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("recovery restore requires the original external-folder grant to remain authorized", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-recovery-grant-"));
  const workspace = path.join(base, "workspace"), external = path.join(base, "external");
  await fs.mkdir(workspace, { recursive: true }); await fs.mkdir(external, { recursive: true });
  await fs.writeFile(path.join(external, "file.txt"), "after");
  const store = new RecoveryStore(path.join(base, "recovery"));
  try {
    const snapshot = await store.save({ workspaceRoot: workspace, files: [
      { path: "file.txt", targetRoot: external, grantId: "grant-1", content: "after", originalContent: Buffer.from("before") }
    ] });
    await assert.rejects(store.restore(snapshot.id, { workspaceRoot: workspace, authorizedRoots: [] }), /Re-authorize this folder/);
    const result = await store.restore(snapshot.id, { workspaceRoot: workspace, authorizedRoots: [{ id: "grant-1", path: external }] });
    assert.deepEqual(result.restored, ["file.txt"]);
    assert.equal(await fs.readFile(path.join(external, "file.txt"), "utf8"), "before");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test("recovery restore refuses a tampered backup before changing target files", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-recovery-tamper-"));
  const workspace = path.join(base, "workspace");
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(workspace, "file.txt"), "after");
  const store = new RecoveryStore(path.join(base, "recovery"));
  try {
    const snapshot = await store.save({ workspaceRoot: workspace, files: [
      { path: "file.txt", content: "after", originalContent: Buffer.from("before") }
    ] });
    await fs.writeFile(path.join(snapshot.directory, "originals", "0001.bin"), "tampered");
    await assert.rejects(store.restore(snapshot.id, { workspaceRoot: workspace }), /integrity check failed/);
    assert.equal(await fs.readFile(path.join(workspace, "file.txt"), "utf8"), "after");
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});
