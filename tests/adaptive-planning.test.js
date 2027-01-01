const {
  createInitialPlan,
  validatePlan,
  trackStepFailure,
  shouldReplanStep,
  generateAlternativeStep,
  markStepBlocked,
  getBlockedSteps,
  getStepFailureHistory,
  PLAN_STEP_STATUSES
} = require("../src/agent/planner");

let failures = 0;

function check(label, condition, detail) {
  console.log((condition ? "PASS" : "FAIL") + " - " + label + (detail ? " (" + detail + ")" : ""));
  if (!condition) failures += 1;
}

// Create a test objective.
const objective = {
  id: "test-obj",
  originalRequest: "Fix the clamp bug",
  canonicalObjective: "Fix the clamp bug",
  requirements: [],
  constraints: [],
  exclusions: [],
  ambiguities: [],
  acceptanceCriteria: [
    { id: "AC-1", description: "Fix clamp lower bound", verification: "Run tests" },
    { id: "AC-2", description: "Fix clamp upper bound", verification: "Run tests" },
    { id: "AC-3", description: "Run full test suite", verification: "All tests pass" }
  ],
  status: "ready"
};

// 1. createInitialPlan produces steps with failure tracking fields.
const plan = createInitialPlan(objective);
check("plan has 5 steps", plan.length === 5, "got " + plan.length);
check("investigation step has failure fields", plan[0].failureCount === 0 && Array.isArray(plan[0].failureHistory) && plan[0].lastFailure === null);
check("criteria steps have failure fields", plan[1].failureCount === 0 && plan[2].failureCount === 0);
check("verify step has failure fields", plan[4].failureCount === 0);

// 2. validatePlan accepts plans with failure fields.
let validateOk = true;
try { validatePlan(plan, objective); } catch { validateOk = false; }
check("validatePlan accepts", validateOk);

// 3. trackStepFailure records failures.
const failedPlan = trackStepFailure(plan, "STEP-01", {
  message: "Test failed: expected 5, got 8",
  diagnosis: { errorKinds: ["assertion-mismatch"] },
  rootCause: "Math.max doesn't cap upper bound",
  suggestedFix: "Use Math.min(Math.max(value, min), max)"
});
const step1 = failedPlan.find(s => s.id === "STEP-01");
check("trackStepFailure increments count", step1.failureCount === 1, "got " + step1.failureCount);
check("trackStepFailure records history", step1.failureHistory.length === 1);
check("trackStepFailure records lastFailure", step1.lastFailure.message.includes("expected 5, got 8"));
check("trackStepFailure status not failed yet", step1.status === "pending", "got " + step1.status);

// 4. Multiple failures eventually mark step as failed.
let multiFailed = failedPlan;
for (let i = 1; i < 3; i++) {
  multiFailed = trackStepFailure(multiFailed, "STEP-01", { message: "failure " + i });
}
const step1Again = multiFailed.find(s => s.id === "STEP-01");
check("step reaches failed status after max failures", step1Again.status === "failed", "got " + step1Again.status);
check("failureCount capped at max", step1Again.failureCount === 3);

// 5. shouldReplanStep.
check("shouldReplanStep true after failure (not exhausted)", shouldReplanStep(step1) === true);
check("shouldReplanStep false for exhausted failed step", shouldReplanStep(step1Again) === false);
check("shouldReplanStep false for completed", shouldReplanStep({ ...step1Again, status: "completed" }) === false);
check("shouldReplanStep false for blocked", shouldReplanStep({ ...step1Again, status: "blocked" }) === false);

// 6. generateAlternativeStep.
const altPlan = generateAlternativeStep(failedPlan, "STEP-01", "Use Math.min(Math.max(value, min), max) instead");
const altStep = altPlan.find(s => s.id === "STEP-01");
check("alternative step has new description", altStep.description === "Use Math.min(Math.max(value, min), max) instead");
check("alternative step reset to pending", altStep.status === "pending");
check("alternative step failure count reset", altStep.failureCount === 0);

// 7. markStepBlocked.
const blockedPlan = markStepBlocked(plan, "STEP-02", "Permission denied");
const blockedStep = blockedPlan.find(s => s.id === "STEP-02");
check("markStepBlocked sets status", blockedStep.status === "blocked");
check("markStepBlocked records reason", blockedStep.lastFailure.message.includes("Permission denied"));

// 8. getBlockedSteps.
const blockedSteps = getBlockedSteps(blockedPlan);
check("getBlockedReturns one blocked", blockedSteps.length === 1);
check("getBlockedReturns correct id", blockedSteps[0].id === "STEP-02");

// 9. getStepFailureHistory.
const hist = getStepFailureHistory(failedPlan, "STEP-01");
check("getStepFailureHistory returns data", hist !== null && hist.failureCount === 1);
check("getStepFailureHistory unknown step returns null", getStepFailureHistory(plan, "NONEXISTENT") === null);

// 10. PLAN_STEP_STATUSES.
check("PLAN_STEP_STATUSES has all statuses", PLAN_STEP_STATUSES.has("pending") && PLAN_STEP_STATUSES.has("in_progress") && PLAN_STEP_STATUSES.has("completed") && PLAN_STEP_STATUSES.has("blocked") && PLAN_STEP_STATUSES.has("failed"));

console.log(failures === 0 ? "\nALL ADAPTIVE PLANNING TESTS PASSED" : "\n" + failures + " TEST(S) FAILED");
process.exitCode = failures === 0 ? 0 : 1;
