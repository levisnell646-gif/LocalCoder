const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { Researcher } = require("../src/agent/researcher");

let failures = 0;

function check(label, condition, detail) {
  console.log((condition ? "PASS" : "FAIL") + " - " + label + (detail ? " (" + detail + ")" : ""));
  if (!condition) failures += 1;
}

async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-research-"));
  try {
    const researcher = new Researcher({ projectRoot: tmpDir });
    check("researcher created", researcher instanceof Researcher);

    // 1. generateHypotheses on empty directory.
    const hypotheses = await researcher.generateHypotheses({ maxHypotheses: 5 });
    check("returns array", Array.isArray(hypotheses));
    check("hypotheses have ids", hypotheses.every(h => typeof h.id === "string" && h.id.length > 0));
    check("hypotheses have titles", hypotheses.every(h => typeof h.title === "string" && h.title.length > 0));
    check("hypotheses have hypothesis text", hypotheses.every(h => typeof h.hypothesis === "string"));
    check("hypotheses have success criteria", hypotheses.every(h => typeof h.successCriterion === "string"));
    check("hypotheses have status proposed", hypotheses.every(h => h.status === "proposed"));

    // 2. criticizeHypothesis.
    const hyp = {
      id: "test-hyp",
      title: "Test hypothesis",
      hypothesis: "This is a test hypothesis with sufficient detail to be falsifiable.",
      successCriterion: "Tests pass after change.",
      evidence: { file: "src/agent/test.js" },
      type: "refactoring"
    };
    const critique = researcher.criticizeHypothesis(hyp);
    check("critique has risks", Array.isArray(critique.risks));
    check("critique has scores", critique.scores && typeof critique.scores.validity === "number");
    check("critique has overall", typeof critique.overall === "number");
    check("critique has recommendation", typeof critique.recommendation === "string");
    check("critique scores in [0,1]", critique.scores.validity >= 0 && critique.scores.validity <= 1 &&
      critique.scores.risk >= 0 && critique.scores.risk <= 1 &&
      critique.scores.feasibility >= 0 && critique.scores.feasibility <= 1);

    // 3. Criticize a vague hypothesis.
    const vagueCritique = researcher.criticizeHypothesis({
      id: "vague",
      title: "Vague",
      hypothesis: "Make it better.",
      successCriterion: ""
    });
    check("vague hypothesis has lower validity", vagueCritique.scores.validity <= critique.scores.validity);

    // 4. listResults on empty.
    const results = await researcher.listResults();
    check("empty results", Array.isArray(results) && results.length === 0);

    // 5. getSummary on empty.
    const summary = await researcher.getSummary();
    check("empty summary", summary.total === 0 && summary.validated === 0 && summary.refuted === 0);

    console.log(failures === 0 ? "\nALL RESEARCH TESTS PASSED" : "\n" + failures + " TEST(S) FAILED");
    process.exitCode = failures === 0 ? 0 : 1;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
