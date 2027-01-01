#!/usr/bin/env node
// Controlled self-improvement CLI.
//
// Default: analyze the LocalCoder source tree and print deterministic weaknesses.
// With --candidate <file.json> containing {"changes":[{"path","content"}]}:
//   - validate that protected paths are untouched
//   - evaluate the candidate only in a disposable copy
//   - compare check results with an isolated baseline
//   - NEVER apply changes to the active installation (a human approval token is
//     required through the module API before any active write can occur)

const fsp = require("node:fs/promises");
const path = require("node:path");
const {
  SelfImprovementEvaluator,
  analyzeSource,
  validateCandidateChanges
} = require("../src/agent/self-improvement");

const PROJECT_ROOT = path.resolve(__dirname, "..");

async function main() {
  const args = process.argv.slice(2);
  const readArg = (name) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : null;
  };
  const candidatePath = readArg("--candidate");
  const outPath = readArg("--out") || path.join(PROJECT_ROOT, ".localcoder-self-improve-result.json");
  const analysis = await analyzeSource(PROJECT_ROOT);
  console.log("Source analysis: " + analysis.sourceJsFiles + " JS files, " + analysis.sourceLines + " lines; " + analysis.testFiles + " test files, " + analysis.testCount + " tests (" + analysis.testLines + " lines).");
  console.log("Deterministic weaknesses: " + analysis.weaknesses.length);
  for (const weakness of analysis.weaknesses.slice(0, 15)) console.log("- [" + weakness.kind + "] " + weakness.path + ": " + weakness.detail);

  if (!candidatePath) {
    await fsp.writeFile(outPath, JSON.stringify({ mode: "analyze-only", activeProjectModified: false, analysis }, null, 2), "utf8");
    console.log("\nNo --candidate supplied. Analysis written to " + outPath + ". No files were changed.");
    return;
  }
  const candidateRaw = JSON.parse(await fsp.readFile(path.resolve(candidatePath), "utf8"));
  const changes = validateCandidateChanges(candidateRaw.changes);
  console.log("\nEvaluating candidate with " + changes.length + " file change(s) in an isolated copy...");
  const evaluator = new SelfImprovementEvaluator({ projectRoot: PROJECT_ROOT });
  const baseline = await evaluator.evaluateBaseline();
  console.log("Baseline checks: " + baseline.checks.map(item => item.command + "=" + (item.passed ? "passed" : "failed")).join("; "));
  const evaluation = await evaluator.evaluateCandidate({ candidateChanges: changes, baseline });
  console.log("Candidate accepted in isolated copy: " + evaluation.accepted);
  console.log("Checks: " + evaluation.checks.map(item => item.command + "=" + (item.passed ? "passed" : "failed")).join("; "));
  if (evaluation.regressions.length) console.log("Regressions: " + evaluation.regressions.join("; "));
  console.log("Active installation modified: " + evaluation.activeProjectModified + ". Human approval required before applying: " + evaluation.approvalRequired + ".");
  await fsp.writeFile(outPath, JSON.stringify({ mode: "candidate-evaluation", activeProjectModified: false, analysis, evaluation }, null, 2), "utf8");
  console.log("Evaluation written to " + outPath + ". No active files were changed.");
  if (!evaluation.accepted) process.exitCode = 2;
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
