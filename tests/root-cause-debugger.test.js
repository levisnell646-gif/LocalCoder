const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const {
  buildRootCauseHypotheses,
  verifyHypothesis,
  extractDeclarationsAndExports,
  extractRequires,
  safeReadFile,
  isTestPath
} = require("../src/agent/root-cause-debugger");

async function withWorkspace(files, fn) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-rcd-"));
  const workspace = path.join(base, "workspace");
  await fs.mkdir(workspace, { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(workspace, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, "utf8");
  }
  try { return await fn(workspace); }
  finally { await fs.rm(base, { recursive: true, force: true }); }
}

async function main() {
  let failures = 0;

  // 1. extractDeclarationsAndExports.
  const { declarations, exports } = extractDeclarationsAndExports(
    "function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }\nmodule.exports = { clamp };\n"
  );
  const declOk = declarations.length === 1 && declarations[0].name === "clamp" && declarations[0].kind === "function";
  const expOk = exports.length === 1 && exports[0].name === "clamp";
  console.log("extractDeclarationsAndExports: " + (declOk && expOk ? "PASS" : "FAIL") +
    " decls=" + JSON.stringify(declarations) + " exports=" + JSON.stringify(exports));
  if (!(declOk && expOk)) failures += 1;

  // 2. extractRequires.
  const reqs = extractRequires(
    "const { sum, range } = require('./stats');\nconst clamp = require('./range');\n"
  );
  const reqOk = reqs.length === 3 &&
    reqs.some(r => r.local === "sum" && r.imported === "sum" && r.source === "./stats") &&
    reqs.some(r => r.local === "range" && r.imported === "range" && r.source === "./stats") &&
    reqs.some(r => r.local === "clamp" && r.imported === "clamp" && r.source === "./range");
  console.log("extractRequires: " + (reqOk ? "PASS" : "FAIL") + " " + JSON.stringify(reqs));
  if (!reqOk) failures += 1;

  // 3. Build hypotheses for reference error (symbol not declared anywhere).
  await withWorkspace({
    "index.js": "console.log(undefinedSymbol(1, 0, 5));\n"
  }, async (root) => {
    const result = await buildRootCauseHypotheses({
      root,
      failedChecks: [{ command: "node index.js", output: "undefinedSymbol is not defined", exitCode: 1 }],
      appliedPaths: []
    });
    const hasRefError = result.hypotheses.some(h => h.kind === "reference-error" && h.symbol === "undefinedSymbol" && h.confidence === "high");
    console.log("reference error hypothesis: " + (hasRefError ? "PASS" : "FAIL") +
      " hypotheses=" + result.hypotheses.length + " primary=" + (result.primaryHypothesis ? result.primaryHypothesis.reason.slice(0,80) : "none"));
    if (!hasRefError) failures += 1;
  });

  // 4. Build hypotheses for missing export (clamp declared but not exported).
  await withWorkspace({
    "range.js": "function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }\n",
    "index.js": "const { clamp } = require('./range');\nconsole.log(clamp(1, 0, 5));\n"
  }, async (root) => {
    const result = await buildRootCauseHypotheses({
      root,
      failedChecks: [{ command: "node index.js", output: "clamp is not a function", exitCode: 1 }],
      appliedPaths: []
    });
    const hasExportHyp = result.hypotheses.some(h =>
      h.kind === "type-error" && h.symbol === "clamp");
    console.log("missing export hypothesis: " + (hasExportHyp ? "PASS" : "FAIL") + " primary=" + (result.primaryHypothesis ? result.primaryHypothesis.reason.slice(0,80) : "none"));
    if (!hasExportHyp) failures += 1;
  });

  // 5. Build hypotheses for assertion mismatch (logic error).
  await withWorkspace({
    "range.js": "function clamp(value, min, max) { return Math.max(value, min); }\nmodule.exports = { clamp };\n",
    "range.test.js": "const test = require('node:test'); const assert = require('node:assert/strict'); const { clamp } = require('./range'); test('clamp', () => assert.equal(clamp(8, 0, 5), 5));\n"
  }, async (root) => {
    const result = await buildRootCauseHypotheses({
      root,
      failedChecks: [{
        command: "npm test",
        output: "AssertionError: expected 8 to equal 5\n    at Object.<anonymous> (range.test.js:4:5)",
        exitCode: 1
      }],
      appliedPaths: []
    });
    const hasAssertHyp = result.hypotheses.some(h => h.kind === "assertion-mismatch" && h.confidence === "medium");
    console.log("assertion mismatch hypothesis: " + (hasAssertHyp ? "PASS" : "FAIL") + " primary=" + (result.primaryHypothesis ? result.primaryHypothesis.reason.slice(0,80) : "none"));
    if (!hasAssertHyp) failures += 1;
  });

  // 5b. Property method failures are receiver/type issues, not standalone declarations.
  await withWorkspace({
    "anagram.js": "function areAnagrams(a, b) { const clean = s => s.toLowerCase().replace(/\\s/g, ''); return clean(a) === clean(b); }\nmodule.exports = { areAnagrams };\n"
  }, async (root) => {
    const result = await buildRootCauseHypotheses({
      root,
      failedChecks: [{
        command: "npm test",
        output: "TypeError: a.replace is not a function",
        exitCode: 1
      }],
      appliedPaths: []
    });
    const hypothesis = result.hypotheses.find(h => h.symbol === "a.replace");
    const noBadDeclare = hypothesis && !/Declare a\.replace/.test(hypothesis.suggestedFix) &&
      /receiver a|input types|null|undefined/i.test(hypothesis.suggestedFix);
    if (!noBadDeclare) failures += 1;
    const verification = await verifyHypothesis(root, hypothesis);
    const notVerified = verification.verified === false && verification.checks.length === 0;
    console.log("property method receiver hypothesis: " + (noBadDeclare && notVerified ? "PASS" : "FAIL") +
      " hypothesis=" + JSON.stringify(hypothesis) + " verification=" + JSON.stringify(verification));
    if (!notVerified) failures += 1;
  });

  // 5c. Null property access produces a concrete null-access hypothesis.
  await withWorkspace({
    "anagram.js": "function areAnagrams(a, b) { return String(a).toLowerCase().replace(/\\s/g, '') === String(b).toLowerCase().replace(/\\s/g, ''); }\nmodule.exports = { areAnagrams };\n"
  }, async (root) => {
    const result = await buildRootCauseHypotheses({
      root,
      failedChecks: [{
        command: "npm test",
        output: "TypeError: Cannot read properties of null (reading 'replace')",
        exitCode: 1
      }],
      appliedPaths: []
    });
    const hypothesis = result.hypotheses.find(h => h.kind === "null-access" && h.symbol === "replace");
    const ok = Boolean(hypothesis) && /null/i.test(hypothesis.reason) && /guard|validat|empty|bounds/i.test(hypothesis.suggestedFix);
    console.log("null property access hypothesis: " + (ok ? "PASS" : "FAIL") + " hypothesis=" + JSON.stringify(hypothesis));
    if (!ok) failures += 1;
  });

  // 5d. Namespace property missing from a required module is verified independently.
  await withWorkspace({
    "range.js": "function clamp(v, lo, hi) { return Math.min(Math.max(v, lo), hi); }\nmodule.exports = { clamp };\n",
    "index.js": "const range = require('./range');\nmodule.exports = { value: range.sum(1, 2) };\n"
  }, async (root) => {
    const result = await buildRootCauseHypotheses({
      root,
      failedChecks: [{ command: "node -e \"require('./index')\"", output: "TypeError: range.sum is not a function", exitCode: 1 }],
      appliedPaths: []
    });
    const hypothesis = result.hypotheses.find(h => h.symbol === "range.sum" && h.confidence === "high");
    const verification = hypothesis ? await verifyHypothesis(root, hypothesis) : { verified: false };
    const ok = Boolean(hypothesis) && /does not export sum/.test(hypothesis.reason) && verification.verified === true;
    console.log("namespace missing export hypothesis: " + (ok ? "PASS" : "FAIL") +
      " hypothesis=" + JSON.stringify(hypothesis) + " verification=" + JSON.stringify(verification));
    if (!ok) failures += 1;
  });

  // 6. isTestPath.
  const testOk = isTestPath("range.test.js") === true && isTestPath("src/range.js") === false && isTestPath("tests/foo.test.js") === true;
  console.log("isTestPath: " + (testOk ? "PASS" : "FAIL"));
  if (!testOk) failures += 1;

  // 7. safeReadFile.
  await withWorkspace({ "hello.js": "console.log('hi');\n" }, async (root) => {
    const file = await safeReadFile(root, "hello.js");
    const ok = file.content.includes("console.log") && file.path === "hello.js";
    console.log("safeReadFile: " + (ok ? "PASS" : "FAIL"));
    if (!ok) failures += 1;
  });

  console.log(failures === 0 ? "\nALL ROOT-CAUSE DEBUGGER TESTS PASSED" : "\n" + failures + " TEST(S) FAILED");
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
