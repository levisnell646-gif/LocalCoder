const fs = require("node:fs/promises");
const path = require("node:path");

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
    const temporary = destination + ".tmp";
    await fs.writeFile(temporary, JSON.stringify(snapshot, null, 2), { encoding: "utf8", flag: "w" });
    await fs.rename(temporary, destination);
    return destination;
  }

  async load(taskId) {
    if (typeof taskId !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(taskId)) throw new Error("Invalid task identifier.");
    const content = await fs.readFile(path.join(this.directory, taskId + ".json"), "utf8");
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
