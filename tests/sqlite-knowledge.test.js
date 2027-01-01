'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const { KnowledgeDB } = require('../src/agent/sqlite-knowledge');

function tmpDb() {
  return path.join(os.tmpdir(), 'lc-test-' + crypto.randomUUID() + '.db');
}

function makeExperience(overrides = {}) {
  return {
    fingerprint: 'fp-' + crypto.randomUUID(),
    category: 'debugging',
    failureSignature: 'ReferenceError: foo is not defined',
    rootCause: 'foo was not exported from the module',
    correction: { summary: 'Add foo to module.exports', method: 'export-fix', paths: ['src/foo.js'] },
    failedApproaches: [{ approach: 'declare a new function', evidence: 'still not found' }],
    verification: { passed: true, checks: [{ command: 'node --test', passed: true, exitCode: 0 }], verifiedAt: new Date().toISOString() },
    source: 'test',
    ...overrides
  };
}

describe('KnowledgeDB — availability', () => {
  test('isAvailable reflects better-sqlite3 presence', () => {
    const db = new KnowledgeDB(tmpDb());
    // If better-sqlite3 is installed this should be true; we just check it returns a boolean
    assert.equal(typeof db.isAvailable, 'boolean');
  });

  test('constructor requires absolute path', () => {
    assert.throws(() => new KnowledgeDB('relative/path.db'), /absolute/);
  });
});

describe('KnowledgeDB — experience persistence', () => {
  test('records a new experience', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    const exp = makeExperience();
    const result = db.recordExperience(exp);
    assert.equal(result.saved, true);
    assert.equal(result.duplicate, false);
    assert.ok(result.id);
    db.close();
  });

  test('detects duplicate by fingerprint', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    const fp = 'fp-fixed-' + crypto.randomUUID();
    const exp = makeExperience({ fingerprint: fp });
    db.recordExperience(exp);
    const r2 = db.recordExperience(exp);
    assert.equal(r2.duplicate, true);
    assert.equal(r2.updated, true);
    db.close();
  });

  test('retrieves by category', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    db.recordExperience(makeExperience({ category: 'async-bug', failureSignature: 'Promise never resolves' }));
    const results = db.retrieveExperiences({ category: 'async-bug' });
    assert.ok(results.length >= 1);
    assert.equal(results[0].category, 'async-bug');
    db.close();
  });

  test('retrieve returns structured experience objects', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    db.recordExperience(makeExperience());
    const results = db.retrieveExperiences({ limit: 1 });
    assert.ok(Array.isArray(results));
    if (results.length) {
      const r = results[0];
      assert.ok(r.id);
      assert.ok(r.category);
      assert.ok(r.correction);
      assert.ok(typeof r.confidence === 'number');
    }
    db.close();
  });

  test('recordExperienceReuse updates counts', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    const result = db.recordExperience(makeExperience());
    const reuse = db.recordExperienceReuse(result.id, { success: true });
    assert.ok(reuse.reuseCount >= 1);
    db.close();
  });

  test('stats returns counts', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    db.recordExperience(makeExperience());
    const s = db.stats();
    assert.ok(s.experiences >= 1);
    assert.equal(typeof s.projectFacts, 'number');
    db.close();
  });
});

describe('KnowledgeDB — project memory', () => {
  test('stores and retrieves a fact', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    const pid = 'proj-' + crypto.randomUUID();
    const r = db.rememberFact({ projectId: pid, kind: 'solution', text: 'Always export the helper function', source: 'test' });
    assert.equal(r.saved, true);
    const facts = db.recallFacts({ projectId: pid });
    assert.ok(facts.length >= 1);
    assert.equal(facts[0].text, 'Always export the helper function');
    db.close();
  });

  test('deduplicates identical facts', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    const pid = 'proj-' + crypto.randomUUID();
    db.rememberFact({ projectId: pid, text: 'Use strict mode' });
    const r2 = db.rememberFact({ projectId: pid, text: 'Use strict mode' });
    assert.equal(r2.duplicate, true);
    db.close();
  });

  test('facts are project-scoped', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    const pid1 = 'proj-a-' + crypto.randomUUID();
    const pid2 = 'proj-b-' + crypto.randomUUID();
    db.rememberFact({ projectId: pid1, text: 'Fact for project A' });
    const facts = db.recallFacts({ projectId: pid2 });
    assert.ok(facts.every(f => f.text !== 'Fact for project A'));
    db.close();
  });
});

describe('KnowledgeDB — benchmark recording', () => {
  test('records and summarizes benchmarks', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    db.recordBenchmark({ suite: 'unit-test', taskType: 'bug-fix', model: 'qwen3.5:4b', outcome: 'verified', verified: true, wallMs: 5000 });
    db.recordBenchmark({ suite: 'unit-test', taskType: 'bug-fix', model: 'qwen3.5:4b', outcome: 'failed', verified: false, wallMs: 8000 });
    const summary = db.getBenchmarkSummary({ suite: 'unit-test' });
    assert.equal(summary.total, 2);
    assert.equal(summary.verified, 1);
    assert.equal(summary.failed, 1);
    assert.ok(summary.avgWallMs > 0);
    db.close();
  });
});

describe('KnowledgeDB — migration from JSON', () => {
  test('migrates valid JSON entries', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    const entries = [makeExperience(), makeExperience()];
    const result = db.migrateFromJSON(entries);
    assert.ok(result.migrated >= 1);
    db.close();
  });

  test('skips entries without verification.passed', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    const entries = [
      makeExperience(),
      { ...makeExperience(), verification: { passed: false } }
    ];
    const result = db.migrateFromJSON(entries);
    assert.equal(result.skipped, 1);
    db.close();
  });

  test('handles empty array', () => {
    const db = new KnowledgeDB(tmpDb());
    if (!db.isAvailable) return;
    const result = db.migrateFromJSON([]);
    assert.equal(result.migrated, 0);
    db.close();
  });
});
