'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TASKS, runTask, summarize } = require('../scripts/benchmark-suite');

const REQUIRED_CATEGORIES = [
  'algorithm-synthesis',
  'debugging',
  'multi-file-programming',
  'dom-manipulation',
  'persistent-storage',
  'async',
  'local-fixture-api',
  'refactoring',
  'error-handling',
  'regression-prevention'
];

test('benchmark suite has at least 30 unfamiliar tasks covering required engineering categories', () => {
  const unfamiliar = TASKS.filter(task => task.routine !== true);
  assert.ok(unfamiliar.length >= 30, 'expected at least 30 unfamiliar tasks, got ' + unfamiliar.length);
  const categories = new Set(unfamiliar.map(task => task.category));
  for (const category of REQUIRED_CATEGORIES) {
    assert.ok(categories.has(category), 'missing unfamiliar category: ' + category);
  }
  const coverage = TASKS.filter(task => task.coverageAdded === true);
  assert.deepEqual(
    coverage.map(task => task.id).sort(),
    [
      'api-local-fixture-client',
      'async-retry-operation',
      'debug-error-validation',
      'dom-render-list',
      'regression-preserve-utils',
      'storage-json-store'
    ]
  );
  // Original 41-task baseline tasks remain identifiable for comparable before/after reporting.
  assert.equal(TASKS.filter(task => task.coverageAdded !== true).length, 41);
});

test('summarize reports first-attempt, verified success, repair, regression, call, time, and false-claim metrics', () => {
  const results = [
    { id: 't1', passed: true, repairAttempts: 0, elapsedMs: 100, requestCount: 2, localReviewModelCalls: 1, routine: true },
    { id: 't2', passed: true, repairAttempts: 2, elapsedMs: 300, requestCount: 5, localReviewModelCalls: 1, routine: false },
    { id: 't3', passed: false, repairAttempts: 1, elapsedMs: 200, requestCount: 3, localReviewModelCalls: 0, routine: false },
    { id: 't4', passed: false, repairAttempts: 0, elapsedMs: 50, requestCount: 1, claimedComplete: true, falseCompletionClaim: true, regression: true, routine: false },
    { id: 't5', passed: true, repairAttempts: 0, elapsedMs: 150, requestCount: 3, localReviewModelCalls: 0, routine: false }
  ];
  const summary = summarize(results);
  assert.equal(summary.total, 5);
  assert.equal(summary.passed, 3);
  assert.equal(summary.completionRate, 60);
  assert.equal(summary.finalVerifiedSuccess, 3);
  assert.equal(summary.finalVerifiedSuccessRate, 60);
  assert.equal(summary.firstAttemptSuccess, 2);
  assert.equal(summary.firstAttemptSuccessRate, 40);
  assert.equal(summary.routineTotal, 1);
  assert.equal(summary.routinePassed, 1);
  assert.equal(summary.unfamiliarTotal, 4);
  assert.equal(summary.unfamiliarPassed, 2);
  assert.equal(summary.unfamiliarCompletionRate, 50);
  assert.equal(summary.tasksWithRepairAttempts, 2);
  assert.equal(summary.tasksPassedWithRepair, 1);
  assert.equal(summary.successfulRepairRate, 50);
  assert.equal(summary.totalRepairAttempts, 3);
  assert.equal(summary.regressionCount, 1);
  assert.equal(summary.regressionRate, 20);
  assert.deepEqual(summary.regressions, ['t4']);
  assert.equal(summary.falseCompletionClaims, 1);
  assert.equal(summary.falseCompletionRate, 20);
  assert.equal(summary.totalRequests, 14);
  assert.equal(summary.totalLocalReviewCalls, 2);
  assert.equal(summary.totalModelCalls, 16);
  assert.equal(summary.averageModelCalls, 3.2);
  assert.equal(summary.averageAgentModelCalls, 2.8);
  assert.equal(summary.totalElapsedMs, 800);
  assert.equal(summary.averageElapsedMs, 160);
  assert.equal(summary.averageCompletionTimeMs, 160);
  assert.equal(summary.averageCompletionTimeSeconds, 0.16);
  assert.equal(summary.medianCompletionTimeMs, 150);
});

test('all added coverage tasks pass the deterministic mock harness without false claims', async () => {
  for (const task of TASKS.filter(item => item.coverageAdded === true)) {
    const result = await runTask(task, { mode: 'mock', timeoutMs: 15000 });
    assert.equal(result.passed, true, task.id + ': ' + JSON.stringify(result.stages.map(stage => stage.verification)));
    assert.equal(result.finalVerifiedSuccess, true);
    assert.equal(result.firstAttemptSuccess, true);
    assert.equal(result.falseCompletionClaim, false);
    assert.equal(result.regression, false);
    assert.equal(result.baselineTask, false);
    assert.equal(result.coverageAdded, true);
  }
});

test('independent verification failure after an agent completion status is counted as a false completion claim', async () => {
  const base = TASKS.find(task => task.id === 'comprehension-pricing');
  const task = {
    ...base,
    id: 'metrics-false-claim-probe',
    routine: false,
    verify() {
      return { passed: false, details: ['forced independent failure'] };
    }
  };
  const result = await runTask(task, { mode: 'mock', timeoutMs: 15000 });
  assert.equal(result.passed, false);
  assert.equal(result.claimedComplete, true);
  assert.equal(result.falseCompletionClaim, true);
  assert.equal(result.stages[0].status, 'completed');
  assert.equal(result.stages[0].claimedComplete, true);
  assert.equal(result.stages[0].passed, false);
  assert.equal(result.stages[0].falseCompletionClaim, true);
  const summary = summarize([result]);
  assert.equal(summary.falseCompletionClaims, 1);
  assert.equal(summary.falseCompletionRate, 100);
  assert.equal(summary.finalVerifiedSuccess, 0);
});
