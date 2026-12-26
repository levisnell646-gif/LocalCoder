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
        { path: "existing.bin", displayPath: "existing.bin", originalContent: original, originalHash: crypto.createHash("sha256").update(original).digest("hex"), content: "replacement" },
        { path: "new.js", displayPath: "new.js", originalContent: null, originalHash: null }
      ]
    });
    const manifest = JSON.parse(await fs.readFile(path.join(snapshot.directory, "manifest.json"), "utf8"));
    assert.equal(manifest.version, 2);
    assert.match(manifest.files[0].appliedHash, /^[a-f0-9]{64}$/);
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


test("recovery restores original workspace contents and can reverse the restore", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-recovery-restore-"));
  const workspace = path.join(base, "workspace");
  const recoveryRoot = path.join(base, "recovery");
  await fs.mkdir(workspace, { recursive: true });
  const existingPath = path.join(workspace, "existing.txt");
  const createdPath = path.join(workspace, "created.txt");
  const original = Buffer.from("original contents");
  const applied = Buffer.from("updated contents");
  const created = Buffer.from("new file contents");
  const digest = value => crypto.createHash("sha256").update(value).digest("hex");

  try {
    await fs.writeFile(existingPath, applied);
    await fs.writeFile(createdPath, created);

    const store = new RecoveryStore(recoveryRoot);
    const snapshot = await store.save({
      workspaceRoot: workspace,
      files: [
        {
          path: "existing.txt",
          displayPath: "existing.txt",
          targetRoot: workspace,
          originalContent: original,
          originalHash: digest(original),
          content: applied
        },
        {
          path: "created.txt",
          displayPath: "created.txt",
          targetRoot: workspace,
          originalContent: null,
          originalHash: null,
          content: created
        }
      ]
    });

    const available = await store.list(workspace);
    assert.equal(available.find(item => item.id === snapshot.id)?.restorable, true);

    const restored = await store.restore(snapshot.id, workspace);
    assert.deepEqual(restored.restored, ["existing.txt", "created.txt"]);
    assert.deepEqual(await fs.readFile(existingPath), original);
    await assert.rejects(fs.access(createdPath), { code: "ENOENT" });
    assert.ok(restored.inverseSnapshotId);

    await store.restore(restored.inverseSnapshotId, workspace);
    assert.deepEqual(await fs.readFile(existingPath), applied);
    assert.deepEqual(await fs.readFile(createdPath), created);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
