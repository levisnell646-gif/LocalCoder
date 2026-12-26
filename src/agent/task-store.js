const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024;

class TaskStore {
  constructor(directory) {
    if (!directory || !path.isAbsolute(directory)) throw new Error("Task storage directory must be absolute.");
    this.directory = directory;
  }

  async initialize() { await fs.mkdir(this.directory, { recursive: true }); }

  async save(snapshot) {
    if (!snapshot || typeof snapshot.id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(snapshot.id)) throw new Error("Invalid task snapshot.");
    await this.initialize();
    const destination = path.join(this.directory, snapshot.id + ".json");
    const serialized = JSON.stringify(snapshot, null, 2);
    if (Buffer.byteLength(serialized, "utf8") > MAX_SNAPSHOT_BYTES) throw new Error("Task snapshot exceeds the 5 MB storage limit.");
    const temporary = destination + "." + crypto.randomUUID() + ".tmp";
    try {
      await fs.writeFile(temporary, serialized, { encoding: "utf8", flag: "wx" });
      await fs.rename(temporary, destination);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
    return destination;
  }

  async load(taskId) {
    if (typeof taskId !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(taskId)) throw new Error("Invalid task identifier.");
    const filename = path.join(this.directory, taskId + ".json");
    const stat = await fs.stat(filename);
    if (!stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) throw new Error("Task snapshot is invalid or exceeds the 5 MB storage limit.");
    const content = await fs.readFile(filename, "utf8");
    const snapshot = JSON.parse(content);
    if (snapshot.id !== taskId) throw new Error("Stored task identifier mismatch.");
    return snapshot;
  }

  async list() {
    await this.initialize();
    const entries = await fs.readdir(this.directory, { withFileTypes: true });
    return entries.filter(entry => entry.isFile() && /^[a-zA-Z0-9-]{1,80}\.json$/.test(entry.name)).map(entry => entry.name.slice(0, -5));
  }
}

module.exports = { TaskStore };
