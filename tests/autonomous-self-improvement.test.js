const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const {
  AutonomousSelfImprovementLoop,
  generateCandidateFromWeakness,
  isImprovementCandidatePath
} = require("../src/agent/autonomous-self-improvement");

let failures = 0;

function check(label, condition, detail) {
  console.log((condition ? "PASS" : "FAIL") + " - " + label + (detail ? " (" + detail + ")" : ""));
  if (!condition) failures += 1;
}

// 1. isImprovementCandidatePath.
check("accepts src/agent files", isImprovementCandidatePath("src/agent/planner.js") === true);
check("rejects test files", isImprovementCandidatePath("tests/foo.test.js") === false);
check("rejects scripts", isImprovementCandidatePath("scripts/foo.js") === false);
check("rejects permission files", isImprovementCandidatePath("src/permissions/foo.js") === false);
check("rejects protected self-modification", isImprovementCandidatePath("src/agent/self-improvement.js") === false);

// 2. generateCandidateFromWeakness.
const cand = generateCandidateFromWeakness(
  { kind: "large-file", path: "src/agent/agent-runtime.js", detail: "1500 lines; consider splitting" },
  "/tmp"
);
check("candidate has kind", cand.kind === "large-file");
check("candidate has path", cand.path === "src/agent/agent-runtime.js");
check("candidate has detail", cand.detail.includes("1500 lines"));
check("candidate needs model input", cand.needsModelInput === true);

// 3. AutonomousSelfImprovementLoop construction.
async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-self-imp-"));
  try {
    const loop = new AutonomousSelfImprovementLoop({ projectRoot: tmpDir });
    check("loop created", loop instanceof AutonomousSelfImprovementLoop);
    check("loop not running", loop.isRunning === false);

    // 4. getSummary on empty log.
    const summary = loop.getSummary();
    check("empty summary", summary.total === 0 && summary.accepted === 0 && summary.rejected === 0 && summary.pending === 0);

    // 5. getImprovementLog on empty.
    check("empty log", Array.isArray(loop.getImprovementLog()) && loop.getImprovementLog().length === 0);

    // 6. analyzeForImprovements on empty dir.
    const analysis = await loop.analyzeForImprovements();
    check("analysis returns object", analysis !== null && typeof analysis === "object");
    check("analysis has candidates", Array.isArray(analysis.candidates));

    // 7. runCycle on empty dir.
    const cycle = await loop.runCycle({ maxCandidates: 3 });
    check("cycle has id", typeof cycle.cycleId === "string" && cycle.cycleId.length > 0);
    check("cycle has startedAt", typeof cycle.startedAt === "string");
    check("cycle has durationMs", typeof cycle.durationMs === "number");
    check("cycle activeProjectModified false", cycle.activeProjectModified === false);
    check("cycle logged", loop.getImprovementLog().length === 1);

    // 8. getSummary after cycle.
    const summary2 = loop.getSummary();
    check("summary total 1", summary2.total === 1);

    console.log(failures === 0 ? "\nALL AUTONOMOUS SELF-IMPROVEMENT TESTS PASSED" : "\n" + failures + " TEST(S) FAILED");
    process.exitCode = failures === 0 ? 0 : 1;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
