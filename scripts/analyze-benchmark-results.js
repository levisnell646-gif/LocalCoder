#!/usr/bin/env node
'use strict';

// Compare a live benchmark report against the preserved pre-upgrade baseline
// log, and emit the per-task evidence needed for root-cause analysis.
//
// Usage:
//   node scripts/analyze-benchmark-results.js \
//     --report .localcoder-benchmark-suite-upgraded-phase7.json \
//     --baseline benchmark-artifacts/baseline-qwen35-41-20261228.txt \
//     --out benchmark-artifacts/upgraded-qwen35-47-comparison.json

const fs = require('node:fs');
const path = require('node:path');
const { TASKS } = require('./benchmark-suite');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function readArg(args, name, fallback = null) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
}

function parseBaselineLog(text) {
  const tasks = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^Running (\S+) \(([^)]+)\) \.\.\. (PASS|FAIL) \((\d+) ms, repairs (\d+)\)/);
    if (!match) continue;
    tasks.push({
      id: match[1],
      category: match[2],
      passed: match[3] === 'PASS',
      elapsedMs: Number(match[4]),
      repairAttempts: Number(match[5])
    });
  }
  const summaryLine = String(text || '').split(/\r?\n/).find(line => line.startsWith('Summary (')) || '';
  const regressionsMatch = summaryLine.match(/regressions ([^;]+)/);
  const regressions = regressionsMatch && regressionsMatch[1].trim() !== 'none'
    ? regressionsMatch[1].split(',').map(item => item.trim()).filter(Boolean)
    : [];
  const byId = new Map(TASKS.map(task => [task.id, task]));
  for (const item of tasks) {
    const task = byId.get(item.id);
    item.routine = task ? task.routine === true : false;
    item.baselineTask = true;
  }
  const pct = (numerator, denominator) => (denominator ? Number((numerator / denominator * 100).toFixed(2)) : 0);
  const total = tasks.length;
  const routine = tasks.filter(item => item.routine);
  const unfamiliar = tasks.filter(item => !item.routine);
  const passed = tasks.filter(item => item.passed);
  const repaired = tasks.filter(item => item.repairAttempts > 0);
  const repairedPassed = tasks.filter(item => item.passed && item.repairAttempts > 0);
  const elapsed = tasks.reduce((sum, item) => sum + item.elapsedMs, 0);
  return {
    taskCount: total,
    passed: passed.length,
    failed: total - passed.length,
    completionRate: pct(passed.length, total),
    routineTotal: routine.length,
    routinePassed: routine.filter(item => item.passed).length,
    routineCompletionRate: pct(routine.filter(item => item.passed).length, routine.length),
    unfamiliarTotal: unfamiliar.length,
    unfamiliarPassed: unfamiliar.filter(item => item.passed).length,
    unfamiliarCompletionRate: pct(unfamiliar.filter(item => item.passed).length, unfamiliar.length),
    firstAttemptSuccess: passed.filter(item => item.repairAttempts === 0).length,
    firstAttemptSuccessRate: pct(passed.filter(item => item.repairAttempts === 0).length, total),
    tasksWithRepairAttempts: repaired.length,
    tasksPassedWithRepair: repairedPassed.length,
    successfulRepairRate: pct(repairedPassed.length, repaired.length),
    totalRepairAttempts: tasks.reduce((sum, item) => sum + item.repairAttempts, 0),
    totalElapsedMs: elapsed,
    averageCompletionTimeMs: total ? Math.round(elapsed / total) : 0,
    regressions: regressions.length,
    regressionsList: regressions,
    falseCompletionClaims: null,
    falseCompletionNote: 'Not recorded in the preserved baseline log; not fabricated.',
    tasks
  };
}

function summarizeReport(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  const total = list.length;
  const pct = (numerator, denominator) => (denominator ? Number((numerator / denominator * 100).toFixed(2)) : 0);
  const passed = list.filter(item => item.passed === true);
  const routine = list.filter(item => item.routine === true);
  const unfamiliar = list.filter(item => item.routine !== true);
  const repaired = list.filter(item => Number(item.repairAttempts) > 0);
  const repairedPassed = list.filter(item => item.passed && Number(item.repairAttempts) > 0);
  const elapsed = list.reduce((sum, item) => sum + Number(item.elapsedMs || 0), 0);
  return {
    taskCount: total,
    passed: passed.length,
    failed: total - passed.length,
    completionRate: pct(passed.length, total),
    routineTotal: routine.length,
    routinePassed: routine.filter(item => item.passed).length,
    routineCompletionRate: pct(routine.filter(item => item.passed).length, routine.length),
    unfamiliarTotal: unfamiliar.length,
    unfamiliarPassed: unfamiliar.filter(item => item.passed).length,
    unfamiliarCompletionRate: pct(unfamiliar.filter(item => item.passed).length, unfamiliar.length),
    firstAttemptSuccess: passed.filter(item => Number(item.repairAttempts) === 0).length,
    firstAttemptSuccessRate: pct(passed.filter(item => Number(item.repairAttempts) === 0).length, total),
    tasksWithRepairAttempts: repaired.length,
    tasksPassedWithRepair: repairedPassed.length,
    successfulRepairRate: pct(repairedPassed.length, repaired.length),
    totalRepairAttempts: list.reduce((sum, item) => sum + Number(item.repairAttempts || 0), 0),
    totalRequests: list.reduce((sum, item) => sum + Number(item.requestCount || 0), 0),
    totalModelCalls: list.reduce((sum, item) => sum + Number(item.modelCalls || 0), 0),
    totalElapsedMs: elapsed,
    averageCompletionTimeMs: total ? Math.round(elapsed / total) : 0,
    regressions: list.filter(item => item.regression === true).map(item => item.id),
    falseCompletionClaims: list.filter(item => item.falseCompletionClaim === true).length
  };
}

function stageFailureEvidence(task) {
  const stages = Array.isArray(task.stages) ? task.stages : [];
  return stages.map((stage, index) => ({
    stage: index + 1,
    status: stage.status,
    passed: stage.passed,
    claimedComplete: stage.claimedComplete === true,
    falseCompletionClaim: stage.falseCompletionClaim === true,
    testRunPassed: stage.testRunPassed === true,
    testsUnchanged: stage.testsUnchanged,
    regression: stage.regression === true,
    elapsedMs: stage.elapsedMs,
    requestCount: stage.requestCount,
    repairAttempts: stage.repairAttempts,
    verification: stage.verification || null,
    unmetCriteria: stage.unmetCriteria || [],
    objectiveCriteria: stage.objectiveCriteria || [],
    taskErrors: stage.taskErrors || [],
    recentActions: stage.recentActions || [],
    recentObservations: stage.recentObservations || [],
    summary: stage.summary || null,
    error: stage.error || null
  }));
}

function main() {
  const args = process.argv.slice(2);
  const reportPath = path.resolve(PROJECT_ROOT, readArg('--report', '.localcoder-benchmark-suite-upgraded-phase7.json'));
  const baselinePath = path.resolve(PROJECT_ROOT, readArg('--baseline', 'benchmark-artifacts/baseline-qwen35-41-20261228.txt'));
  const outPath = readArg('--out', null);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const baseline = parseBaselineLog(fs.readFileSync(baselinePath, 'utf8'));
  const baselineById = new Map((baseline.tasks || []).map(item => [item.id, item]));
  const originalTasks = (report.tasks || []).filter(task => task.baselineTask !== false);
  const originalSummary = summarizeReport(originalTasks);
  const fullSummary = summarizeReport(report.tasks || []);
  const transitions = {
    baselinePassToUpgradedPass: [],
    baselinePassToUpgradedFail: [],
    baselineFailToUpgradedPass: [],
    baselineFailToUpgradedFail: []
  };
  for (const task of originalTasks) {
    const old = baselineById.get(task.id);
    if (!old) continue;
    const key = old.passed
      ? (task.passed ? 'baselinePassToUpgradedPass' : 'baselinePassToUpgradedFail')
      : (task.passed ? 'baselineFailToUpgradedPass' : 'baselineFailToUpgradedFail');
    transitions[key].push(task.id);
  }
  const failures = (report.tasks || []).filter(task => task.passed !== true).map(task => ({
    id: task.id,
    category: task.category,
    routine: task.routine === true,
    baselineTask: task.baselineTask !== false,
    coverageAdded: task.coverageAdded === true,
    elapsedMs: task.elapsedMs,
    repairAttempts: task.repairAttempts,
    requestCount: task.requestCount,
    localReviewModelCalls: task.localReviewModelCalls,
    modelCalls: task.modelCalls,
    regression: task.regression === true,
    falseCompletionClaim: task.falseCompletionClaim === true,
    baselineResult: baselineById.get(task.id) || null,
    stages: stageFailureEvidence(task),
    diagnosis: null
  }));
  const comparison = {
    generatedAt: new Date().toISOString(),
    report: path.relative(PROJECT_ROOT, reportPath).replace(/\\/g, '/'),
    baseline: path.relative(PROJECT_ROOT, baselinePath).replace(/\\/g, '/'),
    model: report.model,
    mode: report.mode,
    fullSuite: fullSummary,
    original41: {
      baseline,
      upgraded: originalSummary,
      delta: {
        passed: originalSummary.passed - baseline.passed,
        passedPercentagePoints: Number((originalSummary.completionRate - baseline.completionRate).toFixed(2)),
        routinePassed: originalSummary.routinePassed - baseline.routinePassed,
        unfamiliarPassed: originalSummary.unfamiliarPassed - baseline.unfamiliarPassed,
        firstAttemptSuccess: originalSummary.firstAttemptSuccess - baseline.firstAttemptSuccess,
        totalRepairAttempts: originalSummary.totalRepairAttempts - baseline.totalRepairAttempts,
        averageCompletionTimeMs: originalSummary.averageCompletionTimeMs - baseline.averageCompletionTimeMs
      },
      transitions
    },
    failures
  };
  const output = JSON.stringify(comparison, null, 2) + '\n';
  if (outPath) {
    const absoluteOut = path.resolve(PROJECT_ROOT, outPath);
    fs.mkdirSync(path.dirname(absoluteOut), { recursive: true });
    fs.writeFileSync(absoluteOut, output, 'utf8');
    console.log('Comparison written to ' + absoluteOut);
  }
  console.log(JSON.stringify({
    baseline: {
      passed: baseline.passed,
      total: baseline.taskCount,
      routine: baseline.routinePassed + '/' + baseline.routineTotal,
      unfamiliar: baseline.unfamiliarPassed + '/' + baseline.unfamiliarTotal,
      firstAttempt: baseline.firstAttemptSuccess,
      passageWithRepair: baseline.tasksPassedWithRepair,
      repairAttempts: baseline.totalRepairAttempts,
      averageMs: baseline.averageCompletionTimeMs
    },
    upgradedOriginal41: originalSummary,
    upgradedFull47: fullSummary,
    transitions
  }, null, 2));
}

if (require.main === module) main();

module.exports = { parseBaselineLog, summarizeReport };
