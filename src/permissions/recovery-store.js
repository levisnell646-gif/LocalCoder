const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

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
    const manifest = { version: 1, id, createdAt, workspaceRoot: workspaceRoot || null, files: [] };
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
        manifest.files.push({
          displayPath: item.displayPath || item.path,
          relativePath: item.path,
          targetRoot: item.targetRoot || workspaceRoot || null,
          grantId: item.grantId || null,
          existedBefore: existed,
          originalHash: item.originalHash || null,
          backupFile
        });
      }
      await fs.writeFile(path.join(snapshotDirectory, "manifest.json"), JSON.stringify(manifest, null, 2), {
        encoding: "utf8", flag: "wx"
      });
      return { id, createdAt, directory: snapshotDirectory, fileCount: files.length };
    } catch (error) {
      // Leave any partial record in place for diagnosis; applying changes is aborted.
      throw new Error("Could not create the recovery snapshot. No proposed files were changed. " + error.message);
    }
  }
}

module.exports = { RecoveryStore };