const path = require("node:path");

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

function isTestFile(filePath) {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const base = path.basename(normalized);
  return /(^|\/)(__tests__|tests?|spec)\//.test(normalized) ||
    /(?:\.test|\.spec)\.[^.]+$/.test(base) ||
    /(^|\/)(test_[^/]+\.py)$/.test(normalized);
}

function buildFileIndex(files) {
  return files.map(file => ({
    path: file.path,
    language: detectLanguage(file.path),
    symbols: extractSymbols(file.path, file.content),
    imports: extractImports(file.path, file.content),
    isTest: isTestFile(file.path)
  }));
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

module.exports = { detectLanguage, extractSymbols, extractImports, isTestFile, buildFileIndex, resolveLocalImport, buildDependencyGraph, selectRelevantTests };
