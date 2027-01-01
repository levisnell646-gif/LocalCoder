const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const {
  independentlyVerifyTask,
  verifyBehaviorAssertions,
  verifyFileExistence,
  runNodeTest,
  freshRequire,
  parseTestSummary,
  approx,
  safeReadFile,
  isTestPath,
  validateLiteral,
  validateFunctionName
} = require("../src/agent/independent-verifier");

async function withWorkspace(files, fn) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-indv-"));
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

  function check(label, condition, detail) {
    console.log((condition ? "PASS" : "FAIL") + " - " + label + (detail ? " (" + detail + ")" : ""));
    if (!condition) failures += 1;
  }

  // 1. verifyBehaviorAssertions with a correct clamp module.
  await withWorkspace({ "range.js": "function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\nmodule.exports = { clamp };\n" }, async (root) => {
    const results = await verifyBehaviorAssertions(root, "range.js", [
      { name: "below min", functionName: "clamp", args: [-2, 0, 5], expected: 0 },
      { name: "above max", functionName: "clamp", args: [8, 0, 5], expected: 5 },
      { name: "in range", functionName: "clamp", args: [3, 0, 5], expected: 3 }
    ]);
    const allPass = results.every(r => r.passed);
    check("behavior assertions correct clamp", allPass, "results=" + JSON.stringify(results.map(r => r.passed)));
  });

  // 2. verifyBehaviorAssertions with an incorrect clamp module (the baseline failure).
  await withWorkspace({ "range.js": "function clamp(value, min, max) {\n  return Math.max(value, min);\n}\nmodule.exports = { clamp };\n" }, async (root) => {
    const results = await verifyBehaviorAssertions(root, "range.js", [
      { name: "above max", functionName: "clamp", args: [8, 0, 5], expected: 5 }
    ]);
    const detectedFailure = results[0].passed === false && results[0].actual === "8";
    check("behavior assertions incorrect clamp detected", detectedFailure, "passed=" + results[0].passed + " actual=" + results[0].actual);
  });

  // 3. verifyFileExistence.
  await withWorkspace({ "answer.txt": "0\n", "pricing.js": "x" }, async (root) => {
    const results = await verifyFileExistence(root, [
      { path: "answer.txt", expectedContent: "0" },
      { path: "missing.txt" }
    ]);
    const ok = results[0].exists === true && results[0].contentMatches === true &&
      results[1].exists === false;
    check("file existence", ok, "r0=" + JSON.stringify({exists:results[0].exists,contentMatches:results[0].contentMatches}) + " r1=" + JSON.stringify({exists:results[1].exists}));
  });

  // 4. parseTestSummary with tap format.
  const summary = parseTestSummary("# tests 3\n# pass 2\n# fail 1\n# skipped 0");
  check("parseTestSummary tap", summary.passing === 2 && summary.failing === 1 && summary.total === 3, JSON.stringify(summary));

  // 5. parseTestSummary with default reporter format.
  const summary2 = parseTestSummary("ℹ tests 3\nℹ pass 2\nℹ fail 1\nℹ cancelled 0\nℹ skipped 0");
  check("parseTestSummary default", summary2.passing === 2 && summary2.failing === 1 && summary2.total === 3, JSON.stringify(summary2));

  // 6. approx.
  check("approx equal", approx(0.1 + 0.2, 0.3) === true);
  check("approx not equal", approx(1, 2) === false);

  // 7. independentlyVerifyTask end-to-end with a passing task.
  await withWorkspace({
    "package.json": JSON.stringify({ name: "t", private: true, scripts: { test: "node --test" } }),
    "range.js": "function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }\nmodule.exports = { clamp };\n",
    "range.test.js": "const test = require('node:test'); const assert = require('node:assert/strict'); const { clamp } = require('./range'); test('clamp', () => assert.equal(clamp(3, 0, 5), 3));\n"
  }, async (root) => {
    const result = await independentlyVerifyTask(root, {
      behaviorAssertions: [{ module: "range.js", assertions: [
        { name: "below min", functionName: "clamp", args: [-2, 0, 5], expected: 0 },
        { name: "above max", functionName: "clamp", args: [8, 0, 5], expected: 5 },
        { name: "in range", functionName: "clamp", args: [3, 0, 5], expected: 3 }
      ] }],
      fileExistence: [{ path: "range.js" }],
      runTests: true
    });
    check("independentlyVerifyTask passing", result.verified === true && result.checks.every(c => c.passed === true), "verified=" + result.verified + " checks=" + result.checks.map(c => c.passed).join(",") + " summary=" + result.summary);
  });

  // 8. independentlyVerifyTask catches a failing task.
  await withWorkspace({
    "package.json": JSON.stringify({ name: "t", private: true, scripts: { test: "node --test" } }),
    "range.js": "function clamp(value, min, max) { return Math.max(value, min); }\nmodule.exports = { clamp };\n",
    "range.test.js": "const test = require('node:test'); const assert = require('node:assert/strict'); const { clamp } = require('./range'); test('clamp', () => assert.equal(clamp(3, 0, 5), 3));\n"
  }, async (root) => {
    const result = await independentlyVerifyTask(root, {
      behaviorAssertions: [{ module: "range.js", assertions: [
        { name: "above max", functionName: "clamp", args: [8, 0, 5], expected: 5 }
      ] }],
      runTests: true
    });
    check("independentlyVerifyTask failing caught", result.verified === false, "verified=" + result.verified);
  });

  // 9. validateLiteral rejects dangerous types.
  check("validateLiteral number", validateLiteral(42) === 42);
  check("validateLiteral string", validateLiteral("hello") === "hello");
  check("validateLiteral boolean", validateLiteral(true) === true);
  check("validateLiteral null", validateLiteral(null) === null);
  let threw = false;
  try { validateLiteral(function() {}); } catch { threw = true; }
  check("validateLiteral rejects function", threw);

  // 10. validateFunctionName rejects dangerous names.
  check("validateFunctionName valid", validateFunctionName("clamp") === "clamp");
  threw = false;
  try { validateFunctionName("require"); } catch { threw = true; }
  check("validateFunctionName rejects require", threw);
  threw = false;
  try { validateFunctionName("clamp(1)"); } catch { threw = true; }
  check("validateFunctionName rejects call expression", threw);

  // 11. isTestPath.
  check("isTestPath test file", isTestPath("range.test.js") === true);
  check("isTestPath source file", isTestPath("src/range.js") === false);
  check("isTestPath tests dir", isTestPath("tests/foo.test.js") === true);

  // 12. safeReadFile.
  await withWorkspace({ "hello.js": "console.log('hi');\n" }, async (root) => {
    const file = await safeReadFile(root, "hello.js");
    check("safeReadFile", file.content.includes("console.log") && file.path === "hello.js");
  });

  // 13. Path traversal rejection.
  await withWorkspace({ "secret.txt": "sensitive\n" }, async (root) => {
    threw = false;
    try { await safeReadFile(root, "../secret.txt"); } catch { threw = true; }
    check("safeReadFile rejects path traversal", threw);
  });

  console.log(failures === 0 ? "\nALL INDEPENDENT VERIFIER TESTS PASSED" : "\n" + failures + " TEST(S) FAILED");
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
