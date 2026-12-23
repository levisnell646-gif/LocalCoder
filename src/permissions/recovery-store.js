const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_BACKUP_BYTES = 120_000;
const ID_PATTERN = /^[a-z0-9-]{1,100}$/i;
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

function safeRelative(value) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || path.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) throw new Error("Recovery snapshot contains an invalid relative path.");
  const parts = value.replace(/\\/g, "/").split("/");
  if (parts.some(part => !part || part === "." || part === ".." || (part.startsWith(".") && part !== ".well-known"))) throw new Error("Recovery snapshot contains an unsafe relative path.");
  return parts.join(path.sep);
}
function sameCanonicalPath(left, right) {
  const a = path.resolve(left), b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function assertInside(root, target) {
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Recovery target is outside its authorized folder.");
}
async function assertParentInside(root, target) {
  const realRoot = await fs.realpath(root);
  let cursor = path.dirname(target);
  while (true) {
    try {
      const ancestor = await fs.realpath(cursor);
      const relative = path.relative(realRoot, ancestor);
      if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Recovery destination parent escapes its authorized folder.");
      return;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      const parent = path.dirname(cursor);
      if (parent === cursor) throw error;
      cursor = parent;
    }
  }
}
async function ensureParentInside(root, target) {
  await assertParentInside(root, target);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const relative = path.relative(await fs.realpath(root), await fs.realpath(path.dirname(target)));
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Recovery destination parent escapes its authorized folder.");
}

class RecoveryStore {
  constructor(directory) {
    if (typeof directory !== "string" || !directory.trim()) throw new Error("A recovery directory is required.");
    this.directory = path.resolve(directory);
  }

  async save({ workspaceRoot, files } = {}) {
    if (!Array.isArray(files) || !files.length) throw new Error("A recovery snapshot needs at least one file.");
    const id = Date.now().toString(36) + "-" + crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const snapshotDirectory = path.join(this.directory, id);
    const manifest = { version: 2, id, createdAt, workspaceRoot: workspaceRoot || null, files: [] };
    try {
      await fs.mkdir(path.join(snapshotDirectory, "originals"), { recursive: true });
      for (let index = 0; index < files.length; index += 1) {
        const item = files[index];
        const existed = Buffer.isBuffer(item.originalContent) || typeof item.originalContent === "string";
        let backupFile = null;
        let originalHash = null;
        if (existed) {
          backupFile = "originals/" + String(index + 1).padStart(4, "0") + ".bin";
          const bytes = Buffer.isBuffer(item.originalContent) ? item.originalContent : Buffer.from(item.originalContent, "utf8");
          await fs.writeFile(path.join(snapshotDirectory, backupFile), bytes, { flag: "wx" });
          originalHash = item.originalHash || digest(bytes);
        }
        manifest.files.push({
          displayPath: item.displayPath || item.path, relativePath: item.path,
          targetRoot: item.targetRoot || workspaceRoot || null, grantId: item.grantId || null,
          existedBefore: existed, originalHash, appliedHash: digest(Buffer.from(String(item.content ?? ""), "utf8")), backupFile
        });
      }
      await fs.writeFile(path.join(snapshotDirectory, "manifest.json"), JSON.stringify(manifest, null, 2), { encoding: "utf8", flag: "wx" });
      return { id, createdAt, directory: snapshotDirectory, fileCount: files.length };
    } catch (error) {
      throw new Error("Could not create the recovery snapshot. No proposed files were changed. " + error.message);
    }
  }

  async readManifest(id) {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new Error("Invalid recovery snapshot ID.");
    const directory = await fs.realpath(path.join(this.directory, id));
    if (path.dirname(directory) !== await fs.realpath(this.directory)) throw new Error("Recovery snapshot escaped its storage location.");
    const file = path.join(directory, "manifest.json");
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_MANIFEST_BYTES) throw new Error("Recovery snapshot manifest is not a safe regular file.");
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    if (!manifest || ![1, 2].includes(manifest.version) || manifest.id !== id || !Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > 100) throw new Error("Recovery snapshot manifest is invalid.");
    return { manifest, directory };
  }

  async list({ workspaceRoot } = {}) {
    const realWorkspace = workspaceRoot ? await fs.realpath(workspaceRoot) : null;
    let entries;
    try { entries = await fs.readdir(this.directory, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
    const results = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue;
      try {
        const { manifest } = await this.readManifest(entry.name);
        if (realWorkspace) {
          if (!manifest.workspaceRoot) continue;
          let snapshotWorkspace;
          try { snapshotWorkspace = await fs.realpath(manifest.workspaceRoot); } catch { continue; }
          if (!sameCanonicalPath(snapshotWorkspace, realWorkspace)) continue;
        }
        const restorable = manifest.version >= 2 && manifest.files.every(file => {
          if (!file || typeof file.existedBefore !== "boolean" ||
              typeof file.appliedHash !== "string" || !/^[a-f0-9]{64}$/i.test(file.appliedHash)) return false;
          try { safeRelative(file.relativePath); } catch { return false; }
          if (file.existedBefore) {
            return typeof file.originalHash === "string" && /^[a-f0-9]{64}$/i.test(file.originalHash) &&
              typeof file.backupFile === "string" && /^originals\/[0-9]{4}\.bin$/.test(file.backupFile);
          }
          return file.backupFile === null;
        });
        results.push({ id: manifest.id, createdAt: manifest.createdAt || "", fileCount: manifest.files.length,
          restorable, reason: restorable ? null : "This snapshot lacks the integrity metadata required for safe restoration.",
          files: manifest.files.map(file => ({ path: String(file.displayPath || file.relativePath || "Unknown file"), existedBefore: file.existedBefore === true })) });
      } catch { results.push({ id: entry.name, createdAt: "", fileCount: 0, files: [], unavailable: true }); }
    }
    return results.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async restore(id, { workspaceRoot, authorizedRoots = [] } = {}) {
    if (typeof workspaceRoot !== "string" || !workspaceRoot) throw new Error("Choose the original workspace before restoring a snapshot.");
    const realWorkspace = await fs.realpath(workspaceRoot);
    const { manifest, directory } = await this.readManifest(id);
    if (!manifest.workspaceRoot) throw new Error("This recovery snapshot belongs to a different workspace.");
    let snapshotWorkspace;
    try { snapshotWorkspace = await fs.realpath(manifest.workspaceRoot); }
    catch { throw new Error("The original workspace for this recovery snapshot is no longer available."); }
    if (!sameCanonicalPath(snapshotWorkspace, realWorkspace)) throw new Error("This recovery snapshot belongs to a different workspace.");
    const grants = new Map((Array.isArray(authorizedRoots) ? authorizedRoots : []).map(item => [item.id, item.path]));
    const plan = [], seen = new Set();
    for (const item of manifest.files) {
      if (!item || typeof item.appliedHash !== "string" || !/^[a-f0-9]{64}$/i.test(item.appliedHash) || typeof item.existedBefore !== "boolean") throw new Error("This snapshot lacks the integrity data required for safe restoration.");
      const relative = safeRelative(item.relativePath);
      const key = (item.grantId || "workspace") + ":" + relative.toLowerCase();
      if (seen.has(key)) throw new Error("Recovery snapshot contains duplicate paths.");
      seen.add(key);
      let root = realWorkspace;
      if (item.grantId) {
        if (!grants.has(item.grantId)) throw new Error("Re-authorize this folder before restoring: " + (item.displayPath || item.relativePath));
        root = await fs.realpath(grants.get(item.grantId));
      }
      if (item.targetRoot) {
        let recordedRoot;
        try { recordedRoot = await fs.realpath(item.targetRoot); }
        catch { throw new Error("The authorized folder location is no longer available: " + (item.displayPath || item.relativePath)); }
        if (!sameCanonicalPath(recordedRoot, root)) throw new Error("The authorized folder location changed since this snapshot was created.");
      }
      const target = path.resolve(root, relative);
      assertInside(root, target);
      await assertParentInside(root, target);
      let current = null;
      try {
        const stat = await fs.lstat(target);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_BACKUP_BYTES) throw new Error("Recovery target is not a safe regular file: " + item.displayPath);
        current = await fs.readFile(target);
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      const currentHash = current ? digest(current) : null;
      if (item.existedBefore && currentHash === item.originalHash) continue;
      if (!item.existedBefore && current === null) continue;
      if (currentHash !== item.appliedHash) throw new Error("Restore stopped because this file changed after the snapshot: " + (item.displayPath || item.relativePath));
      let original = null;
      if (item.existedBefore) {
        if (typeof item.backupFile !== "string" || !/^originals\/[0-9]{4}\.bin$/.test(item.backupFile) || !/^[a-f0-9]{64}$/i.test(item.originalHash || "")) throw new Error("Recovery snapshot is missing a valid original backup.");
        const backup = path.join(directory, item.backupFile), stat = await fs.lstat(backup);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BACKUP_BYTES) throw new Error("Recovery backup is not a safe regular file.");
        original = await fs.readFile(backup);
        if (digest(original) !== item.originalHash) throw new Error("Recovery backup integrity check failed.");
      }
      plan.push({ ...item, root, target, current, original, displayPath: item.displayPath || item.relativePath });
    }
    const applied = [];
    try {
      for (const item of plan) {
        await ensureParentInside(item.root, item.target);
        if (item.existedBefore) {
          const temporary = item.target + ".localcoder-restore-" + crypto.randomUUID() + ".tmp";
          try {
            await fs.writeFile(temporary, item.original, { flag: "wx" });
            if (digest(await fs.readFile(item.target)) !== item.appliedHash) throw new Error("File changed during restore: " + item.displayPath);
            await fs.rename(temporary, item.target);
          } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
        } else {
          if (digest(await fs.readFile(item.target)) !== item.appliedHash) throw new Error("File changed during restore: " + item.displayPath);
          await fs.unlink(item.target);
        }
        applied.push(item);
      }
    } catch (error) {
      const failures = [];
      for (const item of applied.reverse()) {
        try {
          if (item.current === null) await fs.rm(item.target, { force: true });
          else {
            const temporary = item.target + ".localcoder-rollback-" + crypto.randomUUID() + ".tmp";
            try { await fs.writeFile(temporary, item.current, { flag: "wx" }); await fs.rename(temporary, item.target); }
            finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
          }
        } catch (rollbackError) { failures.push(item.displayPath + ": " + rollbackError.message); }
      }
      throw new Error("Recovery restore failed: " + error.message + (failures.length ? " Rollback failed for " + failures.join("; ") : " Earlier restored files were rolled back."));
    }
    return { id, restored: plan.map(item => item.displayPath), alreadyRestored: manifest.files.length - plan.length };
  }
}
module.exports = { RecoveryStore };
