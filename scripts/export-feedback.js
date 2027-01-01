#!/usr/bin/env node
'use strict';

// Phase 6 feedback dataset export CLI.
//
// Usage:
//   node scripts/export-feedback.js --input <path-to-experiences.json-or-dir> [--out <dir>]
//        [--validation-ratio 0.2] [--held-out-ids id1,id2]
//
// Produces disjoint train.jsonl, validation.jsonl, heldout.jsonl and manifest.json.
// Verified experiences only. Permanently held-out benchmark answers/fixtures are
// never written to any dataset file.

const path = require('node:path');
const { exportFeedbackDatasets } = require('../src/agent/feedback-export');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function readArg(args, name, fallback = null) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/export-feedback.js --input <experiences.json|dir> [--out <dir>] [--validation-ratio 0.2] [--held-out-ids id1,id2]');
    return;
  }
  const input = readArg(args, '--input');
  if (!input) throw new Error('--input is required (path to an experiences.json store, store directory, or experience JSONL).');
  const outDir = path.resolve(PROJECT_ROOT, readArg(args, '--out', 'feedback-datasets'));
  const ratioRaw = readArg(args, '--validation-ratio', '0.2');
  const validationRatio = Number(ratioRaw);
  if (!Number.isFinite(validationRatio) || validationRatio < 0 || validationRatio > 0.9) {
    throw new Error('--validation-ratio must be a number between 0 and 0.9.');
  }
  const heldOutIds = String(readArg(args, '--held-out-ids', '') || '')
    .split(',').map(item => item.trim()).filter(Boolean);
  const report = await exportFeedbackDatasets({
    input: path.resolve(process.cwd(), input),
    outDir,
    validationRatio,
    heldOutTaskIds: heldOutIds
  });
  console.log('Feedback export complete:', report.counts);
  console.log('Train: ' + report.files.train + ' (' + report.manifest.splits.train.count + ' records)');
  console.log('Validation: ' + report.files.validation + ' (' + report.manifest.splits.validation.count + ' records)');
  console.log('Held-out: ' + report.files.heldout + ' (' + report.manifest.splits.heldout.taskCount + ' evaluation-only prompts, answers excluded)');
  console.log('Manifest: ' + report.files.manifest);
  console.log('Safeguards: verifiedOnly=' + report.manifest.safeguards.verifiedOnly +
    ', trainValidationDisjoint=' + report.manifest.safeguards.trainValidationDisjoint +
    ', heldOutExcludedFromTraining=' + report.manifest.safeguards.heldOutExcludedFromTraining +
    ', heldOutAnswersIncluded=' + report.manifest.safeguards.heldOutAnswersIncludedInDatasets);
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
