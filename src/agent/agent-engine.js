const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { RecoveryStore } = require("../permissions/recovery-store");

const MAX_CONTEXT_FILES = 16;
const MAX_FILE_BYTES = 40_000;
const MAX_PROPOSED_FILES = 8;
const MAX_PROPOSED_FILE_BYTES = 120_000;
const MAX_CONTEXT_BYTES = 120_000;

function validateRelativePath(value) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error("Invalid file path.");
  if (path.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) throw new Error("Absolute paths are not allowed.");
  const normalized = value.replace(/\\/g, "/");
  const parts = normalized.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) throw new Error("Path traversal or empty path segments are not allowed.");
  if (parts.some(part => part.startsWith(".") && part !== ".well-known")) throw new Error("Hidden paths are not available to the agent.");
  return parts.join(path.sep);
}

async function assertParentInside(root, absolute) {
  const realRoot = await fs.realpath(root);
  let cursor = path.dirname(absolute);
  while (true) {
    try {
      const realAncestor = await fs.realpath(cursor);
      const relative = path.relative(realRoot, realAncestor);
      if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("A destination parent escapes the workspace.");
      return true;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      const parent = path.dirname(cursor);
      if (parent === cursor) throw error;
      cursor = parent;
    }
  }
}

async function ensureParentInside(root, absolute) {
  await assertParentInside(root, absolute);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  const realRoot = await fs.realpath(root);
  const realParent = await fs.realpath(path.dirname(absolute));
  const relative = path.relative(realRoot, realParent);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("A created destination parent escapes the workspace.");
}

async function resolveExistingFile(root, relativePath) {
  const safeRelative = validateRelativePath(relativePath);
  const candidate = path.resolve(root, safeRelative);
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Path is outside the workspace.");
  const real = await fs.realpath(candidate);
  const realRelative = path.relative(root, real);
  if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) throw new Error("Symlinks outside the workspace are not allowed.");
  const stat = await fs.stat(real);
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error("Agent context only includes files under 80 KB.");
  return { absolute: real, content: await fs.readFile(real, "utf8") };
}

const SOURCE_FILE_PATTERN = /\.(js|cjs|mjs|ts|tsx|jsx|json|md|html|css|py|rs|go|java|cs|txt|yml|yaml|toml|sh|ps1)$/i;
const IGNORED_DIRECTORIES = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", "vendor", "target", "venv", ".venv"]);
const MAX_DISCOVERED_FILES = 3000;
const MAX_DISCOVERED_DIRECTORIES = 500;

function requestTerms(request) {
  return [...new Set(String(request || "").toLowerCase().match(/[a-z0-9_./-]{2,}/g) || [])]
    .filter(term => !["the", "and", "for", "with", "that", "this", "from", "into", "file", "code"].includes(term));
}

function scoreWorkspaceFile(filePath, terms) {
  const normalized = filePath.toLowerCase();
  const basename = path.basename(normalized);
  let score = 0;
  for (const term of terms) {
    if (basename === term || basename === term + ".js" || basename === term + ".ts") score += 14;
    if (basename.includes(term)) score += 7;
    if (normalized.split(/[\\/]/).some(part => part === term)) score += 5;
    else if (normalized.includes(term)) score += 2;
  }
  if (/(^|\/)(package\.json|tsconfig\.json|pyproject\.toml|cargo\.toml|readme\.md)$/.test(normalized)) score += 2;
  return score;
}

async function discoverWorkspaceFiles(root) {
  const files = [];
  const queue = [{ absolute: root, relative: "" }];
  let visitedDirectories = 0;
  while (queue.length && files.length < MAX_DISCOVERED_FILES && visitedDirectories < MAX_DISCOVERED_DIRECTORIES) {
    const current = queue.shift();
    visitedDirectories += 1;
    let entries;
    try { entries = await fs.readdir(current.absolute, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || IGNORED_DIRECTORIES.has(entry.name)) continue;
      const absolute = path.join(current.absolute, entry.name);
      const relative = current.relative ? current.relative + "/" + entry.name : entry.name;
      if (entry.isDirectory()) queue.push({ absolute, relative });
      else if (entry.isFile() && SOURCE_FILE_PATTERN.test(entry.name)) files.push({ absolute, path: relative });
      if (files.length >= MAX_DISCOVERED_FILES) break;
    }
  }
  return { files, visitedDirectories, truncated: queue.length > 0 || files.length >= MAX_DISCOVERED_FILES };
}

async function collectWorkspaceContext(root, request = "") {
  // Normalize the workspace root once so Windows short names/casing and symlink resolution agree.
  root = await fs.realpath(root);
  const discovered = await discoverWorkspaceFiles(root);
  const terms = requestTerms(request);
  const candidates = discovered.files
    .map(file => ({ ...file, score: scoreWorkspaceFile(file.path, terms) }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const results = [];
  let totalBytes = 0;
  for (const candidate of candidates) {
    if (results.length >= MAX_CONTEXT_FILES || totalBytes >= MAX_CONTEXT_BYTES) break;
    try {
      const real = await fs.realpath(candidate.absolute);
      const relative = path.relative(root, real);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) continue;
      const stat = await fs.stat(real);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES || totalBytes + stat.size > MAX_CONTEXT_BYTES) continue;
      const content = await fs.readFile(real, "utf8");
      results.push({ path: candidate.path, content, relevance: candidate.score });
      totalBytes += Buffer.byteLength(content);
    } catch {}
  }
  return results;
}

function extractJson(text) {
  if (typeof text !== "string") throw new Error("The model returned no text.");
  const cleaned = text.trim().replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, "");
  try { return JSON.parse(cleaned); } catch {}
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try { return JSON.parse(cleaned.slice(first, last + 1)); } catch {}
  }
  throw new Error("The model did not return valid JSON. Ask it again with a more specific request.");
}

function validateProposal(raw, fallbackSummary = "Proposed workspace changes") {
  const value = extractJson(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid proposal format.");
  const summary = typeof value.summary === "string" && value.summary.trim()
    ? value.summary.trim()
    : String(fallbackSummary || "Proposed workspace changes").trim().slice(0, 240) || "Proposed workspace changes";
  if (!Array.isArray(value.plan) || value.plan.length > 12 || !value.plan.every(item => typeof item === "string")) throw new Error("The proposal plan is invalid.");
  if (!Array.isArray(value.changes) || value.changes.length > MAX_PROPOSED_FILES) throw new Error("The proposal contains too many file changes.");
  const seen = new Set();
  const changes = value.changes.map(change => {
    if (!change || typeof change !== "object" || typeof change.path !== "string" || typeof change.content !== "string") throw new Error("Each file change must include a path and complete file content.");
    const safePath = validateRelativePath(change.path);
    if (seen.has(safePath.toLowerCase())) throw new Error("The proposal contains duplicate file paths.");
    seen.add(safePath.toLowerCase());
    if (Buffer.byteLength(change.content) > MAX_PROPOSED_FILE_BYTES) throw new Error("A proposed file exceeds the 120 KB limit.");
    return { path: safePath, content: change.content };
  });
  if (!changes.length) throw new Error("The model did not propose any file changes.");
  return { summary, plan: value.plan.slice(0, 12), changes };
}

function buildPrompt(request, files) {
  const context = files.map(file => "### FILE: " + file.path + "\n" + file.content).join("\n\n");
  return [
    "You are LocalCoder, a local software engineering agent.",
    "Analyze the user's coding task using the supplied workspace snapshot. Return exactly one JSON object and no markdown fences.",
    "Required JSON schema: {\"summary\": string, \"plan\": string[], \"changes\": [{\"path\": string, \"content\": string}]}",
    "For each changed file, provide the COMPLETE replacement file content, not a diff. Do not include unchanged files.",
    "Do not invent unseen files or claim you ran tests. Do not request or write secrets. Never propose files outside the workspace.",
    "Keep the plan concise. If you cannot safely complete the task from the available context, return a summary explaining the missing information and an empty changes array.",
    "User task:\n" + request,
    "Workspace snapshot (may be incomplete):\n" + context
  ].join("\n\n");
}

class AgentEngine {
  constructor({ recoveryDirectory = null } = {}) {
    this.pending = new Map();
    this.recoveryStore = recoveryDirectory ? new RecoveryStore(recoveryDirectory) : null;
  }

  async propose({ root, model, request }) {
    if (typeof model !== "string" || !model.trim()) throw new Error("Select a local model first.");
    if (typeof request !== "string" || !request.trim() || request.length > 8000) throw new Error("Enter a task under 8,000 characters.");
    const realRoot = await fs.realpath(root);
    const files = await collectWorkspaceContext(realRoot, request);
    if (!files.length) throw new Error("I couldn't find readable source files in this workspace.");
    const prompt = buildPrompt(request, files);
    const response = await fetch("http://127.0.0.1:11434/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model, stream: false, format: "json",
        messages: [{ role: "user", content: prompt }],
        options: { temperature: 0.1 }
      }),
      signal: AbortSignal.timeout(180000)
    });
    if (!response.ok) throw new Error("Ollama request failed: " + response.status);
    const payload = await response.json();
    const proposal = validateProposal(payload.message?.content || "", request);
    if (!proposal.changes.length) return { ...proposal, token: null, fileCount: 0 };
    const snapshots = [];
    for (const change of proposal.changes) {
      const safeRelative = validateRelativePath(change.path);
      const absolute = path.resolve(realRoot, safeRelative);
      await assertParentInside(realRoot, absolute);
      let originalHash = null;
      let originalContent = null;
      try {
        const realExisting = await fs.realpath(absolute);
        const existingRelative = path.relative(realRoot, realExisting);
        if (existingRelative.startsWith("..") || path.isAbsolute(existingRelative)) throw new Error("Existing file symlink escapes the workspace.");
        const stat = await fs.stat(realExisting);
        if (!stat.isFile() || stat.size > MAX_PROPOSED_FILE_BYTES) throw new Error("Existing file is too large to safely replace.");
        const originalBuffer = await fs.readFile(realExisting);
        originalHash = crypto.createHash("sha256").update(originalBuffer).digest("hex");
        originalContent = originalBuffer.toString("utf8");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      snapshots.push({ path: safeRelative, content: change.content, originalHash, originalContent });
    }
    const token = crypto.randomUUID();
    this.pending.set(token, { root: realRoot, snapshots, expiresAt: Date.now() + 15 * 60 * 1000 });
    return { summary: proposal.summary, plan: proposal.plan, changes: snapshots.map(item => ({ path: item.path, content: item.content, before: item.originalContent })), token, fileCount: proposal.changes.length };
  }

  discard(token) { return this.pending.delete(token); }

  async apply(token, authorizedRoots = []) {
    const pending = this.pending.get(token);
    if (!pending || pending.expiresAt < Date.now()) {
      this.pending.delete(token);
      throw new Error("This proposal expired. Generate a fresh proposal before applying changes.");
    }
    const workspaceRoot = await fs.realpath(pending.root);
    const grants = new Map((Array.isArray(authorizedRoots) ? authorizedRoots : []).map(item => [item.id, item.path]));
    const validated = [];
    for (const item of pending.snapshots) {
      let targetRoot = workspaceRoot;
      if (item.grantId) {
        const grantedPath = grants.get(item.grantId);
        if (!grantedPath) throw new Error("Folder access was revoked after this proposal was staged: " + item.displayPath);
        targetRoot = await fs.realpath(grantedPath);
        const grantStat = await fs.stat(targetRoot);
        if (!grantStat.isDirectory()) throw new Error("The authorized folder is no longer available: " + item.displayPath);
      }
      const absolute = path.resolve(targetRoot, item.path);
      const relative = path.relative(targetRoot, absolute);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("A proposed path escaped its authorized folder.");
      await assertParentInside(targetRoot, absolute);
      let currentHash = null;
      let originalContent = null;
      try {
        const leafStat = await fs.lstat(absolute);
        if (leafStat.isSymbolicLink()) throw new Error("Writing through symbolic links is not allowed.");
        const realExisting = await fs.realpath(absolute);
        const existingRelative = path.relative(targetRoot, realExisting);
        if (existingRelative.startsWith("..") || path.isAbsolute(existingRelative)) throw new Error("A destination symlink escaped its authorized folder.");
        const existingStat = await fs.stat(realExisting);
        if (!existingStat.isFile() || existingStat.size > MAX_PROPOSED_FILE_BYTES) throw new Error("A destination is not a safe regular file.");
        originalContent = await fs.readFile(realExisting);
        currentHash = crypto.createHash("sha256").update(originalContent).digest("hex");
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      if (currentHash !== item.originalHash) throw new Error("File changed since proposal was generated: " + (item.displayPath || item.path) + ". Generate a fresh proposal.");
      validated.push({ ...item, targetRoot, absolute, originalContent });
    }

    const recoverySnapshot = this.recoveryStore
      ? await this.recoveryStore.save({ workspaceRoot, files: validated })
      : null;
    const written = [];
    try {
      for (const item of validated) {
        await ensureParentInside(item.targetRoot, item.absolute);
        const temporary = item.absolute + ".localcoder-" + crypto.randomUUID() + ".tmp";
        try {
          await fs.writeFile(temporary, item.content, { encoding: "utf8", flag: "wx" });
          await fs.rename(temporary, item.absolute);
          written.push(item);
        } finally {
          await fs.rm(temporary, { force: true }).catch(() => {});
        }
      }
    } catch (error) {
      const rollbackFailures = [];
      for (const item of written.reverse()) {
        let rollbackTemporary = null;
        try {
          if (item.originalContent === null) await fs.unlink(item.absolute);
          else {
            rollbackTemporary = item.absolute + ".localcoder-rollback-" + crypto.randomUUID() + ".tmp";
            await fs.writeFile(rollbackTemporary, item.originalContent, { flag: "wx" });
            await fs.rename(rollbackTemporary, item.absolute);
          }
        } catch (rollbackError) {
          rollbackFailures.push(item.path + ": " + rollbackError.message);
        } finally {
          if (rollbackTemporary) await fs.rm(rollbackTemporary, { force: true }).catch(() => {});
        }
      }
      const rollbackMessage = rollbackFailures.length
        ? " Rollback could not restore: " + rollbackFailures.join("; ")
        : " Previously completed writes were rolled back.";
      throw new Error("Applying the proposal failed." + rollbackMessage + " " + error.message);
    }
    this.pending.delete(token);
    return { applied: validated.map(item => item.displayPath || item.path), recoverySnapshot };
  }
}

module.exports = { AgentEngine, validateRelativePath, validateProposal, extractJson, buildPrompt, collectWorkspaceContext, discoverWorkspaceFiles, requestTerms, scoreWorkspaceFile, assertParentInside, ensureParentInside };
