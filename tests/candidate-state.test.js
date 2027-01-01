const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  captureCandidateState,
  restoreCandidateState,
  buildCandidateStateQuality,
  assessCandidateRegression
} = require('../src/agent/candidate-state');

test('candidate state captures and restores modified and newly created files', async t => {
  const root = fs.mkdtempSync(path.join(__dirname, '../.candidate-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'existing.js'), 'module.exports = 1;\n');
  const snapshot = await captureCandidateState(root, ['existing.js', 'created.test.js']);
  fs.writeFileSync(path.join(root, 'existing.js'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(root, 'created.test.js'), 'broken();\n');
  const result = await restoreCandidateState(root, snapshot, {
    expected: new Map([['existing.js', 'module.exports = 2;\n'], ['created.test.js', 'broken();\n']])
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.restored, ['existing.js']);
  assert.deepEqual(result.deleted, ['created.test.js']);
  assert.equal(fs.readFileSync(path.join(root, 'existing.js'), 'utf8'), 'module.exports = 1;\n');
  assert.equal(fs.existsSync(path.join(root, 'created.test.js')), false);
});

test('candidate state refuses to overwrite files changed after the repair', async t => {
  const root = fs.mkdtempSync(path.join(__dirname, '../.candidate-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'file.js'), 'before\n');
  const snapshot = await captureCandidateState(root, ['file.js']);
  fs.writeFileSync(path.join(root, 'file.js'), 'external edit\n');
  const result = await restoreCandidateState(root, snapshot, {
    expected: new Map([['file.js', 'repair content\n']])
  });
  assert.equal(result.ok, false);
  assert.equal(result.restored.length, 0);
  assert.match(result.failed[0].reason, /changed after the repair/i);
  assert.equal(fs.readFileSync(path.join(root, 'file.js'), 'utf8'), 'external edit\n');
});

test('candidate quality flags regressions and accepts genuine progress', () => {
  const passing = buildCandidateStateQuality({
    checks: [{ command: 'npm test', passed: true }],
    missingExports: [],
    unmetCriteria: [{ id: 'AC2' }],
    checksPassed: true
  });
  const broken = buildCandidateStateQuality({
    checks: [{ command: 'npm test', passed: false }],
    missingExports: [],
    unmetCriteria: [],
    checksPassed: false
  });
  assert.equal(assessCandidateRegression(passing, broken).regressed, true);
  assert.match(assessCandidateRegression(passing, broken).reasons.join(' '), /Previously passing check no longer passes/);

  const twoFailures = buildCandidateStateQuality({
    checks: [{ command: 'npm test', passed: false }],
    missingExports: [],
    unmetCriteria: [],
    checksPassed: false
  });
  const oneFailure = buildCandidateStateQuality({
    checks: [{ command: 'npm test', passed: false }],
    missingExports: [],
    unmetCriteria: [],
    checksPassed: false
  });
  assert.equal(assessCandidateRegression(twoFailures, oneFailure).regressed, false);

  const improved = buildCandidateStateQuality({
    checks: [{ command: 'npm test', passed: true }],
    missingExports: [],
    unmetCriteria: [],
    checksPassed: true
  });
  assert.equal(assessCandidateRegression(passing, improved).regressed, false);

  const missingExport = buildCandidateStateQuality({
    checks: [{ command: 'npm test', passed: true }],
    missingExports: [{ path: 'math.js', symbol: 'add' }],
    unmetCriteria: [],
    checksPassed: true
  });
  assert.equal(assessCandidateRegression(improved, missingExport).regressed, true);
  const extraUnmet = buildCandidateStateQuality({
    checks: [{ command: 'npm test', passed: true }],
    missingExports: [],
    unmetCriteria: [{ id: 'AC1' }, { id: 'AC2' }],
    checksPassed: true
  });
  assert.equal(assessCandidateRegression(passing, extraUnmet).regressed, true);
});
