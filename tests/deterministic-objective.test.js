const {
  createObjectiveDraft,
  createDeterministicObjective,
  buildDeterministicCriteria,
  detectTaskType,
  extractRequestNumbers,
  extractMentionedFiles,
  extractMentionedSymbols
} = require("../src/agent/deterministic-objective");

let failures = 0;

function check(label, condition, detail) {
  console.log((condition ? "PASS" : "FAIL") + " - " + label + (detail ? " (" + detail + ")" : ""));
  if (!condition) failures += 1;
}

// 1. detectTaskType.
check("detect bug-fix", detectTaskType("Fix the clamp bug in range.js") === "bug-fix");
check("detect feature", detectTaskType("Add a range function to stats.js") === "feature");
check("detect test-add", detectTaskType("Add tests for the average function") === "test-add");
check("detect modify", detectTaskType("Change the default timeout from 5000 to 8000") === "modify");
check("detect explain", detectTaskType("Explain how the clamp function works") === "explain");
check("detect general", detectTaskType("Do something with the project") === "general");

// 2. extractRequestNumbers.
const nums = extractRequestNumbers("Calculate total(0, 25) and return zero");
check("extract numbers", nums.has("0") && nums.has("25"), "got " + JSON.stringify([...nums]));

// 3. extractMentionedFiles.
const files = extractMentionedFiles("Fix range.js and update index.js");
check("extract files", files.includes("range.js") && files.includes("index.js"), "got " + JSON.stringify(files));

// 4. extractMentionedSymbols.
const symbols = extractMentionedSymbols("The TaskQueue class has add and next methods");
check("extract symbols", symbols.includes("TaskQueue"), "got " + JSON.stringify(symbols));

// 5. buildDeterministicCriteria for bug-fix.
const bugCrit = buildDeterministicCriteria("Fix the clamp bug in range.js. Run the tests.");
check("bug criteria count", bugCrit.criteria.length >= 2, "got " + bugCrit.criteria.length);
check("bug has tests-pass criterion", bugCrit.criteria.some(c => c.id === "AC-TESTS-PASS"));
check("bug has bug-fixed criterion", bugCrit.criteria.some(c => c.id === "AC-BUG-FIXED"));

  // 6. buildDeterministicCriteria for feature.
  const featCrit = buildDeterministicCriteria("Add a range function to stats.js.");
  check("feature has feature-implemented", featCrit.criteria.some(c => c.id === "AC-FEATURE-IMPLEMENTED"));
  check("feature has tests-added", featCrit.criteria.some(c => c.id === "AC-TESTS-ADDED"));

// 7. buildDeterministicCriteria for explain.
const explCrit = buildDeterministicCriteria("Explain how clamp works in range.js.");
check("explain has grounded criterion", explCrit.criteria.some(c => c.id === "AC-EXPLANATION-GROUNDED"));
check("explain has no-file-changes", explCrit.criteria.some(c => c.id === "AC-NO-FILE-CHANGES"));

// 8. createDeterministicObjective.
const draft = createObjectiveDraft("Fix the clamp bug in range.js. Run the tests and verify the change.");
const objective = createDeterministicObjective(draft);
check("objective status ready", objective.status === "ready", "got " + objective.status);
check("objective has criteria", objective.acceptanceCriteria.length >= 2);
check("objective canonical objective", objective.canonicalObjective === "Fix the clamp bug in range.js. Run the tests and verify the change.");
check("objective deterministic flag", objective._deterministic === true);
check("objective task type", objective._taskType === "bug-fix");

// 9. createDeterministicObjective for explain (read-only).
const explDraft = createObjectiveDraft("Explain how clamp works in range.js. Do not modify files.");
const explObj = createDeterministicObjective(explDraft);
check("explain constraints", explObj.constraints.some(c => c.includes("read-only")));
check("explain criteria no-file-changes", explObj.acceptanceCriteria.some(c => c.id === "AC-NO-FILE-CHANGES"));

// 10. No invented numbers - criteria should not contain numbers not in request.
const noNumRequest = "Fix the clamp bug so values below min return min and values above max return max.";
const noNumCrit = buildDeterministicCriteria(noNumRequest);
const allDescriptions = noNumCrit.criteria.map(c => c.description).join(" ");
const allVerifications = noNumCrit.criteria.map(c => c.verification).join(" ");
const combined = allDescriptions + " " + allVerifications;
// Should not contain invented numeric examples like "clamp(0, 5)" or specific values
const hasInventedNumbers = /\b(?:clamp|range|sum|average)\s*\(\s*-?\d/.test(combined);
check("no invented numbers in criteria", !hasInventedNumbers, "combined: " + combined.slice(0, 200));

console.log(failures === 0 ? "\nALL DETERMINISTIC OBJECTIVE TESTS PASSED" : "\n" + failures + " TEST(S) FAILED");
process.exitCode = failures === 0 ? 0 : 1;
