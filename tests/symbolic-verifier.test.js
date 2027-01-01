'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  verifyConstraints,
  detectContradictions,
  verifyBoundedProperty,
  verifyMathClaim,
  verifyFormulaMatch
} = require('../src/agent/symbolic-verifier');

describe('verifyConstraints', () => {
  test('satisfiable simple constraints', async () => {
    const result = await verifyConstraints(['x > 0', 'x < 10']);
    if (!result.supported) return; // z3 not available
    assert.equal(result.satisfiable, true);
    assert.ok(result.model);
    assert.ok(result.model.x > 0 && result.model.x < 10);
  });

  test('unsatisfiable contradictory constraints', async () => {
    const result = await verifyConstraints(['x > 10', 'x < 5']);
    if (!result.supported) return;
    assert.equal(result.satisfiable, false);
    assert.equal(result.unsatisfiable, true);
  });

  test('single var equality', async () => {
    const result = await verifyConstraints(['x = 42']);
    if (!result.supported) return;
    assert.equal(result.satisfiable, true);
    assert.equal(result.model.x, 42);
  });

  test('multi-var constraints', async () => {
    const result = await verifyConstraints(['x > 0', 'y > x', 'y < 100']);
    if (!result.supported) return;
    assert.equal(result.satisfiable, true);
  });

  test('empty constraints are satisfiable', async () => {
    const result = await verifyConstraints([]);
    if (!result.supported) return;
    assert.equal(result.satisfiable, true);
  });

  test('returns supported: false when z3 unavailable without throwing', async () => {
    // This can't mock unavailability, but confirms the call doesn't throw
    const result = await verifyConstraints(['a > 1']);
    assert.ok('supported' in result);
  });
});

describe('detectContradictions', () => {
  test('no contradictions in consistent criteria', async () => {
    const criteria = [
      { id: 'C1', description: 'The result must be greater than 0' },
      { id: 'C2', description: 'The result must be less than 100' }
    ];
    const result = await detectContradictions(criteria);
    assert.ok(Array.isArray(result.contradictions));
    assert.equal(result.contradictions.length, 0);
  });

  test('detects contradictory bounds on same variable', async () => {
    const criteria = [
      { id: 'C1', description: 'count must be greater than 10' },
      { id: 'C2', description: 'count must be less than 5' }
    ];
    const result = await detectContradictions(criteria);
    if (!result.supported) return;
    assert.ok(result.contradictions.length >= 1);
    assert.ok(result.contradictions[0].ids.includes('C1') || result.contradictions[0].ids.includes('C2'));
  });

  test('fewer than 2 criteria return empty', async () => {
    const result = await detectContradictions([{ id: 'C1', description: 'x > 0' }]);
    assert.equal(result.contradictions.length, 0);
  });

  test('returns expected shape', async () => {
    const result = await detectContradictions([
      { id: 'A', description: 'value must be at least 1' },
      { id: 'B', description: 'value at most 100' }
    ]);
    assert.ok('supported' in result);
    assert.ok(Array.isArray(result.contradictions));
  });
});

describe('verifyBoundedProperty', () => {
  test('no contradictions in consistent assertions', async () => {
    const contract = {
      functionName: 'square',
      kind: 'multiply',
      assertions: [
        { name: 'sq:0', functionName: 'square', args: [0], expected: 0 },
        { name: 'sq:1', functionName: 'square', args: [1], expected: 1 },
        { name: 'sq:2', functionName: 'square', args: [2], expected: 4 }
      ]
    };
    const result = await verifyBoundedProperty(contract);
    assert.equal(result.supported, true);
    assert.equal(result.allPassed, true);
    assert.equal(result.contradictions.length, 0);
  });

  test('detects contradictory assertions for same input', async () => {
    const contract = {
      functionName: 'foo',
      assertions: [
        { name: 'a', functionName: 'foo', args: [1], expected: 10 },
        { name: 'b', functionName: 'foo', args: [1], expected: 20 }
      ]
    };
    const result = await verifyBoundedProperty(contract);
    assert.equal(result.supported, true);
    assert.equal(result.allPassed, false);
    assert.ok(result.contradictions.length >= 1);
  });

  test('no assertions returns supported:false', async () => {
    const result = await verifyBoundedProperty({ functionName: 'x', assertions: [] });
    assert.equal(result.supported, false);
  });
});

describe('verifyMathClaim', () => {
  test('simplifies an expression', () => {
    const result = verifyMathClaim('simplify(x**2 - x**2)');
    if (!result.supported) return;
    assert.ok(result.result !== null);
    assert.equal(result.result.trim(), '0');
  });

  test('reports error for invalid expression', () => {
    const result = verifyMathClaim('definitely_not_a_valid_expression_xyz_123()');
    if (!result.supported) return;
    assert.ok(result.error || result.result === null);
  });

  test('returns supported: false when python missing', () => {
    // Can't mock Python absence, but confirms no throw
    const result = verifyMathClaim('1 + 1');
    assert.ok('supported' in result);
  });
});

describe('verifyFormulaMatch', () => {
  test('triangle numbers formula matches actual', () => {
    const result = verifyFormulaMatch('n*(n+1)/2', [0, 1, 2, 3, 4, 5], n => n * (n + 1) / 2);
    if (!result.supported) return;
    assert.equal(result.allPassed, true);
    assert.equal(result.failures.length, 0);
  });

  test('detects wrong implementation', () => {
    const result = verifyFormulaMatch('n*(n+1)/2', [1, 2, 3, 4], n => n * n);
    if (!result.supported) return;
    assert.ok(result.failures.length >= 1);
    assert.equal(result.allPassed, false);
  });

  test('requires function argument', () => {
    const result = verifyFormulaMatch('n**2', [1, 2], null);
    assert.equal(result.supported, false);
  });
});
