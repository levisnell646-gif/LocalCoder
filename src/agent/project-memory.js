const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_ENTRIES = 200;
const MAX_FILE_BYTES = 256 * 1024;
const MEMORY_KINDS = new Set(["fact", "solution", "failure", "preference", "decision"]);
const OUTDATED_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

function safeMemoryText(value, maxLength = 1000) {
  if (typeof value !== "string" || !value.trim()) throw new Error("Memory text is required.");
  const text = value.trim().slice(0, maxLength);
  if (/(?:api[_-]?key|token|password|secret|passwd|pwd|access[_-]?key|client[_-]?secret)\s*[:=]\s*\S+/i.test(text) ||
      /-----BEGIN [A-Z ]+PRIVATE KEY-----/.test(text) ||
      /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i.test(text) ||
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/.test(text) ||
      /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i.test(text)) {
    throw new Error("Project memory cannot store credentials or private keys.");
  }
  return text;
}

function normalizeKind(kind) {
  return MEMORY_KINDS.has(kind) ? kind : "fact";
}

function normalizeTags(tags) {
  return (Array.isArray(tags) ? tags : [])
    .filter(tag => typeof tag === "string" && tag.trim())
    .map(tag => tag.trim().toLowerCase().slice(0, 40))
    .slice(0, 8);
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
      return data.entries.slice(-MAX_ENTRIES).map(entry => ({
        ...entry,
        kind: normalizeKind(entry.kind),
        tags: Array.isArray(entry.tags) ? entry.tags : [],
        outdated: entry.outdated === true,
        useCount: Number.isInteger(entry.useCount) ? entry.useCount : 0
      }));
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

  async remember(text, source = "agent", tags = [], options = {}) {
    const clean = safeMemoryText(text);
    const kind = normalizeKind(options.kind);
    const normalizedTags = normalizeTags(tags);
    const entries = await this.load();
    const now = new Date().toISOString();
    const supersedes = typeof options.supersedes === "string" ? entries.find(entry => entry.id === options.supersedes) : null;
    const normalized = clean.toLowerCase();
    const duplicate = entries.find(entry => !entry.outdated && entry.text.toLowerCase() === normalized);
    if (duplicate) {
      duplicate.updatedAt = now;
      duplicate.source = String(source || "agent").slice(0, 80);
      duplicate.kind = kind;
      duplicate.tags = [...new Set([...(duplicate.tags || []), ...normalizedTags])].slice(0, 8);
      if (supersedes && supersedes.id !== duplicate.id) {
        supersedes.outdated = true;
        supersedes.supersededBy = duplicate.id;
        supersedes.updatedAt = now;
      }
      await this.save(entries);
      return { saved: true, updated: true, id: duplicate.id, kind };
    }
    const item = {
      id: crypto.randomUUID(),
      text: clean,
      source: String(source || "agent").slice(0, 80),
      tags: normalizedTags,
      kind,
      createdAt: now,
      updatedAt: now,
      useCount: 0,
      outdated: false
    };
    if (supersedes) {
      supersedes.outdated = true;
      supersedes.supersededBy = item.id;
      supersedes.updatedAt = now;
      item.supersedes = supersedes.id;
    }
    entries.push(item);
    await this.save(entries);
    return { saved: true, updated: false, id: item.id, kind };
  }

  async search(query, limit = 6) {
    const entries = (await this.load()).filter(entry => !entry.outdated);
    const maxResults = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 6, 10));
    const rawTerms = [...new Set(String(query || "").toLowerCase().match(/[a-z0-9_./-]{2,}/g) || [])]
      .filter(term => !["the", "and", "for", "with", "that", "this", "from", "into", "file", "code"].includes(term));
    if (!rawTerms.length) return entries.slice(-maxResults).reverse();
    const now = Date.now();
    const scored = entries.map(item => {
      const text = String(item.text || "").toLowerCase();
      const tags = (item.tags || []).join(" ").toLowerCase();
      const kind = normalizeKind(item.kind);
      const recencyDays = Math.max(0, (now - Date.parse(item.updatedAt || item.createdAt || 0)) / 86_400_000);
      const recencyBoost = Number.isFinite(recencyDays) ? Math.max(0, 2 - recencyDays / 30) : 0;
      const kindBoost = { solution: 1.5, decision: 1.2, preference: 1.1, failure: 1.1, fact: 1 }[kind] || 1;
      let score = 0;
      for (const term of rawTerms) {
        const textMatches = text.split(term).length - 1;
        const tagMatches = tags ? tags.split(term).length - 1 : 0;
        const sourceMatch = term.length > 3 && String(item.source || "").toLowerCase().includes(term) ? 1 : 0;
        score += textMatches + tagMatches * 2 + sourceMatch;
      }
      score = score * kindBoost + recencyBoost + Math.min(1, (item.useCount || 0) * 0.05);
      return { item, score };
    }).filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score || String(b.item.updatedAt).localeCompare(String(a.item.updatedAt)));
    return scored.slice(0, maxResults).map(result => result.item);
  }

  async recordOutcome({ paths = [], tests = [], status = "unknown", summary = "", unmetCriteria = [], error = "" } = {}) {
    const safePaths = (Array.isArray(paths) ? paths : []).filter(item => typeof item === "string").map(item => item.slice(0, 240)).slice(0, 20);
    const safeTests = (Array.isArray(tests) ? tests : []).filter(item => item && typeof item.command === "string").map(item =>
      item.command + ": " + (item.passed === true ? "passed" : item.passed === false ? "failed" : "not verified")
    ).slice(0, 10);
    const kind = status === "completed" ? "solution" : (status === "failed" || status === "partially_completed" ? "failure" : "fact");
    let text = "Prior task outcome (" + status + "). Files: " + (safePaths.join(", ") || "none recorded") +
      ". Checks: " + (safeTests.join("; ") || "none recorded") + ".";
    if (summary && typeof summary === "string") {
      const excerpt = summary.replace(/\s+/g, " ").trim().slice(0, 260);
      if (excerpt) text += " Summary: " + excerpt + ".";
    }
    const unmet = (Array.isArray(unmetCriteria) ? unmetCriteria : []).filter(item => typeof item === "string").map(item => item.slice(0, 160)).slice(0, 6);
    if (unmet.length) text += " Unmet criteria: " + unmet.join("; ") + ".";
    if (error && typeof error === "string") text += " Error: " + error.replace(/\s+/g, " ").trim().slice(0, 200) + ".";
    let clean;
    try { clean = safeMemoryText(text, 1000); }
    catch {
      // Never fail a task outcome write because diagnostic text looked like a credential.
      clean = safeMemoryText("Prior task outcome (" + status + "). Files: " + (safePaths.join(", ") || "none recorded") +
        ". Checks: " + (safeTests.join("; ") || "none recorded") + ".", 1000);
    }
    return this.remember(clean, "automatic-task-outcome", ["history", status, kind], { kind });
  }

  async rememberSolution({ summary, paths = [], tests = [] } = {}) {
    const text = "Successful solution: " + String(summary || "task completed").replace(/\s+/g, " ").slice(0, 420) +
      " Files: " + (paths.join(", ") || "none recorded") + ". Checks: " +
      (tests.map(item => item.command + ": " + (item.passed ? "passed" : "unverified")).join("; ") || "none recorded") + ".";
    return this.remember(text, "solution-retrieval", ["solution", ...paths.slice(0, 4)], { kind: "solution" });
  }

  async recordFailure({ summary, paths = [], error = "" } = {}) {
    const text = "Failed or incomplete attempt: " + String(summary || "task stopped").replace(/\s+/g, " ").slice(0, 420) +
      " Files: " + (paths.join(", ") || "none recorded") + "." + (error ? " Error: " + String(error).replace(/\s+/g, " ").slice(0, 220) + "." : "");
    return this.remember(text, "failure-tracking", ["failure", "history"], { kind: "failure" });
  }

  async rememberPreference(text, source = "user") {
    return this.remember(text, source, ["preference"], { kind: "preference" });
  }

  async recordDecision(text, source = "architecture") {
    return this.remember(text, source, ["decision", "adr"], { kind: "decision" });
  }

  async correct(id, { text = null, tags = null } = {}) {
    if (typeof id !== "string" || !id) throw new Error("A memory identifier is required.");
    const entries = await this.load();
    const existing = entries.find(entry => entry.id === id);
    if (!existing) throw new Error("Memory entry was not found.");
    const now = new Date().toISOString();
    existing.outdated = true;
    existing.updatedAt = now;
    let replacement = null;
    if (typeof text === "string" && text.trim()) {
      const clean = safeMemoryText(text);
      replacement = {
        id: crypto.randomUUID(),
        text: clean,
        source: existing.source || "correction",
        tags: normalizeTags(tags === null ? existing.tags : tags),
        kind: normalizeKind(existing.kind),
        createdAt: now,
        updatedAt: now,
        useCount: 0,
        outdated: false,
        supersedes: existing.id
      };
      existing.supersededBy = replacement.id;
      entries.push(replacement);
    }
    await this.save(entries);
    return { corrected: true, outdatedId: existing.id, replacementId: replacement?.id || null };
  }

  async consolidate() {
    const entries = await this.load();
    const before = entries.length;
    const now = Date.now();
    const seen = new Map();
    const kept = [];
    let removedDuplicates = 0;
    let expiredOutdated = 0;
    // Keep the newest copy of each exact normalized text; prefer active entries
    // over outdated ones and entries with higher usage.
    const ordered = entries.map((entry, index) => ({ entry, index }))
      .sort((a, b) => Number(a.entry.outdated) - Number(b.entry.outdated) ||
        String(b.entry.updatedAt || "").localeCompare(String(a.entry.updatedAt || "")) ||
        (b.entry.useCount || 0) - (a.entry.useCount || 0) || b.index - a.index);
    for (const { entry } of ordered) {
      const updatedAt = Date.parse(entry.updatedAt || entry.createdAt || 0);
      if (entry.outdated && Number.isFinite(updatedAt) && now - updatedAt > OUTDATED_RETENTION_MS) {
        expiredOutdated += 1;
        continue;
      }
      const key = String(entry.text || "").toLowerCase().replace(/\s+/g, " ").trim();
      if (seen.has(key)) {
        const winner = seen.get(key);
        winner.tags = [...new Set([...(winner.tags || []), ...(entry.tags || [])])].slice(0, 8);
        winner.useCount = Math.max(winner.useCount || 0, entry.useCount || 0);
        removedDuplicates += 1;
        continue;
      }
      seen.set(key, entry);
      kept.push(entry);
    }
    // Preserve chronological order for readability and keep the bound.
    kept.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
    const bounded = kept.slice(-MAX_ENTRIES);
    if (bounded.length !== before || removedDuplicates || expiredOutdated) await this.save(bounded);
    return { before, after: bounded.length, removedDuplicates, expiredOutdated };
  }
}

module.exports = { ProjectMemoryStore, safeMemoryText, MEMORY_KINDS };
