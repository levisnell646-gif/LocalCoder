const fs = require("node:fs/promises");
const path = require("node:path");
const { selectRelevantTests } = require("./project-index");

const MAX_INDEX_FILES = 1200;
const MAX_INDEX_DIRECTORIES = 500;
const MAX_INDEX_BYTES = 2_000_000;
const MAX_FILE_BYTES = 80_000;
const SOURCE_PATTERN = /\.(js|cjs|mjs|ts|tsx|jsx|py|rs|go|java|cs|json)$/i;
const IGNORED_DIRECTORIES = new Set([
  "node_modules", ".git", "dist", "build", "coverage", ".next",
  "vendor", "target", "venv", ".venv", "out", "release"
]);

async function collectWorkspaceSourceFiles(workspaceRoot, limits = {}) {
  const root = await fs.realpath(workspaceRoot);
  const maxFiles = Number.isInteger(limits.maxFiles)
    ? Math.max(1, Math.min(limits.maxFiles, MAX_INDEX_FILES)) : MAX_INDEX_FILES;
  const maxDirectories = Number.isInteger(limits.maxDirectories)
    ? Math.max(1, Math.min(limits.maxDirectories, MAX_INDEX_DIRECTORIES)) : MAX_INDEX_DIRECTORIES;
  const maxBytes = Number.isInteger(limits.maxBytes)
    ? Math.max(1, Math.min(limits.maxBytes, MAX_INDEX_BYTES)) : MAX_INDEX_BYTES;
  const files = [];
  const queue = [{ absolute: root, relative: "" }];
  let visitedDirectories = 0;
  let indexedBytes = 0;
  let truncated = false;

  while (queue.length && files.length < maxFiles && visitedDirectories < maxDirectories && indexedBytes < maxBytes) {
    const current = queue.shift();
    visitedDirectories += 1;
    let entries;
    try { entries = await fs.readdir(current.absolute, { withFileTypes: true }); }
    catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || IGNORED_DIRECTORIES.has(entry.name)) continue;
      const absolute = path.join(current.absolute, entry.name);
      const relative = current.relative ? current.relative + "/" + entry.name : entry.name;
      if (entry.isDirectory()) {
        queue.push({ absolute, relative });
        continue;
      }
      // Dirent.isFile excludes symlinks, so this index never follows linked trees.
      if (!entry.isFile() || !SOURCE_PATTERN.test(entry.name)) continue;
      if (files.length >= maxFiles || indexedBytes >= maxBytes) { truncated = true; break; }
      try {
        const stat = await fs.stat(absolute);
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES || indexedBytes + stat.size > maxBytes) continue;
        const content = await fs.readFile(absolute, "utf8");
        files.push({ path: relative, content });
        indexedBytes += stat.size;
      } catch {}
    }
  }

  if (queue.length || files.length >= maxFiles || visitedDirectories >= maxDirectories || indexedBytes >= maxBytes) truncated = true;
  return { files, scannedFiles: files.length, visitedDirectories, indexedBytes, truncated };
}

async function recommendRelevantTests(workspaceRoot, changedPaths) {
  if (!Array.isArray(changedPaths) || !changedPaths.length || changedPaths.some(item => typeof item !== "string")) {
    throw new Error("At least one changed workspace file is required for test recommendations.");
  }
  const normalized = changedPaths.map(item => item.replace(/\\/g, "/")).filter(item =>
    item && !item.startsWith("@external/") && !item.startsWith("/") && !/^[a-zA-Z]:/.test(item)
  );
  if (!normalized.length) {
    return {
      files: [], reasons: [], fallbackToAllTests: false, method: "not-applicable",
      scannedFiles: 0, truncated: false,
      note: "No selected-workspace files changed. Separately authorized folder changes need their own project checks."
    };
  }
  const scan = await collectWorkspaceSourceFiles(workspaceRoot);
  const selection = selectRelevantTests(scan.files, normalized);
  return {
    ...selection,
    scannedFiles: scan.scannedFiles,
    truncated: scan.truncated,
    note: selection.note + (scan.truncated ? " The project index reached its safety limit, so recommendations may be incomplete." : "")
  };
}

module.exports = { collectWorkspaceSourceFiles, recommendRelevantTests };
