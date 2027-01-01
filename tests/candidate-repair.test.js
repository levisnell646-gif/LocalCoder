'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  distinctCandidates,
  evaluateCandidate,
  generateAndEvaluateRepairs,
  candidateFingerprint
} = require('../src/agent/candidate-repair');
const { AgentRuntime } = require('../src/agent/agent-runtime');
const { AgentEngine } = require('../src/agent/agent-engine');
const { TASKS, createMockAdapter } = require('../scripts/benchmark-suite');

async function createFixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-cand-test-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'workspace');
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: 'candidate-fixture',
    scripts: { test: 'node --test', check: 'node check.js' }
  }, null, 2));
  await fs.writeFile(path.join(root, 'range.js'), 'function clamp(value, min, max) {\n  return Math.max(value, value);\n}\nmodule.exports = { clamp };\n');
  await fs.writeFile(path.join(root, 'range.test.js'), [
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const { clamp } = require('./range');",
    "test('clamp bounds', () => {",
    "  assert.equal(clamp(-2, 0, 5), 0);",
    "  assert.equal(clamp(9, 0, 5), 5);",
    "  assert.equal(clamp(3, 0, 5), 3);",
    "});",
    ''
  ].join('\n'));
  await fs.writeFile(path.join(root, 'other.js'), 'module.exports = { ok: true };\n');
  await fs.writeFile(path.join(root, 'check.js'), "const { ok } = require('./other');\nif (ok !== true) { console.error('other.ok failed'); process.exit(1); }\n");
  return { base, root };
}

const GOOD_RANGE = 'function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\nmodule.exports = { clamp };\n';

function withoutNodeTestContext(t) {
  const marker = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (marker !== undefined) process.env.NODE_TEST_CONTEXT = marker; });
}

test('candidate repair generation keeps at most three distinct validated candidates', () => {
  const good = { summary: 'good', changes: [{ path: 'range.js', content: GOOD_RANGE }] };
  const duplicate = { summary: 'duplicate wording', changes: [{ path: 'range.js', content: GOOD_RANGE }] };
  const result = distinctCandidates([
    good,
    duplicate,
    { summary: 'bad path', changes: [{ path: '../escape.js', content: 'x' }] },
    { summary: 'second', changes: [{ path: 'range.js', content: GOOD_RANGE + '// two\n' }] },
    { summary: 'third', changes: [{ path: 'range.js', content: GOOD_RANGE + '// three\n' }] },
    { summary: 'fourth', changes: [{ path: 'range.js', content: GOOD_RANGE + '// four\n' }] }
  ]);
  assert.equal(result.candidates.length, 3);
  assert.equal(result.candidates[0].summary, 'good');
  assert.equal(result.errors.length, 1);
  assert.equal(candidateFingerprint(result.candidates[0]), candidateFingerprint({ changes: [good.changes[0]] }));
});

test('candidate repairs are evaluated sequentially in isolated copies and the strongest verified repair is selected', async t => {
  withoutNodeTestContext(t);
  const { root } = await createFixture(t);
  const before = await fs.readFile(path.join(root, 'range.js'), 'utf8');
  const calls = [];
  const result = await generateAndEvaluateRepairs({
    root,
    rawCandidates: [
      { summary: 'still broken', changes: [{ path: 'range.js', content: 'function clamp(value, min, max) { return value; }\nmodule.exports = { clamp };\n' }] },
      { summary: 'breaks check', changes: [
        { path: 'range.js', content: GOOD_RANGE },
        { path: 'other.js', content: 'module.exports = { ok: false };\n' }
      ] },
      { summary: 'minimal verified fix', changes: [{ path: 'range.js', content: GOOD_RANGE }] }
    ],
    commands: ['npm test', 'npm run check'],
    baselineChecks: [
      { command: 'npm test', passed: false },
      { command: 'npm run check', passed: true }
    ],
    maxCandidates: 3,
    commandApproval: true
  });
  assert.equal(result.candidates.length, 3);
  assert.equal(result.evaluations.length, 3);
  assert.equal(result.evaluations[0].verified, false);
  assert.equal(result.evaluations[1].verified, false);
  assert.ok(result.evaluations[1].regressions.some(item => item.includes('npm run check')));
  assert.equal(result.evaluations[2].verified, true);
  assert.equal(result.selected.summary, 'minimal verified fix');
  assert.deepEqual(result.selected.changes, [{ path: 'range.js', content: GOOD_RANGE }]);
  assert.match(result.selectionBasis, /Verified isolated checks/);
  // Active workspace was never modified by candidate evaluation.
  assert.equal(await fs.readFile(path.join(root, 'range.js'), 'utf8'), before);
  assert.equal(await fs.readFile(path.join(root, 'other.js'), 'utf8'), 'module.exports = { ok: true };\n');
  calls.length = 0;
  assert.equal(calls.length, 0);
});

test('candidate evaluation rejects unauthorized test edits and preserves original when no candidate passes', async t => {
  withoutNodeTestContext(t);
  const { root } = await createFixture(t);
  const original = await fs.readFile(path.join(root, 'range.js'), 'utf8');
  const testEdit = await evaluateCandidate({
    root,
    candidate: {
      summary: 'edit the test instead',
      changes: [{ path: 'range.test.js', content: "const test = require('node:test'); test('ok', () => {});\n" }]
    },
    commands: ['npm test'],
    baselineChecks: { 'npm test': false },
    rejectTestEdits: true,
    commandApproval: true
  });
  assert.equal(testEdit.verified, false);
  assert.match(testEdit.rejectionReasons.join(' '), /test files without authorization/);
  const outcome = await generateAndEvaluateRepairs({
    root,
    rawCandidates: [
      { summary: 'wrong', changes: [{ path: 'range.js', content: 'function clamp(value, min, max) { return min; }\nmodule.exports = { clamp };\n' }] }
    ],
    commands: ['npm test'],
    baselineChecks: { 'npm test': false },
    rejectTestEdits: true,
    commandApproval: true
  });
  assert.equal(outcome.selected, null);
  assert.match(outcome.selectionBasis, /original workspace preserved/);
  assert.equal(await fs.readFile(path.join(root, 'range.js'), 'utf8'), original);
});

test('deterministic selection prefers the minimal verified candidate over model-provided order', async t => {
  withoutNodeTestContext(t);
  const { root } = await createFixture(t);
  const larger = GOOD_RANGE + '\n// extra explanation that is not needed\n';
  const outcome = await generateAndEvaluateRepairs({
    root,
    rawCandidates: [
      { summary: 'model preferred larger', changes: [{ path: 'range.js', content: larger }] },
      { summary: 'minimal verified', changes: [{ path: 'range.js', content: GOOD_RANGE }] }
    ],
    commands: ['npm test', 'npm run check'],
    baselineChecks: { 'npm test': false, 'npm run check': true },
    commandApproval: true
  });
  assert.equal(outcome.evaluations.length, 2);
  assert.equal(outcome.selected.summary, 'minimal verified');
});

test('failed candidate recovery: an unverified first batch preserves the workspace, then a subsequent verified candidate is selected within budget', async t => {
  withoutNodeTestContext(t);
  const { root } = await createFixture(t);

  // First batch: every candidate fails verification. No candidate is selected and
  // the active workspace is left unchanged (retained diagnostic evidence).
  const first = await generateAndEvaluateRepairs({
    root,
    rawCandidates: [
      { summary: 'always returns min', changes: [{ path: 'range.js', content: 'function clamp(value, min, max) { return min; }\nmodule.exports = { clamp };\n' }] },
      { summary: 'always returns max', changes: [{ path: 'range.js', content: 'function clamp(value, min, max) { return max; }\nmodule.exports = { clamp };\n' }] },
      { summary: 'ignores min', changes: [{ path: 'range.js', content: 'function clamp(value, min, max) { return value; }\nmodule.exports = { clamp };\n' }] }
    ],
    commands: ['npm test'],
    baselineChecks: { 'npm test': false },
    rejectTestEdits: true,
    commandApproval: true
  });
  assert.equal(first.selected, null);
  assert.match(first.selectionBasis, /original workspace preserved/);
  assert.equal(await fs.readFile(path.join(root, 'range.js'), 'utf8'), 'function clamp(value, min, max) {\n  return Math.max(value, value);\n}\nmodule.exports = { clamp };\n');

  // Second batch: a genuinely different, minimal verified repair succeeds.
  const second = await generateAndEvaluateRepairs({
    root,
    rawCandidates: [
      { summary: 'minimal verified fix', changes: [{ path: 'range.js', content: GOOD_RANGE }] }
    ],
    commands: ['npm test'],
    baselineChecks: { 'npm test': false },
    rejectTestEdits: true,
    commandApproval: true
  });
  assert.equal(second.selected.summary, 'minimal verified fix');
  assert.ok(second.evaluations[0].verified);
  // Active workspace still never modified by candidate evaluation itself.
  assert.equal(await fs.readFile(path.join(root, 'range.js'), 'utf8'), 'function clamp(value, min, max) {\n  return Math.max(value, value);\n}\nmodule.exports = { clamp };\n');
});

test('autonomous runtime uses isolated verified candidate repair after a failed applied patch', async t => {
  const marker = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (marker !== undefined) process.env.NODE_TEST_CONTEXT = marker; });
  const base = fsSync.mkdtempSync(path.join(__dirname, '../.candidate-runtime-'));
  t.after(() => fsSync.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'workspace');
  fsSync.mkdirSync(root, { recursive: true });
  const task = TASKS.find(item => item.id === 'bugfix-clamp-range');
  for (const [name, data] of Object.entries(task.fixture)) fsSync.writeFileSync(path.join(root, name), data);
  const broken = [{ path: 'range.js', content: task.fixture['range.js'].replace('Math.max(value, min)', 'Math.max(value, value)') }];
  const adapter = createMockAdapter(broken);
  adapter.analyzeObjective = createMockAdapter(task.mock.changes).analyzeObjective;
  const events = [];
  const runtime = new AgentRuntime({
    root,
    modelAdapter: adapter,
    autonomous: true,
    taskDirectory: path.join(base, 'tasks'),
    memoryDirectory: path.join(base, 'memory'),
    proposalEngine: new AgentEngine({ recoveryDirectory: path.join(base, 'recovery') }),
    repairCandidateGenerator: () => ({ candidates: [
      { summary: 'broken candidate', changes: [{ path: 'range.js', content: 'function clamp(value, min, max) { return min; }\nmodule.exports = { clamp };\n' }] },
      { summary: 'verified fix', changes: task.mock.changes }
    ] })
  });
  const result = await runtime.run(task.request, { onEvent: event => { if (event.type === 'candidate_repair_evaluation') events.push(event); } });
  assert.equal(result.status, 'completed', result.error || result.summary);
  assert.equal(result.autonomous.repairAttempts, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].candidateCount, 2);
  assert.ok(events[0].selectedCandidateId);
  assert.equal(events[0].activeWorkspacePreservedOnReject, true);
  assert.match(fsSync.readFileSync(path.join(root, 'range.js'), 'utf8'), /Math\.min\(Math\.max\(value, min\), max\)/);
  assert.ok(task.verify(root).passed);
});
