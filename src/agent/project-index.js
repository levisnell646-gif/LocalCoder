const path = require("node:path");
const crypto = require("node:crypto");

const SYMBOL_PATTERNS = [
  { language: "javascript", kind: "class", pattern: /^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/ },
  { language: "javascript", kind: "function", pattern: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/ },
  { language: "javascript", kind: "variable", pattern: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/ },
  { language: "python", kind: "class", pattern: /^\s*class\s+([A-Za-z_]\w*)/ },
  { language: "python", kind: "function", pattern: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/ },
  { language: "rust", kind: "type", pattern: /^\s*(?:pub\s+)?(?:struct|enum|trait|type)\s+([A-Za-z_]\w*)/ },
  { language: "rust", kind: "function", pattern: /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/ },
  { language: "go", kind: "function", pattern: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/ },
  { language: "go", kind: "type", pattern: /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/ },
  { language: "java", kind: "type", pattern: /^\s*(?:public\s+|private\s+|protected\s+)?(?:abstract\s+|final\s+)?(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/ },
  { language: "csharp", kind: "type", pattern: /^\s*(?:public\s+|internal\s+|private\s+)?(?:abstract\s+|sealed\s+|static\s+)?(?:class|interface|struct|enum|record)\s+([A-Za-z_]\w*)/ }
];

const IMPORT_PATTERNS = [
  /^\s*import\s+.*?\s+from\s+["']([^"']+)["']/,
  /^\s*(?:const|let|var)\s+.*?=\s*require\(["']([^"']+)["']\)/,
  /^\s*import\s+["']([^"']+)["']/,
  /^\s*from\s+([\w.]+)\s+import\s+/,
  /^\s*import\s+([\w.]+)/,
  /^\s*use\s+([\w:]+)/,
  /^\s*#include\s+[<"]([^>"]+)[>"]/,
  /^\s*using\s+([\w.]+);/
];

const JS_EXPORT_DECLARATION = /\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/g;
const JS_EXPORT_VARIABLE = /\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
const JS_EXPORT_LIST = /\bexport\s*\{([^}]*)\}/g;
const JS_MODULE_EXPORTS_OBJECT = /\bmodule\.exports\s*=\s*\{([^}]*)\}/g;
const JS_EXPORTS_PROPERTY = /\b(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/g;
const JS_COMMONJS_ALIAS = /\bmodule\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;/g;

function detectLanguage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return ({ ".js": "javascript", ".cjs": "javascript", ".mjs": "javascript", ".jsx": "javascript", ".ts": "javascript", ".tsx": "javascript", ".py": "python", ".rs": "rust", ".go": "go", ".java": "java", ".cs": "csharp", ".cpp": "cpp", ".cc": "cpp", ".h": "cpp", ".hpp": "cpp" })[ext] || "unknown";
}

function extractSymbols(filePath, content) {
  const language = detectLanguage(filePath);
  const patterns = SYMBOL_PATTERNS.filter(item => item.language === language);
  const symbols = [];
  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const item of patterns) {
      const match = line.match(item.pattern);
      if (match) symbols.push({ name: match[1], kind: item.kind, language, path: filePath, line: index + 1 });
    }
  });
  return symbols;
}

function extractImports(filePath, content) {
  const imports = [];
  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const pattern of IMPORT_PATTERNS) {
      const match = line.match(pattern);
      if (match) {
        imports.push({ source: match[1], path: filePath, line: index + 1 });
        break;
      }
    }
  });
  return imports;
}

function parseExportObjectFields(fields) {
  const names = [];
  for (const rawField of String(fields || "").split(",")) {
    const field = rawField.trim();
    if (!field) continue;
    const shorthand = /^([A-Za-z_$][\w$]*)$/.exec(field);
    if (shorthand) { names.push(shorthand[1]); continue; }
    const alias = /^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$/.exec(field);
    if (alias) names.push(alias[1]);
  }
  return names;
}

function extractExports(filePath, content) {
  if (detectLanguage(filePath) !== "javascript") return [];
  const source = String(content || "");
  const names = new Set();
  for (const match of source.matchAll(JS_EXPORT_DECLARATION)) names.add(match[1]);
  for (const match of source.matchAll(JS_EXPORT_VARIABLE)) names.add(match[1]);
  for (const match of source.matchAll(JS_EXPORT_LIST)) {
    for (const rawField of match[1].split(",")) {
      const field = rawField.trim();
      if (!field) continue;
      const alias = /^[A-Za-z_$][\w$]*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(field);
      if (alias) names.add(alias[1]);
      else if (/^[A-Za-z_$][\w$]*$/.test(field)) names.add(field);
    }
  }
  for (const match of source.matchAll(JS_MODULE_EXPORTS_OBJECT)) {
    for (const name of parseExportObjectFields(match[1])) names.add(name);
  }
  for (const match of source.matchAll(JS_EXPORTS_PROPERTY)) names.add(match[1]);
  for (const match of source.matchAll(JS_COMMONJS_ALIAS)) names.add(match[1]);
  return [...names];
}

function contentFingerprint(content) {
  return crypto.createHash("sha1").update(String(content ?? ""), "utf8").digest("hex");
}

function isTestFile(filePath) {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const base = path.basename(normalized);
  return /(^|\/)(__tests__|tests?|spec)\//.test(normalized) ||
    /(?:\.test|\.spec)\.[^.]+$/.test(base) ||
    /(^|\/)(test_[^/]+\.py)$/.test(normalized);
}

function indexEntryFor(file) {
  const content = String(file.content ?? "");
  const fingerprint = file.fingerprint || contentFingerprint(content);
  const exports = extractExports(file.path, content);
  const exported = new Set(exports);
  const symbols = extractSymbols(file.path, content).map(symbol =>
    exported.has(symbol.name) ? { ...symbol, exported: true } : symbol
  );
  return {
    path: file.path,
    language: detectLanguage(file.path),
    symbols,
    imports: extractImports(file.path, content),
    exports,
    isTest: isTestFile(file.path),
    fingerprint
  };
}

function buildFileIndex(files) {
  return files.map(file => indexEntryFor(file));
}

// Incremental index: unchanged files (same path and content fingerprint) reuse
// their previous symbols/imports without re-running the parsers. Changed or new
// files are re-indexed, and deleted files are dropped from the result.
function buildFileIndexIncremental(files, previousIndex = []) {
  const previousByPath = new Map((Array.isArray(previousIndex) ? previousIndex : [])
    .filter(entry => entry && typeof entry.path === "string")
    .map(entry => [entry.path, entry]));
  const stats = { reused: 0, reindexed: 0, removed: 0 };
  const index = files.map(file => {
    const content = String(file.content ?? "");
    const fingerprint = file.fingerprint || contentFingerprint(content);
    const previous = previousByPath.get(file.path);
    if (previous && previous.fingerprint === fingerprint) {
      stats.reused += 1;
      return { ...previous };
    }
    stats.reindexed += 1;
    return indexEntryFor({ ...file, fingerprint });
  });
  const currentPaths = new Set(files.map(file => file.path));
  for (const previousPath of previousByPath.keys()) {
    if (!currentPaths.has(previousPath)) stats.removed += 1;
  }
  return { index, stats };
}

function resolveLocalImport(importerPath, source, knownPaths) {
  if (typeof source !== "string" || !source.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importerPath.split(String.fromCharCode(92)).join("/")), source));
  const candidates = [base, ...[".js", ".cjs", ".mjs", ".jsx", ".ts", ".tsx", ".py", ".rs", ".go", ".java", ".cs", ".json"].map(ext => base + ext),
    ...["index.js", "index.ts", "__init__.py", "mod.rs"].map(name => path.posix.join(base, name))];
  return candidates.find(candidate => knownPaths.has(candidate)) || null;
}

function buildDependencyGraph(files) {
  const knownPaths = new Set(files.map(file => file.path.split(String.fromCharCode(92)).join("/")));
  const nodes = files.map(file => file.path.split(String.fromCharCode(92)).join("/"));
  const edges = [];
  for (const file of files) {
    const importer = file.path.split(String.fromCharCode(92)).join("/");
    for (const item of extractImports(importer, file.content)) {
      const target = resolveLocalImport(importer, item.source, knownPaths);
      if (target) edges.push({ from: importer, to: target, line: item.line, source: item.source });
    }
  }
  const dependents = new Map(nodes.map(node => [node, []]));
  for (const edge of edges) dependents.get(edge.to)?.push(edge.from);
  return { nodes, edges, dependents: Object.fromEntries([...dependents].map(([key, value]) => [key, value.sort()])) };
}

function selectRelevantTests(files, changedPaths) {
  if (!Array.isArray(changedPaths) || !changedPaths.length || changedPaths.some(item => typeof item !== "string")) {
    throw new Error("At least one changed relative file path is required.");
  }
  const normalizedChanges = new Set(changedPaths.map(item => {
    const normalized = item.split(String.fromCharCode(92)).join("/");
    return normalized.startsWith("./") ? normalized.slice(2) : normalized;
  }));
  const graph = buildDependencyGraph(files);
  const selected = [];
  const reasons = [];
  for (const file of files.filter(item => isTestFile(item.path))) {
    const testPath = file.path.split(String.fromCharCode(92)).join("/");
    const queue = [testPath];
    const visited = new Set();
    const related = new Set();
    while (queue.length && visited.size < 500) {
      const current = queue.shift();
      if (visited.has(current)) continue;
      visited.add(current);
      for (const edge of graph.edges.filter(item => item.from === current)) {
        if (normalizedChanges.has(edge.to)) related.add(edge.to);
        if (!visited.has(edge.to)) queue.push(edge.to);
      }
    }
    const stems = [...normalizedChanges].filter(changed => {
      const base = path.posix.basename(changed).split(".").slice(0, -1).join(".").toLowerCase();
      const testBase = path.posix.basename(testPath).toLowerCase();
      return base.length > 2 && testBase.includes(base);
    });
    if (related.size || stems.length) {
      selected.push(testPath);
      reasons.push({ path: testPath, relatedFiles: [...new Set([...related, ...stems])], method: related.size ? "resolved-import-graph" : "filename-heuristic" });
    }
  }
  const fallback = selected.length === 0;
  const filesToRun = fallback ? files.filter(item => isTestFile(item.path)).map(item => item.path.split(String.fromCharCode(92)).join("/")) : selected;
  return { files: filesToRun, reasons, fallbackToAllTests: fallback, method: "heuristic-import-and-filename", note: "Selection is advisory. Run the project's full test suite before final approval." };
}

module.exports = {
  detectLanguage,
  extractSymbols,
  extractImports,
  extractExports,
  contentFingerprint,
  isTestFile,
  buildFileIndex,
  buildFileIndexIncremental,
  resolveLocalImport,
  buildDependencyGraph,
  selectRelevantTests
};
