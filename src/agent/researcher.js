'use strict';

// Research capability module.
// Generates original hypotheses, criticizes ideas, conducts controlled
// experiments, and retains validated discoveries. All operations are
// deterministic and local; no external APIs or arbitrary code execution.

const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { SelfImprovementEvaluator, analyzeSource } = require("./self-improvement");
const { independentlyVerifyTask } = require("./independent-verifier");
const { buildRootCauseHypotheses } = require("./root-cause-debugger");

const RESEARCH_DIR_NAME = ".localcoder-research";

function normalizePath(value) {
  return String(value || "").replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

class Researcher {
  constructor({ projectRoot, runChecks = null, runBenchmark = null } = {}) {
    if (!projectRoot) throw new Error("A project root is required.");
    this.projectRoot = path.resolve(projectRoot);
    this.researchDir = path.join(this.projectRoot, RESEARCH_DIR_NAME);
    this.runChecks = typeof runChecks === "function" ? runChecks : null;
    this.runBenchmark = typeof runBenchmark === "function" ? runBenchmark : null;
    this.evaluator = null;
    this._initialized = false;
  }

  async _ensureInitialized() {
    if (this._initialized) return;
    try { await fs.mkdir(this.researchDir, { recursive: true }); } catch {}
    this.evaluator = new SelfImprovementEvaluator({
      projectRoot: this.projectRoot,
      runChecks: this.runChecks,
      runBenchmark: this.runBenchmark
    });
    this._initialized = true;
  }

  // --- Hypothesis generation ---
  // Generate research hypotheses from source code analysis.
  // Each hypothesis is a structured, falsifiable claim about a potential
  // improvement, with a clear success criterion.
  async generateHypotheses({ domain = "general", maxHypotheses = 10 } = {}) {
    await this._ensureInitialized();
    const analysis = await analyzeSource(this.projectRoot);
    const hypotheses = [];

    // Hypothesis type 1: Large files should be split.
    for (const file of analysis.largestFiles.slice(0, maxHypotheses)) {
      if (file.lines > 500) {
        hypotheses.push({
          id: crypto.randomUUID(),
          domain,
          type: "refactoring",
          title: "Split " + file.path + " by responsibility",
          hypothesis: "Reducing " + file.path + " from " + file.lines +
            " lines to smaller modules will improve maintainability without reducing test pass rate.",
          successCriterion: "All existing tests pass after refactoring; no new test failures.",
          evidence: { file: file.path, lines: file.lines },
          status: "proposed",
          createdAt: new Date().toISOString()
        });
      }
    }

    // Hypothesis type 2: Untested functions should have tests.
    for (const weakness of analysis.weaknesses.slice(0, maxHypotheses)) {
      if (weakness.kind === "no-direct-test-reference" || weakness.kind === "unmentioned-function") {
        hypotheses.push({
          id: crypto.randomUUID(),
          domain,
          type: "test_coverage",
          title: "Add test coverage for " + weakness.path,
          hypothesis: "Adding tests for " + weakness.path + " will increase defect detection without breaking existing behavior.",
          successCriterion: "New tests pass; existing tests continue to pass.",
          evidence: { path: weakness.path, detail: weakness.detail },
          status: "proposed",
          createdAt: new Date().toISOString()
        });
      }
    }

    // Hypothesis type 3: Large functions should be extracted.
    for (const weakness of analysis.weaknesses.slice(0, maxHypotheses)) {
      if (weakness.kind === "large-file") {
        hypotheses.push({
          id: crypto.randomUUID(),
          domain,
          type: "refactoring",
          title: "Extract functions from " + weakness.path,
          hypothesis: "Extracting large functions from " + weakness.path +
            " into smaller, named functions will improve readability without changing behavior.",
          successCriterion: "Behavioral equivalence verified via independent behavior assertions; tests pass.",
          evidence: { path: weakness.path, detail: weakness.detail },
          status: "proposed",
          createdAt: new Date().toISOString()
        });
      }
    }

    return hypotheses.slice(0, maxHypotheses);
  }

  // --- Criticism ---
  // Criticize a hypothesis by identifying potential flaws, risks, and
  // alternative explanations. Returns a structured critique.
  criticizeHypothesis(hypothesis) {
    const risks = [];
    const score = { validity: 0.5, risk: 0.5, feasibility: 0.5 };

    if (!hypothesis || typeof hypothesis !== "object") {
      throw new Error("A hypothesis object is required.");
    }

    // Check specificity.
    if (!hypothesis.hypothesis || hypothesis.hypothesis.length < 20) {
      risks.push("Hypothesis is too vague to be falsifiable.");
      score.validity -= 0.2;
    }
    if (!hypothesis.successCriterion) {
      risks.push("No success criterion defined; cannot validate.");
      score.validity -= 0.3;
    }
    if (!hypothesis.evidence) {
      risks.push("No supporting evidence provided.");
      score.validity -= 0.1;
    }

    // Check risk factors.
    if (hypothesis.type === "refactoring") {
      risks.push("Refactoring may introduce behavioral regressions if not covered by tests.");
      score.risk += 0.2;
    }
    if (hypothesis.evidence && hypothesis.evidence.file && /test/i.test(hypothesis.evidence.file)) {
      risks.push("Hypothesis involves test files; changes may affect test validity.");
      score.risk += 0.2;
    }

    // Check feasibility.
    if (hypothesis.evidence && hypothesis.evidence.file) {
      // File-based hypotheses are generally feasible.
      score.feasibility = 0.7;
    } else {
      score.feasibility = 0.3;
      risks.push("No concrete file target; feasibility is low.");
    }

    // Clamp scores.
    score.validity = Math.max(0, Math.min(1, score.validity));
    score.risk = Math.max(0, Math.min(1, score.risk));
    score.feasibility = Math.max(0, Math.min(1, score.feasibility));

    const overall = (score.validity + (1 - score.risk) + score.feasibility) / 3;
    const recommendation = overall >= 0.6
      ? "Proceed to experiment."
      : overall >= 0.4
        ? "Revise hypothesis before experimenting."
        : "Reject hypothesis; fundamental flaws identified.";

    return {
      hypothesisId: hypothesis.id,
      risks,
      scores: score,
      overall,
      recommendation,
      criticizedAt: new Date().toISOString()
    };
  }

  // --- Experiment ---
  // Conduct a controlled experiment to test a hypothesis.
  // The experiment runs the proposed change in an isolated copy and
  // compares results to baseline.
  async runExperiment({ hypothesis, candidateChanges } = {}) {
    await this._ensureInitialized();
    if (!hypothesis || !hypothesis.id) throw new Error("A valid hypothesis with id is required.");
    if (!Array.isArray(candidateChanges) || candidateChanges.length === 0) {
      throw new Error("Candidate changes are required for experiment.");
    }

    const experimentId = crypto.randomUUID();
    const started = Date.now();

    try {
      // Evaluate baseline.
      const baseline = await this.evaluator.evaluateBaseline();

      // Evaluate candidate.
      const evaluation = await this.evaluator.evaluateCandidate({
        candidateChanges,
        baseline
      });

      // Independently verify if possible.
      let independentVerification = null;
      try {
        independentVerification = await independentlyVerifyTask(this.projectRoot, {
          runTests: true
        });
      } catch {
        // Independent verification may not be applicable for all changes.
      }

      const passed = evaluation.accepted === true;
      const status = passed ? "validated" : "refuted";

      const result = {
        experimentId,
        hypothesisId: hypothesis.id,
        hypothesisTitle: hypothesis.title,
        status,
        passed,
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        baselinePassed: baseline.checks.filter(c => c.passed === true).length,
        baselineTotal: baseline.checks.length,
        candidatePassed: evaluation.checks.filter(c => c.passed === true).length,
        candidateTotal: evaluation.checks.length,
        regressions: evaluation.regressions || [],
        accepted: evaluation.accepted,
        independentVerification,
        regressionCount: evaluation.regressions ? evaluation.regressions.length : 0,
        conclusion: passed
          ? "Hypothesis validated: candidate change passed all checks without regressions."
          : "Hypothesis refuted: candidate change failed checks or introduced regressions."
      };

      // Retain the result.
      await this._retainResult(result);

      return result;
    } catch (error) {
      const result = {
        experimentId,
        hypothesisId: hypothesis.id,
        hypothesisTitle: hypothesis.title,
        status: "error",
        passed: false,
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        error: String(error.message || error).slice(0, 300),
        conclusion: "Experiment could not be completed: " + String(error.message || error).slice(0, 200)
      };
      await this._retainResult(result);
      return result;
    }
  }

  // --- Retention ---
  // Store experiment results in the research directory for future reference.
  async _retainResult(result) {
    try {
      await fs.mkdir(this.researchDir, { recursive: true });
      const filePath = path.join(this.researchDir, result.experimentId + ".json");
      await fs.writeFile(filePath, JSON.stringify(result, null, 2), "utf8");
    } catch {
      // Retention failure is not fatal; the experiment result is still returned.
    }
  }

  // List all retained research results.
  async listResults() {
    await this._ensureInitialized();
    try {
      const entries = await fs.readdir(this.researchDir);
      const results = [];
      for (const entry of entries) {
        if (!/\.json$/i.test(entry)) continue;
        try {
          const content = await fs.readFile(path.join(this.researchDir, entry), "utf8");
          const parsed = JSON.parse(content);
          results.push(parsed);
        } catch {
          // Skip corrupt files.
        }
      }
      results.sort((a, b) => (a.startedAt || "") < (b.startedAt || "") ? -1 : 1);
      return results;
    } catch {
      return [];
    }
  }

  // Get summary of research results.
  async getSummary() {
    const results = await this.listResults();
    const validated = results.filter(r => r.status === "validated").length;
    const refuted = results.filter(r => r.status === "refuted").length;
    const errored = results.filter(r => r.status === "error").length;
    return {
      total: results.length,
      validated,
      refuted,
      errored,
      validationRate: results.length ? (validated / results.length * 100).toFixed(1) + "%" : "0%"
    };
  }
}

module.exports = {
  Researcher
};
