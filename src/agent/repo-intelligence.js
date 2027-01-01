'use strict';

// Repository intelligence — Aider-inspired ranked context selection.
//
// Builds a repository map from the symbol graph and edit history, then:
//   1. Selects the most relevant files for a given request (ranked by symbol
//      proximity, dependency depth, and recent edit frequency).
//   2. Performs cross-file semantic retrieval (symbols used in the request
//      traced to their definitions and callers).
//   3. Analyzes change impact: given a set of changed files, identifies which
//      other files are likely affected.
//   4. Produces minimal, targeted context windows for the model.
//
// Uses source-analysis.js (TypeScript AST) and project-index.js (regex-based
// multi-language fallback). No new heavy dependencies required.

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { analyze: analyzeSource, createIndex } = require('./source-analysis');
const { extractSymbols, extractImports } = require('./project-index');

const MAX_REPO_FILES = 500;
const MAX_CONTEXT_FILES = 12;
const MAX_FILE_BYTES = 200_000;
const MAX_SNIPPET_LINES = 60;

// ── Repository Map ─────────────────────────────────────────────────────────────

class RepositoryMap {
  constructor() {
    this._files = new Map();       // relPath -> { content, hash, symbols, imports, exports, language }
    this._symbolIndex = new Map(); // symbolName -> Set<relPath>
    this._importGraph = new Map(); // relPath -> Set<relPath> (direct deps)
    this._reverseGraph = new Map();// relPath -> Set<relPath> (dependents)
    this._editHistory = new Map(); // relPath -> { count, lastAt }
    this._tsIndex = createIndex();
    this._lastBuiltAt = null;
  }

  // Build or refresh the map from a workspace directory
  async build(workspaceRoot) {
    const realRoot = await fs.realpath(workspaceRoot);
    const fileMap = new Map();
    await _walk(realRoot, '', fileMap);
    return this.indexObserved(new Map([...fileMap].map(([p,v])=>[p,v.content])));
  }

  indexObserved(sources) {
    const fileMap=new Map();
    for(const [p,content] of sources){
      if(fileMap.size>=MAX_REPO_FILES)break;
      if(typeof content!=='string'||content.length>MAX_FILE_BYTES||!_isSourceFile(p)||p.split('/').some(part=>!part||part.startsWith('.')||part==='node_modules'))continue;
      fileMap.set(p,{content});
    }

    // Update TypeScript index for JS/TS files
    const tsFiles = new Map();
    for (const [relPath, { content }] of fileMap) {
      if (/\.[cm]?[jt]sx?$/.test(relPath)) tsFiles.set(relPath, content);
    }
    const tsIndex = this._tsIndex(tsFiles);

    // Parse each file
    for (const [relPath, { content }] of fileMap) {
      const hash = crypto.createHash('sha256').update(content).digest('hex');
      const cached = this._files.get(relPath);
      if (cached?.hash === hash) continue; // unchanged

      const language = _detectLanguage(relPath);
      let symbols, imports, exportedNames;

      if (tsIndex.entries.has(relPath)) {
        const data = tsIndex.entries.get(relPath);
        symbols = data.definitions.map(d => ({ name: d.name, kind: 'function', line: d.line }));

        imports = data.imports.filter(s => s.startsWith('.')).map(s => ({ source: s }));
        exportedNames = data.exports;
      } else {
        symbols = extractSymbols(relPath, content);
        imports = extractImports(relPath, content);
        exportedNames = extractExports ? extractExports(relPath, content) : [];
      }

      this._files.set(relPath, { content, hash, symbols, imports, exportedNames, language, relPath, size: content.length });
    }

    // Remove deleted files
    for (const relPath of this._files.keys()) {
      if (!fileMap.has(relPath)) this._files.delete(relPath);
    }

    // Rebuild symbol and import graphs
    this._rebuildGraphs();
    this._lastBuiltAt = Date.now();

    return { filesIndexed: this._files.size, lastBuiltAt: this._lastBuiltAt };
  }

  _rebuildGraphs(realRoot) {
    this._symbolIndex.clear();
    this._importGraph.clear();
    this._reverseGraph.clear();

    for (const [relPath, file] of this._files) {
      // Symbol index
      for (const sym of file.symbols || []) {
        if (!this._symbolIndex.has(sym.name)) this._symbolIndex.set(sym.name, new Set());
        this._symbolIndex.get(sym.name).add(relPath);
      }

      // Import graph
      const deps = new Set();
      for (const imp of file.imports || []) {
        const source = String(imp.source || imp || '');
        if (!source.startsWith('.')) continue;
        const resolved = _resolveImport(relPath, source, this._files);
        if (resolved) {
          deps.add(resolved);
          if (!this._reverseGraph.has(resolved)) this._reverseGraph.set(resolved, new Set());
          this._reverseGraph.get(resolved).add(relPath);
        }
      }
      this._importGraph.set(relPath, deps);
    }
  }

  recordEdit(relPath) {
    const key = relPath.replace(/\\/g, '/');
    const existing = this._editHistory.get(key) || { count: 0, lastAt: 0 };
    this._editHistory.set(key, { count: existing.count + 1, lastAt: Date.now() });
  }

  // ── Context selection ───────────────────────────────────────────────────────

  // Select the most relevant files for a given request text.
  // Returns ranked array of { relPath, score, reason, snippet }.
  selectContext(requestText, { maxFiles = MAX_CONTEXT_FILES, mentionedFiles = [], mentionedSymbols = [] } = {}) {
    const scores = new Map();

    const addScore = (relPath, delta, reason) => {
      const existing = scores.get(relPath) || { score: 0, reasons: [] };
      existing.score += delta;
      existing.reasons.push(reason);
      scores.set(relPath, existing);
    };

    // Directly mentioned files get highest priority
    for (const f of mentionedFiles) {
      const resolved = _normalizeRelPath(f);
      if (this._files.has(resolved)) addScore(resolved, 100, 'mentioned');
    }

    // Extract symbols from request text
    const requestSymbols = new Set([
      ...mentionedSymbols,
      ..._extractIdentifiers(requestText)
    ]);

    // Files defining/exporting mentioned symbols
    for (const sym of requestSymbols) {
      const files = this._symbolIndex.get(sym);
      if (!files) continue;
      for (const relPath of files) {
        const isExported = this._files.get(relPath)?.exportedNames?.includes(sym);
        addScore(relPath, isExported ? 20 : 10, 'defines-' + sym);
      }
    }

    // Dependencies of already-scored files
    for (const [relPath] of [...scores.entries()].filter(([, v]) => v.score >= 20)) {
      const deps = this._importGraph.get(relPath) || new Set();
      for (const dep of deps) addScore(dep, 5, 'imported-by-' + path.basename(relPath));
      const callers = this._reverseGraph.get(relPath) || new Set();
      for (const caller of callers) addScore(caller, 3, 'imports-' + path.basename(relPath));
    }

    // Recent edits
    for (const [relPath, hist] of this._editHistory) {
      if (this._files.has(relPath)) {
        const recency = Math.max(0, 1 - (Date.now() - hist.lastAt) / (7 * 86_400_000));
        addScore(relPath, recency * 8, 'recently-edited');
      }
    }

    // Keyword match in file content
    const keywords = _extractKeywords(requestText);
    for (const [relPath, file] of this._files) {
      if (scores.has(relPath)) continue; // already scored
      let hits = 0;
      for (const kw of keywords) {
        if (file.content.includes(kw)) hits++;
      }
      if (hits >= 2) addScore(relPath, hits * 2, 'keyword-match');
    }

    return [...scores.entries()]
      .sort(([, a], [, b]) => b.score - a.score)
      .slice(0, maxFiles)
      .map(([relPath, { score, reasons }]) => {
        const file = this._files.get(relPath);
        return {
          relPath,
          score: Number(score.toFixed(1)),
          reason: reasons.slice(0, 3).join(', '),
          language: file?.language || 'unknown',
          size: file?.size || 0,
          symbols: (file?.symbols || []).map(s => s.name).slice(0, 10),
          exports: (file?.exportedNames || []).slice(0, 10)
        };
      });
  }

  // ── Change-impact analysis ──────────────────────────────────────────────────

  // Given changed files, return all files that might be affected.
  analyzeImpact(changedRelPaths) {
    const changed = new Set(changedRelPaths.map(p => _normalizeRelPath(p)));
    const impacted = new Set([...changed]);
    const frontier = [...changed];

    // BFS through reverse dependency graph
    while (frontier.length) {
      const f = frontier.pop();
      const callers = this._reverseGraph.get(f) || new Set();
      for (const caller of callers) {
        if (!impacted.has(caller)) {
          impacted.add(caller);
          frontier.push(caller);
        }
      }
    }

    // Classify impact
    const direct = [...changed];
    const transitive = [...impacted].filter(f => !changed.has(f));
    return { direct, transitive, total: impacted.size };
  }

  // ── Cross-file symbol resolution ─────────────────────────────────────────────

  // Find where a symbol is defined and all files that use it.
  resolveSymbol(symbolName) {
    const definitions = [];
    const usages = [];
    const name = String(symbolName || '').trim();
    if (!name) return { definitions, usages };

    for (const [relPath, file] of this._files) {
      const sym = (file.symbols || []).find(s => s.name === name);
      if (sym) definitions.push({ relPath, line: sym.line, kind: sym.kind });

      // Check if this file imports or calls the symbol
      const content = file.content;
      const pattern = new RegExp('\\b' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b');
      if (pattern.test(content) && !definitions.some(d => d.relPath === relPath)) {
        // Count occurrences
        const matches = content.match(new RegExp(pattern.source, 'g'));
        if (matches && matches.length >= 1) usages.push({ relPath, occurrences: matches.length });
      }
    }

    return { definitions, usages: usages.slice(0, 20) };
  }

  // ── Minimal context window builder ───────────────────────────────────────────

  // Build a compact, model-ready context string from ranked file list.
  buildContextWindow(rankedFiles, { maxChars = 20000, includeSnippets = true } = {}) {
    const lines = ['=== Repository Context ==='];
    let charCount = 0;
    const hard = maxChars * 0.9;

    for (const { relPath, score, reason } of rankedFiles) {
      const file = this._files.get(relPath);
      if (!file) continue;

      const header = `\n--- ${relPath} (score ${score}, ${reason}) ---\n`;
      if (charCount + header.length > hard) break;
      charCount += header.length;
      lines.push(header);

      if (includeSnippets) {
        const snippet = _extractRelevantSnippet(file.content, MAX_SNIPPET_LINES);
        if (charCount + snippet.length > hard) {
          const truncated = snippet.slice(0, hard - charCount);
          lines.push(truncated + '\n[truncated]');
          charCount += truncated.length;
          break;
        }
        charCount += snippet.length;
        lines.push(snippet);
      } else {
        // Just list exports and symbols
        const summary = `Exports: ${(file.exportedNames || []).join(', ')}\nSymbols: ${(file.symbols || []).map(s => s.name).join(', ')}`;
        lines.push(summary);
        charCount += summary.length;
      }
    }

    return lines.join('');
  }

  stats() {
    return {
      files: this._files.size,
      symbols: this._symbolIndex.size,
      edges: [...this._importGraph.values()].reduce((n, s) => n + s.size, 0),
      editedFiles: this._editHistory.size,
      lastBuiltAt: this._lastBuiltAt
    };
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function _walk(root, rel, fileMap) {
  if (fileMap.size >= MAX_REPO_FILES) return;
  let entries;
  try { entries = await fs.readdir(path.join(root, rel || '.'), { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith('.') || name === 'node_modules' || name === '__pycache__' || name === '.git') continue;
    if (name.endsWith('.bak') || name.endsWith('.tmp')) continue;
    const childRel = rel ? rel + '/' + name : name;
    if (entry.isDirectory()) {
      await _walk(root, childRel, fileMap);
    } else if (entry.isFile() && _isSourceFile(name)) {
      try {
        const absolute = path.join(root, childRel);
        const stat = await fs.stat(absolute);
        if (stat.size > MAX_FILE_BYTES) continue;
        const content = await fs.readFile(absolute, 'utf8');
        fileMap.set(childRel, { content });
      } catch {}
    }
  }
}

function _isSourceFile(name) {
  return /\.(js|cjs|mjs|ts|tsx|jsx|py|rs|go|java|cs|css|html|json|md)$/i.test(name);
}

function _detectLanguage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = { '.js': 'javascript', '.cjs': 'javascript', '.mjs': 'javascript', '.ts': 'typescript', '.tsx': 'typescript', '.jsx': 'javascript', '.py': 'python', '.rs': 'rust', '.go': 'go', '.java': 'java', '.cs': 'csharp' };
  return map[ext] || 'unknown';
}

function _normalizeRelPath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function _resolveImport(fromFile, source, files) {
  const dir = path.posix.dirname(_normalizeRelPath(fromFile));
  const base = path.posix.normalize(dir + '/' + source.replace(/\\/g, '/'));
  for (const suffix of ['', '.js', '.cjs', '.mjs', '.ts', '/index.js', '/index.ts', '/index.cjs']) {
    const candidate = base + suffix;
    if (files.has(candidate)) return candidate;
    const lower = candidate.toLowerCase();
    for (const key of files.keys()) if (key.toLowerCase() === lower) return key;
  }
  return null;
}

function _extractIdentifiers(text) {
  const identifiers = new Set();
  for (const match of String(text || '').matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]{2,})\b/g)) {
    const name = match[1];
    if (!/^(the|and|for|with|that|this|from|into|file|code|test|class|function|const|let|var|return|import|export|require|module|async|await|true|false|null|undefined)$/.test(name.toLowerCase())) {
      identifiers.add(name);
    }
  }
  return [...identifiers].slice(0, 50);
}

function _extractKeywords(text) {
  return _extractIdentifiers(text).filter(id => id.length >= 4);
}

function _extractRelevantSnippet(content, maxLines) {
  const lines = String(content || '').split(/\r?\n/);
  if (lines.length <= maxLines) return content;
  // Prefer the first N lines (usually the most important: imports, exports, top-level declarations)
  return lines.slice(0, maxLines).join('\n') + '\n[... ' + (lines.length - maxLines) + ' more lines ...]';
}

// Re-export extractExports for callers that import it from here
function extractExports(filePath, content) {
  const names = [];
  const lines = String(content || '').split(/\r?\n/);
  for (const line of lines) {
    const m1 = /module\.exports\s*=\s*\{([^}]*)\}/.exec(line);
    if (m1) { for (const f of m1[1].split(',')) { const n = /^\s*([A-Za-z_$][\w$]*)/.exec(f.trim()); if (n) names.push(n[1]); } }
    const m2 = /exports\.([A-Za-z_$][\w$]*)\s*=/.exec(line);
    if (m2) names.push(m2[1]);
    const m3 = /module\.exports\.([A-Za-z_$][\w$]*)\s*=/.exec(line);
    if (m3) names.push(m3[1]);
    const m4 = /^export\s+(?:const|let|var|function|class|default)\s+([A-Za-z_$][\w$]*)/.exec(line.trim());
    if (m4) names.push(m4[1]);
  }
  return [...new Set(names)];
}

// ── Singleton factory ─────────────────────────────────────────────────────────

let _singleton = null;
function getRepoMap() {
  if (!_singleton) _singleton = new RepositoryMap();
  return _singleton;
}

module.exports = { RepositoryMap, getRepoMap, extractExports };
