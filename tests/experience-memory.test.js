'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  ExperienceStore,
  normalizeExperience,
  classifyTaskCategory,
  formatExperiencesForPrompt
} = require('../src/agent/experience-memory');
const { AgentRuntime } = require('../src/agent/agent-runtime');
const { AgentEngine } = require('../src/agent/agent-engine');
const { TASKS, createMockAdapter } = require('../scripts/benchmark-suite');

async function tempStore(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-exp-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  return { base, store: new ExperienceStore(path.join(base, 'experiences.json')) };
}

function verifiedLesson(overrides = {}) {
  return {
    category: 'debugging',
    failureSignature: 'assertion-mismatch clamp bounds range.test.js',
    rootCause: 'clamp returned Math.max(value, value) instead of bounding the maximum.',
    correction: {
      summary: 'Use Math.min(Math.max(value, min), max) to clamp both bounds.',
      method: 'contract',
      paths: ['range.js']
    },
    failedApproaches: [{ approach: 'Replace the upper bound with the lower bound.', evidence: 'Failed clamp bounds test.' }],
    verification: { passed: true, checks: [{ command: 'npm test', passed: true, exitCode: 0 }], verifiedAt: new Date().toISOString() },
    source: 'unit-test',
    ...overrides
  };
}

test('experience memory rejects unverified lessons, incomplete records, and credentials', async t => {
  const { store } = await tempStore(t);
  await assert.rejects(() => store.record(verifiedLesson({ verification: { passed: false, checks: [] } })), /rejects unverified lessons/);
  await assert.rejects(() => store.record(verifiedLesson({ verification: { passed: true, checks: [{ command: 'npm test', passed: false, exitCode: 1 }] } })), /rejects unverified lessons/);
  await assert.rejects(() => store.record(verifiedLesson({ rootCause: '' })), /rootCause/);
  await assert.rejects(() => store.record(verifiedLesson({ correction: null })), /successful correction/);
  await assert.rejects(() => store.record(verifiedLesson({ rootCause: 'Leaked api_key=supersecretvalue while editing.' })), /credentials|private keys/i);
  assert.throws(() => normalizeExperience(verifiedLesson({ correction: { summary: 'Use token: abcdef123456789', paths: ['a.js'] } })), /credentials|private keys/i);
  assert.deepEqual(await store.load(), []);
});

test('experience memory persists, deduplicates, tracks reuse history, and updates confidence', async t => {
  const { base, store } = await tempStore(t);
  const first = await store.record(verifiedLesson());
  assert.equal(first.saved, true);
  assert.equal(first.updated, false);
  assert.equal(first.duplicate, false);
  const second = await store.record(verifiedLesson({
    failedApproaches: [{ approach: 'Return the input unchanged.', evidence: 'Test still failed.' }],
    correction: { summary: 'Use Math.min(Math.max(value, min), max) to clamp both bounds.', method: 'contract', paths: ['range.js', 'helpers.js'] }
  }));
  assert.equal(second.updated, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.id, first.id);
  const reopened = new ExperienceStore(path.join(base, 'experiences.json'));
  const entries = await reopened.load();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].verificationCount, 2);
  assert.equal(entries[0].failedApproaches.length, 2);
  assert.deepEqual(entries[0].correction.paths, ['range.js', 'helpers.js']);
  const confidenceBefore = entries[0].confidence;
  const reuse = await reopened.recordReuse(first.id, { success: true, verified: true });
  assert.equal(reuse.reuseCount, 1);
  assert.equal(reuse.successCount, 3);
  assert.ok(reuse.confidence >= confidenceBefore);
  const failedReuse = await reopened.recordReuse(first.id, { success: false, verified: true });
  assert.equal(failedReuse.failureCount, 1);
  assert.ok(failedReuse.confidence < reuse.confidence);
  const after = await reopened.load();
  assert.equal(after[0].reuseHistory.length, 2);
  assert.equal(after[0].reuseHistory[1].success, false);
});

test('experience retrieval returns relevant verified lessons and preserves failed approaches to avoid', async t => {
  const { store } = await tempStore(t);
  await store.record(verifiedLesson());
  await store.record(verifiedLesson({
    category: 'refactoring',
    failureSignature: 'refactor duplicate discount computation',
    rootCause: 'Repeated discount logic remained in computeTotals.',
    correction: { summary: 'Extract applyDiscount helper and call it from computeTotals.', method: 'isolate', paths: ['report.js'] },
    failedApproaches: [{ approach: 'Rename the existing function only.', evidence: 'Behavior unchanged.' }]
  }));
  const relevant = await store.retrieve({ category: 'debugging', failureSignature: 'clamp assertion mismatch range.test.js', query: 'clamp bound', limit: 2 });
  assert.ok(relevant.length >= 1);
  assert.equal(relevant[0].category, 'debugging');
  assert.match(relevant[0].rootCause, /Math\.max/);
  const prompt = formatExperiencesForPrompt(relevant);
  assert.match(prompt, /Verified prior experiences/);
  assert.match(prompt, /Failed approaches to avoid/);
  assert.match(prompt, /Math\.min\(Math\.max/);

  const updated = await store.recordFailedApproach({
    category: 'debugging',
    failureSignature: 'assertion-mismatch clamp bounds range.test.js',
    approach: 'Swap only the lower bound.',
    evidence: 'Test still failed.'
  });
  assert.equal(updated.recorded, true);
  assert.equal(updated.failedApproachCount, 2);
  const noLesson = await store.recordFailedApproach({
    category: 'debugging',
    failureSignature: 'unheard-of failure',
    approach: 'Guess a fix.'
  });
  assert.equal(noLesson.recorded, false);
  assert.match(noLesson.reason, /unverified lessons are not stored/);
  await assert.rejects(() => store.recordFailedApproach({
    category: 'debugging',
    failureSignature: 'assertion-mismatch clamp bounds range.test.js',
    approach: 'Set password=supersecret123'
  }), /credentials|private keys/i);
});

test('task category classification is deterministic and covers benchmark families', () => {
  assert.equal(classifyTaskCategory({ originalRequest: 'Refactor report.js by extracting applyDiscount.' }), 'refactoring');
  assert.equal(classifyTaskCategory({ originalRequest: 'The test suite fails because safeGet throws. Fix it.' }), 'debugging');
  assert.equal(classifyTaskCategory({ originalRequest: 'Create a TodoList class with add and remove.' }), 'application-creation');
  assert.equal(classifyTaskCategory({ originalRequest: 'Implement mergeSort(array) returning a sorted array.' }), 'algorithm');
});

test('runtime records only verified experiences, retrieves them on the next failure, and counts reuse', async t => {
  const marker = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (marker !== undefined) process.env.NODE_TEST_CONTEXT = marker; });
  const base = fsSync.mkdtempSync(path.join(__dirname, '../.experience-runtime-'));
  t.after(() => fsSync.rmSync(base, { recursive: true, force: true }));
  const task = TASKS.find(item => item.id === 'bugfix-clamp-range');
  const broken = [{ path: 'range.js', content: task.fixture['range.js'].replace('Math.max(value, min)', 'Math.max(value, value)') }];

  async function runOnce(generator) {
    const root = path.join(base, 'workspace-' + Math.random().toString(16).slice(2));
    fsSync.mkdirSync(root, { recursive: true });
    for (const [name, data] of Object.entries(task.fixture)) fsSync.writeFileSync(path.join(root, name), data);
    const adapter = createMockAdapter(broken);
    adapter.analyzeObjective = createMockAdapter(task.mock.changes).analyzeObjective;
    const runtime = new AgentRuntime({
      root,
      modelAdapter: adapter,
      autonomous: true,
      taskDirectory: path.join(base, 'tasks'),
      memoryDirectory: path.join(base, 'memory'),
      proposalEngine: new AgentEngine({ recoveryDirectory: path.join(base, 'recovery') }),
      repairCandidateGenerator: generator
    });
    return runtime.run(task.request);
  }

  const first = await runOnce(() => ({ candidates: [
    { summary: 'bad candidate', changes: [{ path: 'range.js', content: 'function clamp(value, min, max) { return min; }\nmodule.exports = { clamp };\n' }] },
    { summary: 'verified clamp fix', changes: task.mock.changes }
  ] }));
  assert.equal(first.status, 'completed', first.error || first.summary);
  assert.ok(first.autonomous.experience.recordedId);
  const memoryPath = path.join(base, 'memory', 'experiences.json');
  const store = new ExperienceStore(memoryPath);
  let entries = await store.load();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].category, 'debugging');
  assert.equal(entries[0].verification.passed, true);
  assert.ok(entries[0].failedApproaches.some(item => item.approach === 'bad candidate'));

  let seenExperiences = 0;
  const second = await runOnce(input => {
    seenExperiences = input.verifiedExperiences.length;
    assert.match(input.experienceGuidance, /Verified prior experiences/);
    return { candidates: [{ summary: 'verified clamp fix', changes: task.mock.changes }] };
  });
  assert.equal(second.status, 'completed', second.error || second.summary);
  assert.ok(seenExperiences >= 1);
  assert.ok(second.autonomous.experience.retrievedIds.includes(first.autonomous.experience.recordedId));
  entries = await store.load();
  assert.equal(entries[0].reuseCount, 1);
  assert.equal(entries[0].updatedAt >= entries[0].createdAt, true);

  // A failed run must not store an unverified correction.
  const third = await runOnce(() => ({ candidates: [
    { summary: 'still wrong', changes: [{ path: 'range.js', content: 'function clamp(value, min, max) { return value; }\nmodule.exports = { clamp };\n' }] }
  ] }));
  assert.notEqual(third.status, 'completed');
  const finalEntries = await store.load();
  assert.equal(finalEntries.length, 1);
});
