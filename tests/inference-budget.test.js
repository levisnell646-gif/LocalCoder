'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  DIFFICULTY,
  classifyDifficulty,
  selectModel,
  InferenceBudget,
  decomposeTask,
  selectReasoningStrategy,
  FAST_MODELS,
  DEEP_MODELS
} = require('../src/agent/inference-budget');

describe('classifyDifficulty', () => {
  test('short simple request is easy', () => {
    const d = classifyDifficulty('Write a function that returns hello world');
    assert.ok(d <= DIFFICULTY.EASY);
  });

  test('multi-file refactor is hard', () => {
    const d = classifyDifficulty('Refactor the authentication module across multiple files');
    assert.ok(d >= DIFFICULTY.HARD);
  });

  test('algorithm task is medium or above', () => {
    const d = classifyDifficulty('Implement a binary search algorithm');
    assert.ok(d >= DIFFICULTY.MEDIUM);
  });

  test('many criteria raises difficulty', () => {
    const d1 = classifyDifficulty('write a function', { criteriaCount: 1 });
    const d2 = classifyDifficulty('write a function', { criteriaCount: 8 });
    assert.ok(d2 >= d1);
  });

  test('returns value in [1,5]', () => {
    for (const req of ['fix typo', 'build a compiler', 'rename variable x to y', 'implement RSA encryption']) {
      const d = classifyDifficulty(req);
      assert.ok(d >= 1 && d <= 5, 'difficulty out of range: ' + d + ' for: ' + req);
    }
  });
});

describe('selectModel', () => {
  const available = [...FAST_MODELS, ...DEEP_MODELS];

  test('easy task selects fast model', () => {
    const result = selectModel(DIFFICULTY.EASY, { availableModels: available });
    assert.ok(FAST_MODELS.includes(result.model), 'Expected fast model, got: ' + result.model);
    assert.equal(result.escalated, false);
  });

  test('hard task selects deep model', () => {
    const result = selectModel(DIFFICULTY.HARD, { availableModels: available });
    assert.ok(DEEP_MODELS.includes(result.model) || result.escalated, 'Expected escalated model');
    assert.equal(result.escalated, true);
  });

  test('force model overrides everything', () => {
    const result = selectModel(DIFFICULTY.TRIVIAL, { availableModels: available, forceModel: 'custom:model' });
    assert.equal(result.model, 'custom:model');
    assert.equal(result.reason, 'forced');
  });

  test('falls back to any available when preferred not in list', () => {
    const result = selectModel(DIFFICULTY.MEDIUM, { availableModels: ['only-model:1b'] });
    assert.equal(result.model, 'only-model:1b');
    assert.equal(result.reason, 'fallback');
  });

  test('failure count triggers escalation', () => {
    const result = selectModel(DIFFICULTY.EASY, { availableModels: available, currentFailures: 3 });
    assert.equal(result.escalated, true);
  });
});

describe('InferenceBudget', () => {
  test('tracks token consumption', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.MEDIUM });
    budget.consume({ promptTokens: 1000, generatedTokens: 500, wallMs: 2000 });
    const s = budget.status();
    assert.equal(s.tokensUsed, 1500);
    assert.ok(s.tokenFraction > 0);
  });

  test('detects token exhaustion', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.TRIVIAL });
    budget.consume({ promptTokens: budget.tokenBudget + 100 });
    assert.equal(budget.isTokenExhausted(), true);
  });

  test('detects repair exhaustion', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.EASY });
    for (let i = 0; i < budget.maxRepairIterations + 1; i++) budget.recordRepairAttempt();
    assert.equal(budget.isRepairExhausted(), true);
  });

  test('detects stall from repeated summaries', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.MEDIUM });
    for (let i = 0; i < 5; i++) budget.recordThoughtSummary('the function should return the sum of all elements');
    assert.equal(budget.isStalled(), true);
  });

  test('no stall with varied summaries', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.MEDIUM });
    budget.recordThoughtSummary('investigating the failing test');
    budget.recordThoughtSummary('reading the source file for hints');
    budget.recordThoughtSummary('identifying root cause in line 42');
    budget.recordThoughtSummary('writing the fix for the off-by-one error');
    assert.equal(budget.isStalled(), false);
  });

  test('detects stall from repeated tool calls', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.MEDIUM });
    for (let i = 0; i < 4; i++) budget.recordToolCall('read_file', 'src/foo.js');
    assert.equal(budget.isStalled(), true);
  });

  test('escalation increases budgets', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.HARD });
    const tokenBefore = budget.tokenBudget;
    budget.recordEscalation('qwen3.5:9b');
    assert.ok(budget.tokenBudget > tokenBefore);
    assert.equal(budget.model, 'qwen3.5:9b');
  });

  test('shouldEscalate true after 2 repair attempts on hard task', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.HARD });
    budget.recordRepairAttempt();
    budget.recordRepairAttempt();
    assert.equal(budget.shouldEscalate(), true);
  });

  test('shouldEscalate false after already escalated', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.HARD });
    budget.recordRepairAttempt();
    budget.recordRepairAttempt();
    budget.recordEscalation('qwen3.5:9b');
    assert.equal(budget.shouldEscalate(), false);
  });

  test('status returns expected shape', () => {
    const budget = new InferenceBudget({ difficulty: DIFFICULTY.MEDIUM, model: 'qwen3.5:4b', taskId: 'test-123' });
    const s = budget.status();
    assert.ok(s.taskId);
    assert.ok(typeof s.difficulty === 'number');
    assert.ok(typeof s.exhausted === 'boolean');
    assert.ok(typeof s.stalled === 'boolean');
  });
});

describe('decomposeTask', () => {
  test('decomposes numbered list', () => {
    const req = `Create the following functions:
1. add(a, b) returns sum
2. subtract(a, b) returns difference
3. multiply(a, b) returns product`;
    const result = decomposeTask(req);
    assert.equal(result.decomposed, true);
    assert.ok(result.subObjectives.length >= 2);
  });

  test('single-step task not decomposed', () => {
    const result = decomposeTask('Write a function to compute factorial');
    assert.equal(result.decomposed, false);
  });

  test('returns valid structure', () => {
    const result = decomposeTask('do x\n1. step one\n2. step two\n3. step three');
    assert.ok(Array.isArray(result.subObjectives));
    assert.equal(typeof result.decomposed, 'boolean');
  });
});

describe('selectReasoningStrategy', () => {
  test('returns direct_generation for easy tasks', () => {
    const strategies = selectReasoningStrategy({ difficulty: DIFFICULTY.EASY });
    assert.ok(strategies.includes('direct_generation'));
  });

  test('returns hypothesis_then_verify for hard tasks', () => {
    const strategies = selectReasoningStrategy({ difficulty: DIFFICULTY.HARD });
    assert.ok(strategies.includes('hypothesis_then_verify'));
  });

  test('includes symbolic_verification when constraints present', () => {
    const strategies = selectReasoningStrategy({ difficulty: DIFFICULTY.MEDIUM, hasConstraints: true });
    assert.ok(strategies.includes('symbolic_verification'));
  });

  test('includes symbolic_math when math content', () => {
    const strategies = selectReasoningStrategy({ difficulty: DIFFICULTY.MEDIUM, hasMathContent: true });
    assert.ok(strategies.includes('symbolic_math'));
  });

  test('includes root_cause_trace on assertion-mismatch errors', () => {
    const strategies = selectReasoningStrategy({ difficulty: DIFFICULTY.MEDIUM, errorKinds: ['assertion-mismatch'] });
    assert.ok(strategies.includes('root_cause_trace'));
  });

  test('includes restart_from_scratch after long stall', () => {
    const strategies = selectReasoningStrategy({ difficulty: DIFFICULTY.MEDIUM, iterationsSinceLastProgress: 4 });
    assert.ok(strategies.includes('restart_from_scratch'));
  });

  test('always returns at least one strategy', () => {
    const strategies = selectReasoningStrategy({});
    assert.ok(strategies.length >= 1);
  });
});
