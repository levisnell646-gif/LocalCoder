// Argument normalization and canonical tool-call signatures.
// Normalization is deliberately narrow: it renames well-known aliases to the
// canonical key only when the canonical key is missing, and coerces numeric
// strings for integer fields. All semantic validation still happens in the
// tool executor, and no workspace or approval boundary is relaxed.

const TOP_LEVEL_ALIASES = {
  list_files: { dir: "path", directory: "path", folder: "path", filepath: "path", file_path: "path" },
  read_file: { file: "path", filename: "path", file_name: "path", filepath: "path", file_path: "path" },
  read_file_range: {
    file: "path", filename: "path", file_name: "path", filepath: "path", file_path: "path",
    start_line: "startLine", start: "startLine", from: "startLine",
    end_line: "endLine", end: "endLine", to: "endLine"
  },
  search_files: { q: "query", term: "query", text: "query", pattern: "query", needle: "query", dir: "path", directory: "path", folder: "path" },
  find_symbol: { name: "query", symbol: "query", q: "query", term: "query" },
  find_references: { name: "query", symbol: "query", q: "query", term: "query" },
  inspect_imports: { file: "path", filename: "path", file_path: "path" },
  select_relevant_tests: { files: "paths", changedPaths: "paths", changed_paths: "paths", filePaths: "paths" },
  web_search: { q: "query", query_text: "query" },
  search_memory: { q: "query", topic: "query", concept: "query" },
  remember_fact: { fact: "text", content: "text", note: "text" },
  run_tests: { cmd: "command" },
  validate_proposal: { cmd: "command" },
  run_project_script: { name: "script", scriptName: "script", script_name: "script" },
  propose_changes: { files: "changes", summary_text: "summary" },
  propose_edits: { files: "changes", summary_text: "summary" }
};

const INTEGER_FIELDS = {
  read_file_range: ["startLine", "endLine"],
  web_search: ["limit"]
};

const CHANGE_ALIASES = {
  path: ["file", "filename", "file_name", "filepath", "file_path"],
  content: ["contents", "file_content", "fileContent", "code", "text"],
  edits: ["changes"]
};

const EDIT_ALIASES = {
  find: ["old", "old_string", "oldString", "search", "match", "target"],
  replace: ["new", "new_string", "newString", "replacement", "replacement_text"],
  expectedOccurrences: ["expected_occurrences", "occurrences", "count"]
};

function invertAliasMap(map) {
  const inverted = {};
  for (const [canonical, aliases] of Object.entries(map)) {
    for (const alias of aliases) inverted[alias] = canonical;
  }
  return inverted;
}

const CHANGE_ALIAS_MAP = invertAliasMap(CHANGE_ALIASES);
const EDIT_ALIAS_MAP = invertAliasMap(EDIT_ALIASES);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function renameAliases(target, aliasMap) {
  if (!isPlainObject(target) || !aliasMap) return target;
  const result = { ...target };
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (result[canonical] === undefined && result[alias] !== undefined) {
      result[canonical] = result[alias];
      delete result[alias];
    }
  }
  return result;
}

function coerceInteger(value) {
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^\s*-?\d+\s*$/.test(value)) return Number.parseInt(value, 10);
  return value;
}

function normalizeChanges(value) {
  let changes = value;
  if (typeof changes === "string") {
    try { changes = JSON.parse(changes); } catch { return value; }
  }
  if (!Array.isArray(changes)) return changes;
  return changes.map(change => {
    if (!isPlainObject(change)) return change;
    let normalized = renameAliases(change, CHANGE_ALIAS_MAP);
    if (Array.isArray(normalized.edits)) {
      normalized = {
        ...normalized,
        edits: normalized.edits.map(edit => {
          if (!isPlainObject(edit)) return edit;
          const renamed = renameAliases(edit, EDIT_ALIAS_MAP);
          if (renamed.expectedOccurrences !== undefined) {
            renamed.expectedOccurrences = coerceInteger(renamed.expectedOccurrences);
          }
          return renamed;
        })
      };
    }
    return normalized;
  });
}

function normalizeToolArguments(toolName, args) {
  if (args === undefined || args === null) return {};
  if (!isPlainObject(args)) return args;
  let normalized = renameAliases(args, TOP_LEVEL_ALIASES[toolName]);
  for (const field of INTEGER_FIELDS[toolName] || []) {
    if (normalized[field] !== undefined) normalized[field] = coerceInteger(normalized[field]);
  }
  if (toolName === "propose_changes" || toolName === "propose_edits") {
    if (normalized.changes !== undefined) normalized = { ...normalized, changes: normalizeChanges(normalized.changes) };
  }
  if (toolName === "select_relevant_tests" && typeof normalized.paths === "string") {
    normalized = { ...normalized, paths: [normalized.paths] };
  }
  if (toolName === "remember_fact" && typeof normalized.tags === "string") {
    normalized = { ...normalized, tags: [normalized.tags] };
  }
  if (toolName === "find_references" && normalized.path !== undefined && normalized.query === undefined && normalized.path) {
    // Leave as-is; a missing query is a real validation error.
  }
  return normalized;
}

function canonicalizeValue(value, depth = 0) {
  if (depth > 12) return value;
  if (Array.isArray(value)) return value.map(item => canonicalizeValue(item, depth + 1));
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalizeValue(value[key], depth + 1)]));
  }
  return value;
}

function canonicalToolSignature(toolName, args) {
  const normalized = normalizeToolArguments(toolName, args);
  let serialized;
  try { serialized = JSON.stringify(canonicalizeValue(normalized)); }
  catch { serialized = String(normalized); }
  return toolName + ":" + serialized;
}

module.exports = {
  normalizeToolArguments,
  canonicalizeValue,
  canonicalToolSignature,
  TOP_LEVEL_ALIASES,
  CHANGE_ALIASES,
  EDIT_ALIASES
};
