'use strict';

// Shared, conservative intent checks for whether a user request authorizes
// test-file edits or asks for new test coverage. Running tests, verifying a
// change, or referring to "the fix"/"the change" must never imply permission
// to edit tests. Only a clear edit action aimed at tests counts.

const EDIT_VERB = "(?:add|create|write|modify|update|change|edit|remove|delete)";
const EDIT_OR_FIX_VERB = "(?:add|create|write|modify|update|change|edit|remove|delete|fix|repair)";
const TEST_EDIT_TARGET = "(?:test files?|tests?|test cases?|assertions?|test expectations?)";
const TEST_COVERAGE_TARGET = "(?:regression\\s+)?(?:test files?|tests?|test cases?|assertions?|test expectations?|coverage)";
const TEST_FILE_MENTION = /\b[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.(?:test|spec)\.[cm]?[jt]sx?\b/gi;
const NEGATED_TEST_EDIT = /\b(?:do not|don't|must not|never)\b[^.\n]{0,60}\b(?:test files?|tests?|test cases?|assertions?)\b/i;

function requestExplicitlyForbidsAllTestEdits(request) {
  return /\b(?:do not|don't|must not|never)\b[^.\n]{0,45}\b(?:add|create|write|modify|update|change|edit)\b[^.\n]{0,45}\b(?:test files?|tests?|test cases?|assertions?)\b/i.test(String(request || ""));
}

function requestExplicitlyAllowsTestEdits(request) {
  const text = String(request || "");
  if (NEGATED_TEST_EDIT.test(text)) return false;
  // A named test file is authorized only when an edit verb directly targets it:
  // "... modify the expectations in sum.test.js" or "sum.test.js: change ...".
  // A verb that merely appears later in the same window ("... and verify the
  // change") is not an instruction to edit the test file.
  for (const match of text.matchAll(TEST_FILE_MENTION)) {
    const before = text.slice(Math.max(0, match.index - 90), match.index).split(/[.\n;]/).pop();
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 90);
    if (new RegExp("\\b" + EDIT_OR_FIX_VERB + "\\b[^.;\\n]{0,60}$", "i").test(before)) return true;
    if (new RegExp("^[\\s,:-]*(?:(?:and|then)\\s+)?" + EDIT_VERB + "\\b", "i").test(after)) return true;
  }
  return new RegExp("\\b" + EDIT_VERB + "\\b[^.;\\n]{0,45}\\b" + TEST_EDIT_TARGET + "\\b", "i").test(text) ||
    /\b(?:fix|repair)\s+(?:the\s+)?(?:existing\s+|failing\s+|broken\s+)?(?:tests?|test cases?|assertions?|test expectations?)\b/i.test(text) ||
    new RegExp("\\b" + TEST_EDIT_TARGET + "\\b[^.;\\n]{0,30}\\b(?:must|should|need(?:s)? to|have to|to)\\s+(?:be\\s+)?(?:added|created|written|modified|updated|changed|edited|removed|deleted|repaired|fixed)\\b", "i").test(text);
}

function requestExplicitlyRequestsTestCoverage(request) {
  const text = String(request || "");
  if (NEGATED_TEST_EDIT.test(text)) return false;
  return new RegExp("\\b(?:add|create|write|modify|update|change|edit)\\b[^.;\\n]{0,55}\\b" + TEST_COVERAGE_TARGET + "\\b", "i").test(text) ||
    new RegExp("\\b" + TEST_COVERAGE_TARGET + "\\b[^.;\\n]{0,30}\\b(?:must|should|need(?:s)? to|have to|to)\\s+(?:be\\s+)?(?:added|created|written|modified|updated|changed|edited|removed|deleted|repaired|fixed)\\b", "i").test(text);
}

module.exports = {
  requestExplicitlyAllowsTestEdits,
  requestExplicitlyRequestsTestCoverage,
  requestExplicitlyForbidsAllTestEdits
};
