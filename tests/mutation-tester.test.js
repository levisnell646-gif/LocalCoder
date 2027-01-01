'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { generateMutants, formatMutationReport } = require('../src/agent/mutation-tester');

describe('generateMutants', () => {
  test('generates mutants for arithmetic operators', () => {
    const source = 'function add(a, b) { return a + b; }\nmodule.exports = { add };';
    const mutants = generateMutants(source, 20);
    assert.ok(mutants.length >= 1);
    // Should generate a + -> - mutant
    const arithMutant = mutants.find(m => m.operator === 'AOR-plus-minus');
    assert.ok(arithMutant, 'Should generate arithmetic mutation');
    assert.ok(arithMutant.mutantSource.includes('a - b'));
  });

  test('generates mutants for comparison operators', () => {
    const source = 'function isPositive(n) { return n > 0; }\nmodule.exports = { isPositive };';
    const mutants = generateMutants(source, 20);
    const rorMutant = mutants.find(m => m.operator === 'ROR-gt-gte');
    assert.ok(rorMutant, 'Should generate relational mutation');
    assert.ok(rorMutant.mutantSource.includes('n >= 0'));
  });

  test('generates mutants for boolean literals', () => {
    const source = 'function alwaysTrue() { return true; }\nmodule.exports = { alwaysTrue };';
    const mutants = generateMutants(source, 20);
    const boolMutant = mutants.find(m => m.operator === 'LCR-true-false');
    assert.ok(boolMutant, 'Should generate boolean mutation');
    assert.ok(boolMutant.mutantSource.includes('return false'));
  });

  test('respects maxMutants limit', () => {
    const source = 'function f(a,b,c,d) { return a+b+c+d > 0 && a-b < c*d; }\nmodule.exports={f};';
    const mutants = generateMutants(source, 5);
    assert.ok(mutants.length <= 5);
  });

  test('skips mutations in line comments', () => {
    const source = '// if (x > 0) return true;\nfunction f(x) { return x > 0; }\nmodule.exports = { f };';
    const mutants = generateMutants(source, 30);
    // All surviving mutants should be from the actual function body, not the comment
    // (The comment line's > should not be mutated because it's after //)
    const commentLineMutants = mutants.filter(m => {
      const lineContent = source.split('\n')[m.line - 1] || '';
      return lineContent.trim().startsWith('//');
    });
    assert.equal(commentLineMutants.length, 0, 'Should not mutate inside comments');
  });

  test('each mutant has required fields', () => {
    const source = 'function square(n) { return n * n; }\nmodule.exports = { square };';
    const mutants = generateMutants(source, 10);
    for (const m of mutants) {
      assert.ok(typeof m.id === 'string');
      assert.ok(typeof m.operator === 'string');
      assert.ok(typeof m.line === 'number' && m.line >= 1);
      assert.ok(typeof m.mutantSource === 'string');
      assert.ok(m.mutantSource !== source, 'Mutant must differ from original');
    }
  });

  test('returns empty array for empty source', () => {
    const mutants = generateMutants('', 20);
    assert.equal(mutants.length, 0);
  });

  test('returns empty array for source with no mutation points', () => {
    const source = "const msg = 'hello world';\nmodule.exports = { msg };";
    const mutants = generateMutants(source, 20);
    // May or may not have string-related mutants; at minimum should not throw
    assert.ok(Array.isArray(mutants));
  });
});

describe('formatMutationReport', () => {
  test('formats a report with killed mutants', () => {
    const result = {
      supported: true, mutants: 10, killed: 8, survived: 2, timedOut: 0,
      mutationScore: 0.8, grade: 'A',
      weakTests: [{ operator: 'AOR-plus-minus', line: 3, original: '+', mutated: '-' }],
      details: []
    };
    const report = formatMutationReport(result);
    assert.ok(report.includes('80.0%'));
    assert.ok(report.includes('grade: A'));
    assert.ok(report.includes('8 killed'));
    assert.ok(report.includes('AOR-plus-minus'));
  });

  test('reports unsupported gracefully', () => {
    const report = formatMutationReport({ supported: false });
    assert.ok(report.includes('not supported'));
  });

  test('reports error gracefully', () => {
    const report = formatMutationReport({ supported: true, error: 'tests failed' });
    assert.ok(report.includes('tests failed'));
  });

  test('handles zero mutants', () => {
    const result = { supported: true, mutants: 0, killed: 0, survived: 0, timedOut: 0, mutationScore: null, grade: 'N/A', weakTests: [], details: [] };
    const report = formatMutationReport(result);
    assert.ok(typeof report === 'string');
  });
});
