const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loggingAnalysis } = require('../src/agent/repair-evidence');
const { AgentRuntime } = require('../src/agent/agent-runtime');
const { AgentEngine } = require('../src/agent/agent-engine');
const { createMockAdapter } = require('../scripts/benchmark-suite');

test('logging analysis allows ordinary computation without logging', () => {
  const source = [
    'function longestRun(input) {',
    '  if (!Array.isArray(input) || input.length === 0) return 0;',
    '  let best = 1;',
    '  let run = 1;',
    '  for (let i = 1; i < input.length; i += 1) {',
    '    if (Object.is(input[i], input[i - 1])) run += 1;',
    '    else run = 1;',
    '    best = Math.max(best, run);',
    '  }',
    '  return best;',
    '}',
    'module.exports = { longestRun };'
  ].join('\n');
  const result = loggingAnalysis(source);
  assert.equal(result.checked, true);
  assert.equal(result.clear, true);
  assert.deepEqual(result.findings, []);
});

test('logging analysis detects console, aliases, streams, modules, and logger methods', () => {
  const cases = [
    'function f(){ console.log(1); }',
    'function f(){ const c = console; c.warn(2); }',
    'function f(){ const { log } = console; log(3); }',
    'function f(){ const f = console.error; f("x"); }',
    'function f(){ process.stdout.write("x"); }',
    'function f(){ const out = process.stderr; out.write("x"); }',
    'function f(){ const { write } = process.stdout; write("x"); }',
    'function f(){ globalThis.console.log("x"); }',
    'const debug = require("debug")("app"); debug("x");',
    "const debug = require('debug')('app'); debug('x');",
    'function f(){ const logger = { info() {} }; logger.info("x"); }'
  ];
  for (const source of cases) {
    const result = loggingAnalysis(source);
    assert.equal(result.checked, true, source);
    assert.equal(result.clear, false, source);
    assert.ok(result.findings.length > 0, source);
  }
  assert.equal(loggingAnalysis('function f() { if (').checked, false);
  assert.equal(loggingAnalysis('function f(){ return Math.log(2); }').clear, true);
});

test('no-logging criterion accepts a real implementation using ordinary helpers', async t => {
  const marker = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (marker !== undefined) process.env.NODE_TEST_CONTEXT = marker; });
  const base = fs.mkdtempSync(path.join(__dirname, '../.nolog-check-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'workspace');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'no-log-fixture', private: true, scripts: { test: 'node --test' } }, null, 2));
  fs.writeFileSync(path.join(root, 'solution.test.js'), [
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const { longestRun } = require('./solution.js');",
    "test('runs', () => { assert.equal(longestRun([1, 1, 2, 2, 2, 1]), 3); assert.equal(longestRun([]), 0); });",
    ''
  ].join('\n'));
  const solution = [
    'function longestRun(input) {',
    '  if (!Array.isArray(input) || input.length === 0) return 0;',
    '  let best = 1;',
    '  let run = 1;',
    '  for (let i = 1; i < input.length; i += 1) {',
    '    if (Object.is(input[i], input[i - 1])) run += 1;',
    '    else run = 1;',
    '    best = Math.max(best, run);',
    '  }',
    '  return best;',
    '}',
    'module.exports = { longestRun };',
    ''
  ].join('\n');
  const adapter = createMockAdapter([{ path: 'solution.js', content: solution }]);
  adapter.analyzeObjective = async draft => {
    const baseObjective = await createMockAdapter([{ path: 'solution.js', content: solution }]).analyzeObjective(draft);
    return {
      ...baseObjective,
      acceptanceCriteria: [
        ...(baseObjective.acceptanceCriteria || []),
        {
          id: 'CA-NO-LOGGING',
          description: 'No console.log or other logging statements are present in the implementation.',
          verification: 'Inspect solution.js for console or logging calls.'
        }
      ]
    };
  };
  const runtime = new AgentRuntime({
    root,
    modelAdapter: adapter,
    autonomous: true,
    taskDirectory: path.join(base, 'tasks'),
    memoryDirectory: path.join(base, 'memory'),
    proposalEngine: new AgentEngine({ recoveryDirectory: path.join(base, 'recovery') })
  });
  const result = await runtime.run('Implement longestRun(input) in solution.js and run the tests without editing them. Do not log output.');
  assert.equal(result.status, 'completed', result.error || result.summary);
  assert.equal(result.verification.criteria.find(item => item.id === 'CA-NO-LOGGING').status, 'passed');
});
