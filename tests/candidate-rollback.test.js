const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { AgentRuntime } = require('../src/agent/agent-runtime');
const { AgentEngine } = require('../src/agent/agent-engine');
const { createMockAdapter } = require('../scripts/benchmark-suite');

test('runtime rolls back a repair that regresses previously passing checks', async t => {
  const marker = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (marker !== undefined) process.env.NODE_TEST_CONTEXT = marker; });
  const base = fs.mkdtempSync(path.join(__dirname, '../.rollback-check-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'workspace');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'rollback-fixture', private: true, scripts: { test: 'node --test' } }, null, 2));
  fs.writeFileSync(path.join(root, 'math.js'), 'module.exports = { add: () => 0, mul: () => 0, sub: () => 0 };\n');
  fs.writeFileSync(path.join(root, 'math.test.js'), [
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const { add, mul, sub } = require('./math.js');",
    "test('add', () => assert.equal(add(2, 3), 5));",
    "test('mul', () => assert.equal(mul(2, 3), 6));",
    "test('sub', () => assert.equal(sub(5, 3), 2));",
    ''
  ].join('\n'));
  const source = (add, mul, sub) => 'module.exports = { add: ' + add + ', mul: ' + mul + ', sub: ' + sub + ' };\n';
  const initial = source('(a, b) => a - b', '(a, b) => a + b', '(a, b) => a - b');
  const partial = source('(a, b) => a + b', '(a, b) => a + b', '(a, b) => a - b');
  const worse = source('(a, b) => a - b', '(a, b) => a + b', '(a, b) => a + b');
  const attempts = [
    [{ path: 'math.js', content: initial }],
    [{ path: 'math.js', content: partial }],
    [{ path: 'math.js', content: worse }]
  ];
  const adapter = createMockAdapter(attempts);
  adapter.analyzeObjective = createMockAdapter(attempts[0]).analyzeObjective;
  const runtime = new AgentRuntime({
    root,
    modelAdapter: adapter,
    autonomous: true,
    taskDirectory: path.join(base, 'tasks'),
    memoryDirectory: path.join(base, 'memory'),
    proposalEngine: new AgentEngine({ recoveryDirectory: path.join(base, 'recovery') })
  });
  const result = await runtime.run('Fix math.js so the test suite passes.');
  assert.equal(result.status, 'partially_completed', result.error || result.summary);
  assert.match(result.summary, /regressing repair\(s\) rolled back/);
  assert.equal(fs.readFileSync(path.join(root, 'math.js'), 'utf8'), partial);
  assert.equal(result.autonomous.rolledBackRepairs.length, 1);
  assert.deepEqual(result.autonomous.rolledBackRepairs[0].restoredPaths, ['math.js']);
  assert.match(result.autonomous.rolledBackRepairs[0].reasons.join(' '), /New failing test appeared|Failing test count increased/);
  const lastCheck = result.autonomous.checks.at(-1);
  assert.equal(lastCheck.passed, false);
  assert.doesNotMatch(String(lastCheck.output), /\u2716 add\b/);
  assert.match(String(lastCheck.output), /\u2716 mul\b/);
});
