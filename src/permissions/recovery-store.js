const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const hash = value => crypto.createHash("sha256").update(value).digest("hex");

function safeRelativePath(value) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || path.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) {
    throw new Error("Recovery manifest contains an unsafe path.");
  }
  const normalized = value.replace(/\\/g, "/");
  const parts = normalized.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || (part.startsWith(".") && part !== ".well-known"))) {
    throw new Error("Recovery manifest contains an unsafe path.");
  }
  return parts.join(path.sep);
}

async function assertInside(root, destination) {
  const realRoot = await fs.realpath(root);
  let parent = path.dirname(destination);
  while (true) {
    try {
      const realParent = await fs.realpath(parent);
      const relative = path.relative(realRoot, realParent);
      if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Recovery destination escapes the selected workspace.");
      return;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      const next = path.dirname(parent);
      if (next === parent) throw error;
      parent = next;
    }
  }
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
    const manifest = { version: 2, id, createdAt, workspaceRoot: workspaceRoot ? path.resolve(workspaceRoot) : null, files: [] };
    try {
      await fs.mkdir(path.join(snapshotDirectory, "originals"), { recursive: true });
      for (let index = 0; index < files.length; index += 1) {
        const item = files[index];
        const existed = Buffer.isBuffer(item.originalContent) || typeof item.originalContent === "string";
        let backupFile = null;
        if (existed) {
          backupFile = "originals/" + String(index + 1).padStart(4, "0") + ".bin";
          const bytes = Buffer.isBuffer(item.originalContent) ? item.originalContent : Buffer.from(item.originalContent, "utf8");
          await fs.writeFile(path.join(snapshotDirectory, backupFile), bytes, { flag: "wx" });
        }
        const appliedBytes = item.content === null || item.content === undefined ? null :
          (Buffer.isBuffer(item.content) ? item.content : Buffer.from(String(item.content), "utf8"));
        manifest.files.push({
          displayPath: item.displayPath || item.path,
          relativePath: item.path,
          targetRoot: item.targetRoot || workspaceRoot || null,
          grantId: item.grantId || null,
          existedBefore: existed,
          originalHash: item.originalHash || null,
          appliedHash: appliedBytes ? hash(appliedBytes) : null,
          backupFile
        });
      }
      await fs.writeFile(path.join(snapshotDirectory, "manifest.json"), JSON.stringify(manifest, null, 2), {
        encoding: "utf8", flag: "wx"
      });
      return { id, createdAt, directory: snapshotDirectory, fileCount: files.length };
    } catch (error) {
      throw new Error("Could not create the recovery snapshot. No proposed files were changed. " + error.message);
    }
  }

  async readManifest(id) {
    if (typeof id !== "string" || !/^[a-z0-9-]{1,100}$/i.test(id)) throw new Error("Invalid recovery snapshot ID.");
    const directory = path.join(this.directory, id);
    const manifestPath = path.join(directory, "manifest.json");
    const stat = await fs.stat(manifestPath);
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error("Recovery manifest is invalid or too large.");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    if (manifest.id !== id || !Array.isArray(manifest.files) || manifest.files.length > 100) {
      throw new Error("Recovery manifest failed validation.");
    }
    return { directory, manifest };
  }

  async list(workspaceRoot) {
    const expectedRoot = path.resolve(workspaceRoot);
    await fs.mkdir(this.directory, { recursive: true });
    const entries = await fs.readdir(this.directory, { withFileTypes: true });
    const records = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-z0-9-]{1,100}$/i.test(entry.name)) continue;
      try {
        const { manifest } = await this.readManifest(entry.name);
        if (path.resolve(manifest.workspaceRoot || "") !== expectedRoot) continue;
        records.push({
          id: manifest.id,
          createdAt: manifest.createdAt,
          fileCount: manifest.files.length,
          files: manifest.files.map(file => file.displayPath || file.relativePath),
          restorable: manifest.version >= 2 && manifest.files.every(file => Object.prototype.hasOwnProperty.call(file, "appliedHash") && !file.grantId && path.resolve(file.targetRoot || expectedRoot) === expectedRoot)
        });
      } catch {}
    }
    return records.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async restore(id, workspaceRoot) {
    const root = await fs.realpath(workspaceRoot);
    const { directory, manifest } = await this.readManifest(id);
    if (path.resolve(manifest.workspaceRoot || "") !== root) throw new Error("This recovery snapshot belongs to a different workspace.");
    if (manifest.version < 2 || manifest.files.some(file =>
      !Object.prototype.hasOwnProperty.call(file, "appliedHash") || file.grantId || path.resolve(file.targetRoot || root) !== root
    )) {
      throw new Error("This older or external-folder snapshot cannot be safely restored automatically.");
    }

    const prepared = [];
    for (const file of manifest.files) {
      const relativePath = safeRelativePath(file.relativePath);
      const destination = path.resolve(root, relativePath);
      const relative = path.relative(root, destination);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Recovery destination escapes the selected workspace.");
      await assertInside(root, destination);
      let currentBytes = null;
      try {
        const leaf = await fs.lstat(destination);
        if (leaf.isSymbolicLink()) throw new Error("Recovery refuses to write through symbolic links.");
        const real = await fs.realpath(destination);
        const realRelative = path.relative(root, real);
        if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) throw new Error("Recovery destination symlink escapes the workspace.");
        const stat = await fs.stat(real);
        if (!stat.isFile() || stat.size > 120000) throw new Error("Recovery target is not a safe regular file.");
        currentBytes = await fs.readFile(real);
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      const currentHash = currentBytes ? hash(currentBytes) : null;
      if (currentHash !== file.appliedHash) {
        throw new Error("Recovery stopped because " + (file.displayPath || file.relativePath) + " changed after the snapshot. No files were restored.");
      }
      let originalBytes = null;
      if (file.existedBefore) {
        if (typeof file.backupFile !== "string" || !file.backupFile.startsWith("originals/")) throw new Error("Recovery backup reference is invalid.");
        const backupPath = path.resolve(directory, file.backupFile);
        const backupRelative = path.relative(directory, backupPath);
        if (backupRelative.startsWith("..") || path.isAbsolute(backupRelative)) throw new Error("Recovery backup path is invalid.");
        const backupStat = await fs.stat(backupPath);
        if (!backupStat.isFile() || backupStat.size > 120000) throw new Error("Recovery backup is invalid or too large.");
        originalBytes = await fs.readFile(backupPath);
        if (file.originalHash && hash(originalBytes) !== file.originalHash) throw new Error("Recovery backup checksum does not match.");
      }
      prepared.push({ relativePath, destination, currentBytes, originalBytes, displayPath: file.displayPath || file.relativePath });
    }

    // Create an inverse snapshot before restoring so the restore itself can be undone.
    const inverseFiles = prepared.map(item => ({
      path: item.relativePath,
      displayPath: item.displayPath,
      originalContent: item.currentBytes,
      originalHash: item.currentBytes ? hash(item.currentBytes) : null,
      content: item.originalBytes
    }));
    const inverse = await this.save({ workspaceRoot: root, files: inverseFiles });
    const changed = [];
    try {
      for (const item of prepared) {
        if (item.originalBytes === null) {
          await fs.unlink(item.destination).catch(error => { if (error.code !== "ENOENT") throw error; });
        } else {
          await fs.mkdir(path.dirname(item.destination), { recursive: true });
          const temporary = item.destination + ".localcoder-restore-" + crypto.randomUUID() + ".tmp";
          try {
            await fs.writeFile(temporary, item.originalBytes, { flag: "wx" });
            await fs.rename(temporary, item.destination);
          } finally {
            await fs.rm(temporary, { force: true }).catch(() => {});
          }
        }
        changed.push(item);
      }
    } catch (error) {
      for (const item of changed.reverse()) {
        try {
          if (item.currentBytes === null) await fs.unlink(item.destination);
          else {
            const temporary = item.destination + ".localcoder-rollback-" + crypto.randomUUID() + ".tmp";
            try {
              await fs.writeFile(temporary, item.currentBytes, { flag: "wx" });
              await fs.rename(temporary, item.destination);
            } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
          }
        } catch {}
      }
      throw new Error("Recovery failed and rollback was attempted: " + error.message);
    }
    return { restored: prepared.map(item => item.displayPath), inverseSnapshotId: inverse.id };
  }
}

module.exports = { RecoveryStore, safeRelativePath };
