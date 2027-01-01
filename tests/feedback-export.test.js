'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  exportFeedbackDatasets,
  assignSplit,
  loadDefaultHeldOutTasks
} = require('../src/agent/feedback-export');
const { TASKS } = require('../scripts/benchmark-suite');

function lesson(overrides = {}) {
  return {
    category: 'debugging',
    failureSignature: 'assertion-mismatch range.test.js expected max',
    rootCause: 'clamp used Math.max(value, value) and never applied the upper bound.',
    correction: { summary: 'Return Math.min(Math.max(value, min), max).', method: 'contract', paths: ['range.js'] },
    failedApproaches: [{ approach: 'Only apply the lower bound.', evidence: 'Upper-bound test still failed.' }],
    verification: { passed: true, checks: [{ command: 'npm test', passed: true, exitCode: 0 }], verifiedAt: '2026-12-29T00:00:00.000Z' },
    source: 'unit-test',
    confidence: 0.8,
    ...overrides
  };
}

async function readJsonl(filePath) {
  const text = await fs.readFile(filePath, 'utf8');
  return text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}

async function tempDir(t, name) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-feedback-' + name + '-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  return base;
}

test('feedback export writes verified, credential-screened GEPA/Unsloth JSONL records and rejects unverified entries', async t => {
  const outDir = path.join(await tempDir(t, 'verified'), 'dataset');
  const report = await exportFeedbackDatasets({
    experiences: [
      lesson({ request: 'Fix the clamp bounds in range.js.', taskId: 'task-a' }),
      lesson({ verification: { passed: false, checks: [] } }),
      lesson({ rootCause: 'Leaked api_key=supersecretvalue123 in the fix.' }),
      lesson({ rootCause: '' }),
      lesson({ request: 'Fix the clamp bounds in range.js.', taskId: 'task-a' })
    ],
    outDir,
    heldOutTasks: [],
    validationRatio: 0.2
  });
  assert.equal(report.counts.inputEntries, 5);
  assert.equal(report.counts.verifiedAccepted, 1);
  assert.equal(report.counts.rejectedUnverified, 1);
  assert.equal(report.counts.rejectedSensitive, 1);
  assert.equal(report.counts.rejectedInvalid, 1);
  assert.equal(report.counts.duplicatesSkipped, 1);
  assert.equal(report.counts.train + report.counts.validation, 1);
  const train = await readJsonl(report.files.train);
  const validation = await readJsonl(report.files.validation);
  assert.equal(train.length + validation.length, 1);
  const record = [...train, ...validation][0];
  assert.equal(record.schema_version, 1);
  assert.equal(record.format, 'localcoder-feedback-v1');
  assert.ok(['train', 'validation'].includes(record.split));
  assert.equal(record.category, 'debugging');
  assert.equal(record.task_id, 'task-a');
  assert.equal(record.input.task_category, 'debugging');
  assert.match(record.input.failure_signature, /assertion-mismatch/);
  assert.equal(record.input.failed_approaches[0].approach, 'Only apply the lower bound.');
  assert.equal(record.expected_output.correction_summary, 'Return Math.min(Math.max(value, min), max).');
  assert.deepEqual(record.messages.map(message => message.role), ['system', 'user', 'assistant']);
  assert.match(record.messages[1].content, /Verified root-cause evidence/);
  assert.match(record.messages[2].content, /Correction: Return Math\.min/);
  assert.equal(record.gepa.feedback.verified, true);
  assert.equal(record.gepa.feedback.checks[0].command, 'npm test');
  assert.match(record.gepa.task, /Failure signature/);
  assert.match(record.gepa.reference_output, /Correction:/);
  const manifest = JSON.parse(await fs.readFile(report.files.manifest, 'utf8'));
  assert.equal(manifest.safeguards.verifiedOnly, true);
  assert.equal(manifest.safeguards.credentialScreened, true);
  assert.equal(manifest.safeguards.trainValidationDisjoint, true);
  for (const file of [report.files.train, report.files.validation, report.files.heldout, report.files.manifest]) {
    const content = await fs.readFile(file, 'utf8');
    assert.doesNotMatch(content, /supersecretvalue123/);
  }
});

test('feedback export permanently excludes held-out tasks by task ID and request without writing their answers', async t => {
  const heldOutTask = {
    id: 'bugfix-clamp-range',
    category: 'bug-fixing',
    request: TASKS.find(task => task.id === 'bugfix-clamp-range').request,
    routine: true
  };
  const outDir = path.join(await tempDir(t, 'heldout'), 'dataset');
  const report = await exportFeedbackDatasets({
    experiences: [
      lesson({
        taskId: 'bugfix-clamp-range',
        failureSignature: 'held-out by id',
        rootCause: 'SECRET_HELDOUT_ROOT_CAUSE_ID',
        correction: { summary: 'SECRET_HELDOUT_ANSWER_ID', paths: ['range.js'] }
      }),
      lesson({
        request: heldOutTask.request,
        failureSignature: 'held-out by request',
        rootCause: 'SECRET_HELDOUT_ROOT_CAUSE_REQUEST',
        correction: { summary: 'SECRET_HELDOUT_ANSWER_REQUEST', paths: ['range.js'] }
      }),
      lesson({
        request: 'Fix the sum function in totals.js to ignore empty strings.',
        taskId: 'trainable-task-1',
        failureSignature: 'sum ignores empty strings',
        rootCause: 'Number("") was appended as 0 instead of being skipped.',
        correction: { summary: 'Skip empty strings before converting to Number.', paths: ['totals.js'] }
      })
    ],
    heldOutTasks: [heldOutTask],
    outDir
  });
  assert.equal(report.counts.excludedHeldOut, 2);
  assert.equal(report.counts.train + report.counts.validation, 1);
  assert.deepEqual(report.manifest.heldOutTaskIds, ['bugfix-clamp-range']);
  assert.equal(report.manifest.splits.heldout.answersIncluded, false);
  assert.equal(report.manifest.safeguards.heldOutAnswersIncludedInDatasets, false);
  assert.equal(report.manifest.safeguards.heldOutExcludedFromTraining, 2);
  const heldout = await readJsonl(report.files.heldout);
  assert.equal(heldout.length, 1);
  assert.equal(heldout[0].id, 'bugfix-clamp-range');
  assert.equal(heldout[0].excluded_from_training, true);
  assert.equal(heldout[0].answer_included, false);
  assert.equal(heldout[0].evaluation_only, true);
  assert.equal(heldout[0].expected_output, undefined);
  assert.equal(heldout[0].messages, undefined);
  const allHeldoutText = await fs.readFile(report.files.heldout, 'utf8');
  assert.doesNotMatch(allHeldoutText, /SECRET_HELDOUT/);
  assert.doesNotMatch(allHeldoutText, /Math\.min\(Math\.max/);
  for (const file of [report.files.train, report.files.validation]) {
    const content = await fs.readFile(file, 'utf8');
    assert.doesNotMatch(content, /SECRET_HELDOUT/);
    assert.doesNotMatch(content, /bugfix-clamp-range/);
  }
});

test('training and validation splits are deterministic and disjoint by task/request group', async t => {
  const experiences = [];
  for (let index = 0; index < 20; index += 1) {
    const request = 'Fix deterministic behavior for independent task ' + index + '.';
    // Two verified records for the same request group must stay in one split.
    for (let variant = 0; variant < 2; variant += 1) {
      experiences.push(lesson({
        request,
        failureSignature: 'failure group ' + index + ' variant ' + variant,
        rootCause: 'root cause ' + index + ' variant ' + variant,
        correction: { summary: 'correction ' + index + ' variant ' + variant, method: 'contract', paths: ['file' + index + '.js'] }
      }));
    }
  }
  const outDir = path.join(await tempDir(t, 'split'), 'dataset');
  const report = await exportFeedbackDatasets({
    experiences,
    outDir,
    heldOutTasks: [],
    validationRatio: 0.5
  });
  assert.equal(report.counts.train + report.counts.validation, 40);
  assert.ok(report.counts.train > 0);
  assert.ok(report.counts.validation > 0);
  const train = await readJsonl(report.files.train);
  const validation = await readJsonl(report.files.validation);
  assert.equal(train.length, report.counts.train);
  assert.equal(validation.length, report.counts.validation);
  assert.ok(train.every(record => record.split === 'train'));
  assert.ok(validation.every(record => record.split === 'validation'));
  const trainGroups = new Set(train.map(record => record.metadata.group_hash));
  const validationGroups = new Set(validation.map(record => record.metadata.group_hash));
  assert.equal([...trainGroups].some(group => validationGroups.has(group)), false);
  assert.equal(trainGroups.size + validationGroups.size, 20);
  // Each request group has both variant records in the same split.
  const recordsByGroup = new Map();
  for (const record of [...train, ...validation]) {
    const group = record.metadata.group_hash;
    if (!recordsByGroup.has(group)) recordsByGroup.set(group, []);
    recordsByGroup.get(group).push(record);
  }
  assert.ok([...recordsByGroup.values()].every(groupRecords => groupRecords.length === 2 &&
    groupRecords.every(item => item.split === groupRecords[0].split)));
  const manifest = JSON.parse(await fs.readFile(report.files.manifest, 'utf8'));
  assert.equal(manifest.safeguards.trainValidationIntersectionGroups, 0);
  assert.equal(manifest.safeguards.trainValidationIntersectionFingerprints, 0);
  // Deterministic split assignment for a fixed group.
  assert.equal(assignSplit('request:stable group', 0.2), assignSplit('request:stable group', 0.2));
});

test('default held-out manifest includes every benchmark task and contains no fixture, verifier, or answer fields', async t => {
  const defaultHeldOut = loadDefaultHeldOutTasks();
  assert.equal(defaultHeldOut.length, TASKS.length);
  const outDir = path.join(await tempDir(t, 'default-heldout'), 'dataset');
  const heldOutTask = TASKS.find(task => task.id === 'bugfix-clamp-range');
  const report = await exportFeedbackDatasets({
    experiences: [
      lesson({ request: heldOutTask.request, failureSignature: 'heldout default', correction: { summary: 'HELD_OUT_ANSWER_SHOULD_NOT_APPEAR', paths: ['range.js'] } }),
      lesson({ request: 'Create a small greeting helper for a non-benchmark project.' })
    ],
    outDir
  });
  assert.equal(report.counts.excludedHeldOut, 1);
  assert.equal(report.manifest.heldOutTaskIds.length, TASKS.length);
  assert.ok(report.manifest.heldOutTaskIds.includes('bugfix-clamp-range'));
  const heldout = await readJsonl(report.files.heldout);
  assert.equal(heldout.length, TASKS.length);
  const allowedKeys = new Set(['schema_version', 'format', 'split', 'id', 'category', 'request', 'routine', 'excluded_from_training', 'answer_included', 'evaluation_only']);
  assert.ok(heldout.every(line => typeof line.request === 'string' && line.request.length > 0));
  for (const line of heldout) {
    assert.deepEqual([...Object.keys(line)].filter(key => !allowedKeys.has(key)), []);
    assert.equal(line.answer_included, false);
    assert.equal(line.evaluation_only, true);
    assert.equal(line.excluded_from_training, true);
  }
  const heldoutText = await fs.readFile(report.files.heldout, 'utf8');
  assert.doesNotMatch(heldoutText, /HELD_OUT_ANSWER_SHOULD_NOT_APPEAR/);
  assert.doesNotMatch(heldoutText, /Math\.min\(Math\.max/);
  // Held-out prompt requests may legitimately mention words like "fixture" or
  // "verify"; ensure no solution/fixture payload keys or reference code leak.
  assert.doesNotMatch(heldoutText, /"mock"\s*:|"changes"\s*:|module\.exports\s*=/);
  for (const file of [report.files.train, report.files.validation]) {
    const content = await fs.readFile(file, 'utf8');
    assert.doesNotMatch(content, /HELD_OUT_ANSWER_SHOULD_NOT_APPEAR/);
  }
});

test('feedback export CLI writes the dataset directory from an experience store file', async t => {
  const base = await tempDir(t, 'cli');
  const input = path.join(base, 'experiences.json');
  const outDir = path.join(base, 'dataset');
  await fs.writeFile(input, JSON.stringify({
    version: 1,
    entries: [{
      id: 'exp-1',
      ...lesson({ request: 'Fix the clamp bounds in range.js.', taskId: 'cli-task' }),
      fingerprint: 'f'.repeat(64),
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      confidence: 0.8,
      verificationCount: 1,
      reuseCount: 0,
      successCount: 1,
      failureCount: 0,
      reuseHistory: []
    }]
  }), 'utf8');
  const result = spawnSync(process.execPath, [
    path.join(__dirname, '..', 'scripts', 'export-feedback.js'),
    '--input', input,
    '--out', outDir,
    '--held-out-ids', 'some-other-heldout'
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Feedback export complete/);
  assert.match(result.stdout, /heldOutAnswersIncluded=false/);
  assert.ok(fsSync.existsSync(path.join(outDir, 'train.jsonl')));
  assert.ok(fsSync.existsSync(path.join(outDir, 'validation.jsonl')));
  assert.ok(fsSync.existsSync(path.join(outDir, 'heldout.jsonl')));
  const manifest = JSON.parse(await fs.readFile(path.join(outDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.counts.train + manifest.counts.validation, 1);
  assert.ok(manifest.heldOutTaskIds.includes('some-other-heldout'));
  assert.equal(manifest.safeguards.heldOutAnswersIncludedInDatasets, false);
});
