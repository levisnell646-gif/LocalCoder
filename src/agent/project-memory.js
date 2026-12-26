const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_ENTRIES = 200;
const MAX_FILE_BYTES = 256 * 1024;

function safeMemoryText(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("Memory text is required.");
  const text = value.trim().slice(0, 1000);
  if (/(?:api[_-]?key|token|password|secret)\s*[:=]\s*\S+/i.test(text) ||
      /-----BEGIN [A-Z ]+PRIVATE KEY-----/.test(text)) {
    throw new Error("Project memory cannot store credentials or private keys.");
  }
  return text;
}

class ProjectMemoryStore {
  constructor(directory, workspaceRoot) {
    if (!path.isAbsolute(directory) || !workspaceRoot) throw new Error("Project memory needs an absolute storage directory and workspace root.");
    this.directory = directory;
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.key = crypto.createHash("sha256").update(this.workspaceRoot.toLowerCase()).digest("hex");
    this.file = path.join(directory, this.key + ".json");
  }

  async load() {
    await fs.mkdir(this.directory, { recursive: true });
    try {
      const stat = await fs.stat(this.file);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error("Project memory file is invalid or too large.");
      const data = JSON.parse(await fs.readFile(this.file, "utf8"));
      if (data.version !== 1 || data.workspaceKey !== this.key || !Array.isArray(data.entries)) {
        throw new Error("Project memory metadata is invalid.");
      }
      return data.entries.slice(-MAX_ENTRIES);
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  async save(entries) {
    await fs.mkdir(this.directory, { recursive: true });
    const data = JSON.stringify({ version: 1, workspaceKey: this.key, updatedAt: new Date().toISOString(), entries: entries.slice(-MAX_ENTRIES) }, null, 2);
    if (Buffer.byteLength(data, "utf8") > MAX_FILE_BYTES) throw new Error("Project memory reached its storage limit.");
    const temporary = this.file + "." + crypto.randomUUID() + ".tmp";
    try {
      await fs.writeFile(temporary, data, { encoding: "utf8", flag: "wx" });
      await fs.rename(temporary, this.file);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }

  async remember(text, source = "agent", tags = []) {
    const clean = safeMemoryText(text);
    const entries = await this.load();
    const normalized = clean.toLowerCase();
    const duplicate = entries.find(item => item.text.toLowerCase() === normalized);
    if (duplicate) {
      duplicate.updatedAt = new Date().toISOString();
      duplicate.source = String(source).slice(0, 80);
      await this.save(entries);
      return { saved: true, updated: true, id: duplicate.id };
    }
    const now = new Date().toISOString();
    const item = {
      id: crypto.randomUUID(),
      text: clean,
      source: String(source || "agent").slice(0, 80),
      tags: (Array.isArray(tags) ? tags : []).filter(tag => typeof tag === "string").map(tag => tag.slice(0, 40)).slice(0, 8),
      createdAt: now,
      updatedAt: now
    };
    entries.push(item);
    await this.save(entries);
    return { saved: true, updated: false, id: item.id };
  }

  async search(query, limit = 6) {
    const entries = await this.load();
    const terms = [...new Set(String(query || "").toLowerCase().match(/[a-z0-9_./-]{2,}/g) || [])]
      .filter(term => !["the", "and", "for", "with", "that", "this", "from", "into", "file", "code"].includes(term));
    if (!terms.length) return entries.slice(-Math.max(1, Math.min(limit, 10))).reverse();
    return entries.map(item => {
      const haystack = (item.text + " " + (item.tags || []).join(" ")).toLowerCase();
      const score = terms.reduce((sum, term) => sum + (haystack.includes(term) ? (haystack.split(term).length - 1) : 0), 0);
      return { item, score };
    }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt))
      .slice(0, Math.max(1, Math.min(limit, 10))).map(result => result.item);
  }

  async recordOutcome({ paths = [], tests = [], status = "unknown" } = {}) {
    const safePaths = paths.filter(item => typeof item === "string").map(item => item.slice(0, 240)).slice(0, 20);
    const safeTests = tests.filter(item => item && typeof item.command === "string").map(item =>
      item.command + ": " + (item.passed === true ? "passed" : item.passed === false ? "failed" : "not verified")
    ).slice(0, 10);
    const text = "Prior task outcome (" + status + "). Files: " + (safePaths.join(", ") || "none recorded") +
      ". Checks: " + (safeTests.join("; ") || "none recorded") + ".";
    return this.remember(text, "automatic-task-outcome", ["history", status]);
  }
}

module.exports = { ProjectMemoryStore, safeMemoryText };
