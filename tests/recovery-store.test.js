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
    assert.equal(manifest.version, 1);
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
      if (destination === secondPath) {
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
