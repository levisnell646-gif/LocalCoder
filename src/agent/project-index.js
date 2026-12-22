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

module.exports = { detectLanguage, extractSymbols, extractImports, isTestFile, buildFileIndex };
