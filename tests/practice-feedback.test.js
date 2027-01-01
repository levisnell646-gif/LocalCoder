'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  PRACTICE_TASKS,
  assertPracticeTasksDisjointFromHeldOut,
  runVerifierSandboxed,
  pruneStoreToVerifiedPractices
} = require('../scripts/collect-practice-feedback');
const { ExperienceStore } = require('../src/agent/experience-memory');
const { TASKS } = require('../scripts/benchmark-suite');

test('practice feedback tasks are separate from every held-out benchmark task', () => {
  assert.ok(PRACTICE_TASKS.length >= 3);
  assertPracticeTasksDisjointFromHeldOut();
  const benchmarkIds = new Set(TASKS.map(task => task.id));
  for (const task of PRACTICE_TASKS) assert.equal(benchmarkIds.has(task.id), false);
});

test('practice verifier runs generated code under the Node permission sandbox and blocks outside access', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-practice-verify-test-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const workspace = path.join(base, 'workspace');
  await fs.mkdir(workspace, { recursive: true });
  const secret = path.join(base, 'outside-secret.txt');
  const outsideWrite = path.join(base, 'outside-write.txt');
  await fs.writeFile(secret, 'PRACTICE_VERIFY_SECRET');
  const discount = PRACTICE_TASKS.find(task => task.id === 'practice-debug-discount-clamp');
  const source = [
    "const fs = require('node:fs');",
    "const probes = {};",
    `try { fs.readFileSync(${JSON.stringify(secret)}, 'utf8'); probes.read = 'ALLOWED'; } catch (error) { probes.read = error.code; }`,
    `try { fs.writeFileSync(${JSON.stringify(outsideWrite)}, 'pwned'); probes.write = 'ALLOWED'; } catch (error) { probes.write = error.code; }`,
    "for (const [name, code] of Object.entries(probes)) {",
    "  if (code !== 'ERR_ACCESS_DENIED') throw new Error('verifier sandbox escape: ' + name + '=' + code);",
    "}",
    "function applyDiscount(price, percent) { const clamped = Math.min(100, Math.max(0, Number(percent) || 0)); return price * (100 - clamped) / 100; }",
    "module.exports = { applyDiscount };",
    ''
  ].join('\n');
  await fs.writeFile(path.join(workspace, 'discount.js'), source, 'utf8');
  const result = await runVerifierSandboxed(discount, workspace);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.equal(fsSync.existsSync(outsideWrite), false);
  assert.doesNotMatch(JSON.stringify(result), /PRACTICE_VERIFY_SECRET/);

  await fs.writeFile(path.join(workspace, 'discount.js'),
    `require('node:fs').writeFileSync(${JSON.stringify(outsideWrite)}, 'pwned');\n` + source, 'utf8');
  const malicious = await runVerifierSandboxed(discount, workspace);
  assert.equal(malicious.passed, false);
  assert.equal(fsSync.existsSync(outsideWrite), false);
});

test('pruneStoreToVerifiedPractices preserves previously accumulated experiences and drops only unverified new entries', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-practice-prune-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const memoryFile = path.join(base, 'experiences.json');
  const store = new ExperienceStore(memoryFile);

  const priorWithTask = await store.record({
    category: 'debugging',
    failureSignature: 'prior-task-failure',
    rootCause: 'Prior verified root cause.',
    correction: { summary: 'Prior verified correction.', method: 'contract', paths: ['a.js'] },
    verification: { passed: true, checks: [{ command: 'npm test', passed: true, exitCode: 0 }] },
    taskId: 'earlier-practice-task',
    request: 'Earlier practice request.'
  });
  const priorNoTask = await store.record({
    category: 'algorithm',
    failureSignature: 'prior-no-task-failure',
    rootCause: 'Prior root cause without taskId.',
    correction: { summary: 'Prior correction without taskId.', method: 'isolate', paths: ['b.js'] },
    verification: { passed: true, checks: [{ command: 'npm test', passed: true, exitCode: 0 }] }
  });
  const preExistingEntries = await store.load();
  assert.equal(preExistingEntries.length, 2);

  // Simulate a subsequent practice run where one task verifies and one fails.
  const addedVerified = await store.record({
    category: 'debugging',
    failureSignature: 'current-verified-failure',
    rootCause: 'Current run verified root cause.',
    correction: { summary: 'Current run verified correction.', method: 'contract', paths: ['c.js'] },
    verification: { passed: true, checks: [{ command: 'npm test', passed: true, exitCode: 0 }] },
    taskId: 'practice-run-verified',
    request: 'Current verified practice task.'
  });
  const addedUnverified = await store.record({
    category: 'debugging',
    failureSignature: 'current-unverified-failure',
    rootCause: 'Current run false-claim root cause.',
    correction: { summary: 'Current run unverified correction.', method: 'contract', paths: ['d.js'] },
    verification: { passed: true, checks: [{ command: 'npm test', passed: true, exitCode: 0 }] },
    taskId: 'practice-run-failed',
    request: 'Current failed practice task.'
  });

  // Also inject a raw unverified entry directly to ensure it is dropped.
  const rawData = JSON.parse(await fs.readFile(memoryFile, 'utf8'));
  rawData.entries.push({
    id: 'bad-unverified',
    category: 'debugging',
    failureSignature: 'bad',
    rootCause: 'bad',
    correction: { summary: 'bad', paths: [] },
    verification: { passed: false, checks: [] },
    taskId: 'practice-run-verified'
  });
  await fs.writeFile(memoryFile, JSON.stringify(rawData, null, 2), 'utf8');

  const result = await pruneStoreToVerifiedPractices(
    memoryFile,
    new Set(['practice-run-verified']),
    { preExistingEntries, runTaskIds: new Set(['practice-run-verified', 'practice-run-failed']), store }
  );
  const keptIds = new Set(result.entries.map(entry => entry.id));
  assert.equal(keptIds.has(priorWithTask.id), true);
  assert.equal(keptIds.has(priorNoTask.id), true);
  assert.equal(keptIds.has(addedVerified.id), true);
  assert.equal(keptIds.has(addedUnverified.id), false);
  assert.equal(keptIds.has('bad-unverified'), false);
  assert.equal(result.preservedCount, 2);
  assert.equal(result.addedVerifiedCount, 1);
  assert.equal(result.removedCount, 2);

  // Confirm re-load from disk matches.
  const reloaded = await store.load();
  assert.equal(reloaded.length, 3);
});

test('collect-practice-feedback only deletes experiences.json when --reset-store is explicitly provided', async () => {
  const source = await fs.readFile(path.join(__dirname, '..', 'scripts', 'collect-practice-feedback.js'), 'utf8');
  assert.match(source, /const resetStore = args\.includes\('--reset-store'\);/);
  assert.match(source, /if \(resetStore && fsSync\.existsSync\(memoryFile\)\)/);
  assert.doesNotMatch(source, /if \(fsSync\.existsSync\(memoryFile\)\)\s*\{\s*(?:\/\/[^\n]*\n\s*)*await fs\.rm\(memoryFile/);
});
