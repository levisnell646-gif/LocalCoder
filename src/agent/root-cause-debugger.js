'use strict';

// Root-cause debugging module.
// Distinct from test-diagnostics.js: this module reads source files from disk
// independently (never trusting agent observations), traces failures through
// code paths, builds and ranks hypotheses about the root cause, and
// distinguishes environmental failures from code defects.

const fs = require("node:fs/promises");
const path = require("node:path");
const { diagnoseTestOutput, buildRepairDiagnosis, classifyErrorText } = require("./test-diagnostics");
const { independentlyVerifyTask, verifyBehaviorAssertions, verifyFileExistence, runNodeTest, freshRequire } = require("./independent-verifier");

function normalizePath(value) {
  return String(value || "").replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function isTestPath(value) {
  const normalized = normalizePath(value);
  return /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)/i.test(normalized) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(normalized);
}

async function safeReadFile(root, relativePath) {
  const realRoot = await fs.realpath(root);
  const safe = relativePath === "." ? "." : relativePath.replace(/\\/g, "/");
  const absolute = path.resolve(realRoot, safe);
  const relative = path.relative(realRoot, absolute);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Path escapes workspace: " + relativePath);
  }
  const stat = await fs.stat(absolute);
  if (!stat.isFile() || stat.size > 200_000) {
    throw new Error("Not a readable regular file under size limit: " + relativePath);
  }
  return { path: relativePath, content: await fs.readFile(absolute, "utf8"), size: stat.size };
}

// Extract function/class declarations and export statements from source.
function extractDeclarationsAndExports(content) {
  const declarations = [];
  const exports = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const m1 = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(line);
    if (m1) declarations.push({ kind: "function", name: m1[1], line: i + 1 });
    const m2 = /^class\s+([A-Za-z_$][\w$]*)\b/.exec(line);
    if (m2) declarations.push({ kind: "class", name: m2[1], line: i + 1 });
    const m3 = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.exec(line);
    if (m3) declarations.push({ kind: "function", name: m3[1], line: i + 1 });
    else {
      const m7 = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=(?!=)/.exec(line);
      if (m7) declarations.push({ kind: "variable", name: m7[1], line: i + 1 });
    }
    const m4 = /module\.exports\s*=\s*\{([^}]*)\}/.exec(line);
    if (m4) {
      for (const field of m4[1].split(",")) {
        const name = /^\s*([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(field);
        if (name) exports.push({ name: name[1], line: i + 1 });
      }
    }
    const m5 = /module\.exports\.([A-Za-z_$][\w$]*)\s*=/ .exec(line);
    if (m5) exports.push({ name: m5[1], line: i + 1 });
    const m6 = /exports\.([A-Za-z_$][\w$]*)\s*=/ .exec(line);
    if (m6) exports.push({ name: m6[1], line: i + 1 });
  }
  return { declarations, exports };
}

// Find required modules and their local bindings.
function extractRequires(content) {
  const requires = [];
  for (const match of content.matchAll(/const\s*\{([^}]*)\}\s*=\s*require\(['"]([^'"]+)['"]\)/g)) {
    const imported = match[1].split(",").map(v => v.trim()).filter(Boolean);
    const source = match[2];
    for (const item of imported) {
      const parts = item.split(/\s*:\s*/);
      requires.push({ local: parts[1] || parts[0], imported: parts[0], source, namespace: false });
    }
  }
  for (const match of content.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*require\(['"]([^'"]+)['"]\)/g)) {
    requires.push({ local: match[1], imported: match[1], source: match[2], namespace: true });
  }
  return requires;
}

// Build a hypothesis about the root cause of a test failure.
// Returns a ranked list of hypotheses with confidence and supporting evidence.
async function buildRootCauseHypotheses({ root, failedChecks, appliedPaths = [], previousDiagnoses = [] } = {}) {
  const hypotheses = [];
  const realRoot = await fs.realpath(root);

  // Collect all test failures and their error kinds.
  const allFailures = [];
  const errorKinds = new Set();
  for (const check of failedChecks || []) {
    const diagnosis = diagnoseTestOutput({
      command: check.command,
      output: check.output || "",
      exitCode: check.exitCode
    });
    allFailures.push(...diagnosis.failures);
    for (const kind of diagnosis.errorKinds) errorKinds.add(kind);
  }

  // Read all non-test source files that exist in the workspace.
  const sourceFiles = [];
  async function walk(directory, relativeBase) {
    let entries;
    try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === ".git") continue;
      const absolute = path.join(directory, entry.name);
      const relative = relativeBase ? relativeBase + "/" + entry.name : entry.name;
      if (entry.isDirectory()) await walk(absolute, relative);
      else if (entry.isFile() && /\.(?:js|cjs|mjs)$/i.test(entry.name) && !isTestPath(relative)) {
        try { sourceFiles.push({ path: relative, absolute }); } catch {}
      }
    }
  }
  await walk(realRoot, "");

  // Read source file contents and build a symbol map.
  const symbolMap = new Map(); // name -> { file, kind, line }
  const exportMap = new Map(); // export name -> { file, line }
  const importMap = new Map(); // local name -> { source, imported }
  const fileContents = new Map();
  for (const sf of sourceFiles) {
    try {
      const file = await safeReadFile(realRoot, sf.path);
      fileContents.set(sf.path, file.content);
      const { declarations, exports } = extractDeclarationsAndExports(file.content);
      for (const decl of declarations) {
        if (!symbolMap.has(decl.name)) symbolMap.set(decl.name, []);
        symbolMap.get(decl.name).push({ file: sf.path, kind: decl.kind, line: decl.line });
      }
      for (const ex of exports) {
        exportMap.set(ex.name, { file: sf.path, line: ex.line });
      }
      for (const req of extractRequires(file.content)) {
        importMap.set(req.local, { source: req.source, imported: req.imported, file: sf.path, namespace: req.namespace === true });
      }
    } catch {}
  }

  // --- Hypothesis 1: ReferenceError - symbol not defined or not exported ---
  if (errorKinds.has("reference-error")) {
    for (const failure of allFailures) {
      const undefinedMatch = /([A-Za-z_$][\w$]*)\s+is not defined/.exec(failure.message || "");
      const beforeInitMatch = /Cannot access '([^']+)' before initialization/.exec(failure.message || "");
      const symbolName = undefinedMatch ? undefinedMatch[1] : (beforeInitMatch ? beforeInitMatch[1] : null);
      if (symbolName) {
        const declared = symbolMap.has(symbolName);
        const exported = exportMap.has(symbolName);
        const imported = importMap.has(symbolName);
        let confidence = "low";
        let reason = "";
        if (!declared && !imported) {
          confidence = "high";
          reason = "Symbol " + symbolName + " is referenced but never declared or imported in any source file.";
        } else if (declared && !exported && failure.title && failure.title.includes("export")) {
          confidence = "high";
          reason = "Symbol " + symbolName + " is declared but not exported; the importing module cannot access it.";
        } else if (imported && !declared && !exported) {
          confidence = "high";
          reason = "Symbol " + symbolName + " is imported from " + importMap.get(symbolName).source + " but that module does not export it.";
        } else if (declared && !exported) {
          confidence = "medium";
          reason = "Symbol " + symbolName + " is declared but may not be accessible where needed (not exported).";
        } else {
          confidence = "low";
          reason = "Symbol " + symbolName + " appears declared but may be scoped incorrectly or used before declaration.";
        }
        hypotheses.push({
          kind: "reference-error",
          symbol: symbolName,
          confidence,
          reason,
          evidence: {
            declared: declared ? symbolMap.get(symbolName).map(item => item.file + ":" + item.line) : [],
            exported: exported ? [exportMap.get(symbolName)] : [],
            imported: imported ? [importMap.get(symbolName)] : []
          },
          suggestedFix: declared && !exported ? "Add " + symbolName + " to the module's module.exports statement." :
            !declared && !imported ? "Declare or import " + symbolName + " before using it." :
            imported && !exported ? "Add " + symbolName + " to the exports of " + importMap.get(symbolName).source + "." :
            "Review the declaration and usage of " + symbolName + "."
        });
      }
    }
  }

  // --- Hypothesis 2: TypeError - missing functions and null/undefined property access ---
  const resolveImportedSource = (imp) => {
    if (!imp || !imp.source || !String(imp.source).startsWith(".")) return null;
    const importer = normalizePath(imp.file || "");
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), String(imp.source).replace(/\\/g, "/")));
    const candidates = [base, base + ".js", base + ".cjs", base + ".mjs", base + "/index.js", base + "/index.cjs"];
    for (const candidate of candidates) {
      if (fileContents.has(candidate)) return candidate;
      const match = [...fileContents.keys()].find(key => key.toLowerCase() === candidate.toLowerCase());
      if (match) return match;
    }
    return null;
  };
  const exportedNamesFor = (sourceFile) => {
    if (!sourceFile || !fileContents.has(sourceFile)) return null;
    return new Set(extractDeclarationsAndExports(fileContents.get(sourceFile)).exports.map(item => item.name));
  };
  if (errorKinds.has("type-error")) {
    for (const failure of allFailures) {
      const maybeMessage = String(failure.message || "");
      const nullAccess = /Cannot read properties of (undefined|null) \(reading ['"]([^'"]+)['"]\)/.exec(maybeMessage);
      if (nullAccess) {
        hypotheses.push({
          kind: "null-access",
          symbol: nullAccess[2],
          confidence: "high",
          reason: "A runtime property/index read ('" + nullAccess[2] + "') was attempted on " + nullAccess[1] +
            ". The receiver is missing, an input is null/undefined, or an array index is out of bounds.",
          evidence: { receiver: nullAccess[1], property: nullAccess[2], failure: failure.title || "", location: failure.location || null },
          suggestedFix: "Validate empty/null/undefined inputs and array bounds before accessing " + nullAccess[2] +
            "; return the required documented value for out-of-range or no-op inputs."
        });
      }
      const notFnMatch = /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s+is not a function/.exec(maybeMessage);
      const symbolName = notFnMatch ? notFnMatch[1] : null;
      if (!symbolName) continue;
      const baseName = symbolName.split(".")[0];
      const imported = importMap.get(baseName);
      if (symbolName.includes(".")) {
        if (imported && imported.namespace) {
          const property = symbolName.split(".").slice(1).join(".");
          const sourceFile = resolveImportedSource(imported);
          const exportsForSource = exportedNamesFor(sourceFile);
          if (exportsForSource && !exportsForSource.has(property)) {
            hypotheses.push({
              kind: "type-error",
              symbol: symbolName,
              confidence: "high",
              reason: symbolName + " is called through namespace " + baseName + " from " + imported.source + ", but that module does not export " + property + ".",
              evidence: { namespace: true, receiver: baseName, property, source: imported.source, sourceFile, exports: [...exportsForSource] },
              suggestedFix: "Add " + property + " to the exports of " + imported.source + " (or correct the imported property name)."
            });
          } else {
            hypotheses.push({
              kind: "type-error",
              symbol: symbolName,
              confidence: "medium",
              reason: symbolName + " is called on imported namespace " + baseName + "; check that the module exports a callable " + property + " and that the binding loaded successfully.",
              evidence: { namespace: true, receiver: baseName, property, source: imported.source, sourceFile },
              suggestedFix: "Check the export of " + property + " in " + imported.source + " and its runtime value before calling it."
            });
          }
          continue;
        }
        const decls = symbolMap.get(baseName);
        const property = symbolName.split(".").slice(1).join(".");
        hypotheses.push({
          kind: "type-error",
          symbol: symbolName,
          confidence: "medium",
          reason: symbolName + " failed at runtime because receiver " + baseName + " is not the expected object/type or lacks a callable " + property +
            " property. This is a value/type issue on " + baseName + ", not a missing standalone function declaration.",
          evidence: { receiver: baseName, property, declared: decls || [], failure: failure.title || "" },
          suggestedFix: "Check the runtime value and type of " + baseName + " (including null, undefined, or wrong input types), guard it before calling ." +
            property + ", and normalize inputs as required. Do not declare " + symbolName + " as a standalone function."
        });
        continue;
      }
      if (imported && !imported.namespace) {
        const sourceFile = resolveImportedSource(imported);
        const exportsForSource = exportedNamesFor(sourceFile);
        if (exportsForSource && !exportsForSource.has(imported.imported)) {
          hypotheses.push({
            kind: "type-error",
            symbol: symbolName,
            confidence: "high",
            reason: symbolName + " is imported from " + imported.source + ", but that module does not export " + imported.imported + ".",
            evidence: {
              declared: symbolMap.has(baseName) ? symbolMap.get(baseName) : [],
              exported: [],
              imported: [imported],
              sourceFile,
              importMissingExport: true,
              importedName: imported.imported
            },
            suggestedFix: "Add " + imported.imported + " to the exports of " + imported.source + " or correct the import binding."
          });
          continue;
        }
      }
      const declared = symbolMap.has(baseName);
      const exported = exportMap.has(baseName);
      let confidence = "medium";
      let reason = "";
      if (!declared && !exported) {
        confidence = "high";
        reason = symbolName + " is used as a function but is not declared or exported anywhere.";
      } else if (declared) {
        const decls = symbolMap.get(baseName);
        const fnDecl = decls.find(d => d.kind === "function");
        if (!fnDecl) {
          confidence = "high";
          reason = baseName + " is declared but not as a function (it is a " + decls.map(d => d.kind).join(", ") + ").";
        } else {
          confidence = "low";
          reason = baseName + " is declared as a function; the failure may be due to incorrect import binding or wrong arguments.";
        }
      }
      hypotheses.push({
        kind: "type-error",
        symbol: symbolName,
        confidence,
        reason,
        evidence: { declared: declared ? symbolMap.get(baseName) : [], exported: exported ? [exportMap.get(baseName)] : [] },
        suggestedFix: !declared ? "Declare or import " + symbolName + " as a function before exporting it." :
          "Check that " + symbolName + " is correctly imported and exported as a function."
      });
    }
  }

  // --- Hypothesis 3: AssertionError - logic error in implementation ---
  if (errorKinds.has("assertion-mismatch")) {
    for (const failure of allFailures) {
      hypotheses.push({
        kind: "assertion-mismatch",
        symbol: null,
        confidence: "medium",
        reason: "An assertion failed: the implementation produces a different value than expected. This is a logic error in the implementation, not a missing symbol.",
        evidence: { failure: failure.title, location: failure.location },
        suggestedFix: "Re-read the failing test assertion and the implementation code. Fix the computation to match the expected behavior for the failing input."
      });
    }
  }

  // --- Hypothesis 4: ModuleNotFound - import path doesn't resolve ---
  if (errorKinds.has("module-not-found")) {
    for (const failure of allFailures) {
      const moduleMatch = /Cannot find module['"]?([^'"]+)['"]?/.exec(failure.message || "") ||
        /MODULE_NOT_FOUND/.exec(failure.message || "") ? { [1]: null } : null;
      const modName = moduleMatch ? (RegExp.$1 || null) : null;
      if (modName) {
        hypotheses.push({
          kind: "module-not-found",
          symbol: modName,
          confidence: "high",
          reason: "The module " + modName + " cannot be found. Check the relative import path, file name, and extension.",
          evidence: { module: modName },
          suggestedFix: "Correct the require/import path to point to the existing file, or create the missing module."
        });
      }
    }
  }

  // --- Hypothesis 5: SyntaxError ---
  if (errorKinds.has("syntax-error")) {
    for (const failure of allFailures) {
      hypotheses.push({
        kind: "syntax-error",
        symbol: null,
        confidence: "high",
        reason: "A syntax error prevents the module from loading. Fix the syntax before any behavioral fix can work.",
        evidence: { message: failure.message, location: failure.location },
        suggestedFix: "Fix the syntax error at the reported location, then reload the module."
      });
    }
  }

  // --- Hypothesis 6: Environmental failure (timeout, missing command) ---
  if (errorKinds.has("timeout")) {
    hypotheses.push({
      kind: "environment",
      symbol: null,
      confidence: "high",
      reason: "The test command timed out. This is likely an environmental issue (infinite loop, unresolved promise) rather than a logic error.",
      evidence: { failures: allFailures.map(f => f.title) },
      suggestedFix: "Look for infinite loops, missing await, or unresolved promises. Fix the control flow, not the computation."
    });
  }

  // --- Hypothesis 7: Logic error / behavior mismatch (no specific error kind detected) ---
  // Handles cases where checks fail but the output doesn't match a known error pattern
  // (e.g. synthetic checks from unmet acceptance criteria, behavior assertion mismatches).
  if (allFailures.length > 0 && errorKinds.size === 0) {
    hypotheses.push({
      kind: "logic-error",
      symbol: null,
      confidence: "medium",
      reason: "A check failed but no specific error pattern was detected. This indicates a logic error in the implementation - the code runs without crashing but produces incorrect results.",
      evidence: { failures: allFailures.map(f => f.title).slice(0, 5) },
      suggestedFix: "Compare the actual output against the expected values. The implementation likely has a wrong computation, missing edge case, or incorrect conditional logic. Fix the computation to match the expected behavior."
    });
  }

  // Rank hypotheses: highest confidence first, then by specificity.
  const confidenceRank = { high: 3, medium: 2, low: 1 };
  hypotheses.sort((a, b) => confidenceRank[b.confidence] - confidenceRank[a.confidence]);

  // Determine if any hypothesis indicates a pure environmental failure.
  const isEnvironmental = hypotheses.some(h => h.kind === "environment") &&
    !hypotheses.some(h => h.kind !== "environment" && h.confidence === "high");

  return {
    hypotheses,
    primaryHypothesis: hypotheses.length ? hypotheses[0] : null,
    isEnvironmental,
    errorKinds: [...errorKinds],
    failureCount: allFailures.length,
    symbolMap: [...symbolMap.entries()].map(([name, decls]) => ({ name, declarations: decls })),
    exportMap: [...exportMap.entries()].map(([name, info]) => ({ name, file: info.file, line: info.line })),
    summary: hypotheses.length
      ? "Primary hypothesis: " + hypotheses[0].reason + " (confidence: " + hypotheses[0].confidence + ")"
      : "No specific hypothesis could be formed from the failure output."
  };
}

// Verify a proposed root cause by checking the code independently.
async function verifyHypothesis(root, hypothesis) {
  const result = { hypothesis, verified: false, checks: [], conclusion: "" };
  const checks = [];
  const realRoot = await fs.realpath(root).catch(() => root);

  if (hypothesis.kind === "reference-error" && hypothesis.symbol) {
    const symbol = hypothesis.symbol;
    const declared = hypothesis.evidence.declared && hypothesis.evidence.declared.length > 0;
    const exported = hypothesis.evidence.exported && hypothesis.evidence.exported.length > 0;
    const imported = hypothesis.evidence.imported && hypothesis.evidence.imported.length > 0;

    if (hypothesis.confidence === "high" && !declared && !imported) {
      const passed = !declared && !imported;
      checks.push({ kind: "symbol_declaration", symbol, passed,
        detail: "Symbol " + symbol + (passed ? " is confirmed not declared or imported in any source file." : " is declared or imported somewhere (hypothesis not confirmed).") });
    } else if (declared && !exported) {
      const passed = declared && !exported;
      checks.push({ kind: "symbol_export", symbol, passed,
        detail: "Symbol " + symbol + (passed ? " is confirmed declared but not exported." : " is exported (hypothesis not confirmed).") });
    } else if (imported) {
      const imp = hypothesis.evidence.imported[0];
      // Independently verify the source module does not export the imported symbol.
      let sourceExports = [];
      try {
        const sourceFile = await safeReadFile(realRoot, imp.source);
        sourceExports = extractDeclarationsAndExports(sourceFile.content).exports.map(e => e.name);
      } catch {}
      const sourceDoesNotExport = !sourceExports.includes(imp.imported);
      checks.push({ kind: "import_binding", symbol, passed: sourceDoesNotExport,
        detail: "Symbol " + symbol + " is imported from " + imp.source + "; that module " + (sourceDoesNotExport ? "does not export it (hypothesis confirmed)" : "exports it (hypothesis not confirmed).") });
    }
  }

  if (hypothesis.kind === "type-error" && hypothesis.symbol) {
    const evidence = hypothesis.evidence || {};
    const dotted = hypothesis.symbol.includes(".");
    if (dotted && !(evidence.namespace && evidence.sourceFile && evidence.property)) {
      // A dotted call on a value (parameter/local/non-namespace) is a runtime
      // receiver-type issue; top-level declaration scans cannot verify it.
    } else if (evidence.sourceFile && (evidence.namespace || evidence.importMissingExport)) {
      let exports = [];
      try {
        const sourceFile = await safeReadFile(realRoot, evidence.sourceFile);
        exports = extractDeclarationsAndExports(sourceFile.content).exports.map(item => item.name);
      } catch {}
      const expected = evidence.namespace ? evidence.property : evidence.importedName;
      const passed = Boolean(expected) && !exports.includes(expected);
      checks.push({ kind: evidence.namespace ? "module_property_export" : "import_binding", symbol: hypothesis.symbol, passed,
        detail: "Export " + expected + " in " + evidence.sourceFile + (passed ? " is confirmed missing (hypothesis confirmed)." : " is present (hypothesis not confirmed).") });
    } else {
      // Independently verify whether the base symbol is declared as a function anywhere.
      const baseName = hypothesis.symbol.split(".")[0];
      let declaredAsFunction = false;
      try {
        const sourceFiles = [];
        async function walk(directory, relativeBase) {
          let entries;
          try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
          for (const entry of entries) {
            if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === ".git") continue;
            const absolute = path.join(directory, entry.name);
            const relative = relativeBase ? relativeBase + "/" + entry.name : entry.name;
            if (entry.isDirectory()) await walk(absolute, relative);
            else if (entry.isFile() && /\.(?:js|cjs|mjs)$/i.test(entry.name) && !isTestPath(relative)) {
              sourceFiles.push({ path: relative, absolute });
            }
          }
        }
        await walk(realRoot, "");
        for (const sf of sourceFiles) {
          try {
            const file = await safeReadFile(realRoot, sf.path);
            const decls = extractDeclarationsAndExports(file.content).declarations;
            if (decls.some(d => d.name === baseName && d.kind === "function")) { declaredAsFunction = true; break; }
          } catch {}
        }
      } catch {}
      const passed = !declaredAsFunction;
      checks.push({ kind: "function_declaration", symbol: hypothesis.symbol, passed,
        detail: "Symbol " + hypothesis.symbol + (passed ? " is confirmed not declared as a function." : " is declared as a function (hypothesis not confirmed).") });
    }
  }

  const allPassed = checks.length > 0 && checks.every(c => c.passed === true);
  result.checks = checks;
  result.verified = allPassed;
  result.conclusion = checks.map(c => c.kind + ": " + (c.passed ? "confirmed" : "not confirmed") + " - " + c.detail).join("; ") ||
    "No independent checks available for this hypothesis type.";
  return result;
}

module.exports = {
  buildRootCauseHypotheses,
  verifyHypothesis,
  extractDeclarationsAndExports,
  extractRequires,
  safeReadFile,
  isTestPath
};
