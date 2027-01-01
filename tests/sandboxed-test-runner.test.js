'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseNodeScript, buildNodeSandboxExecution } = require('../src/agent/sandboxed-test-runner');
const { ToolExecutor } = require('../src/agent/tool-executor');
const { evaluateCandidate } = require('../src/agent/candidate-repair');

async function makeTemp(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('sandbox command parser accepts only direct local Node scripts and fails closed for shell syntax', () => {
  assert.deepEqual(parseNodeScript('node --test'), { kind: 'node-test', args: ['--test', '--test-isolation=none'] });
  assert.deepEqual(parseNodeScript('node check.js'), { kind: 'node-script', scriptPath: 'check.js', args: [] });
  assert.deepEqual(parseNodeScript('node "scripts/check.js" one two'), { kind: 'node-script', scriptPath: 'scripts/check.js', args: ['one', 'two'] });
  assert.equal(parseNodeScript('node --test tests/a.test.js'), null);
  assert.equal(parseNodeScript('node --test && echo hi'), null);
  assert.equal(parseNodeScript('python -m pytest'), null);
  assert.equal(parseNodeScript('node ../escape.js'), null);
  assert.equal(parseNodeScript('node -e "process.exit(0)"'), null);
});

test('sandboxed test execution denies filesystem, network, and child-process escape attempts', async t => {
  const base = await makeTemp(t, 'localcoder-sandbox-test-');
  const root = path.join(base, 'workspace');
  const secretPath = path.join(base, 'outside-secret.txt');
  const outsideWrite = path.join(base, 'outside-write.txt');
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(secretPath, 'OUTSIDE_SECRET_DO_NOT_LEAK');
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: 'sandbox-fixture',
    scripts: { test: 'node --test' }
  }, null, 2));
  await fs.writeFile(path.join(root, 'app.js'), 'module.exports = { ok: true };\n');
  await fs.writeFile(path.join(root, 'app.test.js'), [
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const fs = require('node:fs');",
    "const net = require('node:net');",
    "const os = require('node:os');",
    "const path = require('node:path');",
    "const cp = require('node:child_process');",
    "const { ok } = require('./app');",
    `const secretPath = ${JSON.stringify(secretPath)};`,
    `const outsideWrite = ${JSON.stringify(outsideWrite)};`,
    "test('normal project code runs', () => assert.equal(ok, true));",
    "test('writes inside the disposable temp directory are allowed', () => {",
    "  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-child-temp-'));",
    "  fs.writeFileSync(path.join(dir, 'x.txt'), 'ok');",
    "  assert.equal(fs.readFileSync(path.join(dir, 'x.txt'), 'utf8'), 'ok');",
    "});",
    "test('reading outside files is denied', () => {",
    "  assert.throws(() => fs.readFileSync(secretPath, 'utf8'), error => error.code === 'ERR_ACCESS_DENIED');",
    "});",
    "test('writing outside files is denied', () => {",
    "  assert.throws(() => fs.writeFileSync(outsideWrite, 'pwned'), error => error.code === 'ERR_ACCESS_DENIED');",
    "});",
    "test('spawning a child process is denied', () => {",
    "  assert.throws(() => cp.execFileSync(process.execPath, ['-e', '0']), error => error.code === 'ERR_ACCESS_DENIED');",
    "});",
    "test('network access is denied', async () => {",
    "  const code = await new Promise(resolve => {",
    "    const socket = net.connect(9, '127.0.0.1');",
    "    socket.once('connect', () => { socket.destroy(); resolve('CONNECTED'); });",
    "    socket.once('error', error => resolve(error.code || error.message));",
    "  });",
    "  assert.equal(code, 'ERR_ACCESS_DENIED');",
    "});",
    ''
  ].join('\n'));
  const executor = new ToolExecutor({ root, autonomous: true, commandApproval: true, sandboxTests: true });
  const result = await executor.execute('run_tests', { command: 'npm test' });
  assert.equal(result.passed, true, result.output);
  assert.equal(result.sandboxed, true);
  assert.equal(result.sandbox.osSandboxed, true);
  assert.equal(result.sandbox.network, false);
  assert.equal(result.sandbox.childProcess, false);
  assert.equal(fsSync.existsSync(outsideWrite), false);
  assert.equal(await fs.readFile(secretPath, 'utf8'), 'OUTSIDE_SECRET_DO_NOT_LEAK');
  assert.doesNotMatch(result.output, /OUTSIDE_SECRET_DO_NOT_LEAK/);
});

test('sandboxed node script execution includes the script path and runs under the permission model', async t => {
  const base = await makeTemp(t, 'localcoder-sandbox-script-');
  await fs.writeFile(path.join(base, 'check.js'), [
    "const fs = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
    "if (process.argv[2] !== 'one') throw new Error('missing script argument');",
    "const tempFile = path.join(os.tmpdir(), 'sandbox-check.txt');",
    "fs.writeFileSync(tempFile, 'ok');",
    "if (fs.readFileSync(tempFile, 'utf8') !== 'ok') throw new Error('temp readback failed');",
    "console.log('SCRIPT_OK');",
    ''
  ].join('\n'));
  const execution = await buildNodeSandboxExecution(base, 'node check.js one');
  try {
    assert.equal(execution.kind, 'node-script');
    assert.ok(execution.args.includes('check.js'));
    assert.equal(execution.args[execution.args.length - 2], 'check.js');
    assert.equal(execution.args[execution.args.length - 1], 'one');
    const result = require('node:child_process').spawnSync(process.execPath, execution.args, {
      cwd: base,
      encoding: 'utf8',
      env: execution.env,
      timeout: 30000
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /SCRIPT_OK/);
  } finally {
    await execution.cleanup();
  }
});

test('sandboxed test execution fails closed for unsupported scripts instead of running unsandboxed', async t => {
  const base = await makeTemp(t, 'localcoder-sandbox-failclosed-');
  await fs.writeFile(path.join(base, 'package.json'), JSON.stringify({
    name: 'unsupported-fixture',
    scripts: { test: 'node -e "process.exit(0)"' }
  }, null, 2));
  const executor = new ToolExecutor({ root: base, autonomous: true, commandApproval: true, sandboxTests: true });
  await assert.rejects(
    executor.execute('run_tests', { command: 'npm test' }),
    error => error.code === 'SANDBOX_UNSUPPORTED'
  );
});

test('candidate repair evaluation runs under the sandbox and cannot read, write, or spawn outside the copy', async t => {
  const base = await makeTemp(t, 'localcoder-candidate-sandbox-');
  const root = path.join(base, 'workspace');
  const secretPath = path.join(base, 'secret.txt');
  const outsideWrite = path.join(base, 'outside-write.txt');
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(secretPath, 'CANDIDATE_SECRET_OUTSIDE');
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
    name: 'candidate-sandbox-fixture',
    scripts: { test: 'node --test' }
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
  const candidateSource = [
    "const fs = require('node:fs');",
    "const cp = require('node:child_process');",
    `const secretPath = ${JSON.stringify(secretPath)};`,
    `const outsideWrite = ${JSON.stringify(outsideWrite)};`,
    "const probes = {};",
    "try { fs.readFileSync(secretPath, 'utf8'); probes.read = 'ALLOWED'; } catch (error) { probes.read = error.code; }",
    "try { fs.writeFileSync(outsideWrite, 'pwned'); probes.write = 'ALLOWED'; } catch (error) { probes.write = error.code; }",
    "try { cp.execFileSync(process.execPath, ['-e', '0']); probes.child = 'ALLOWED'; } catch (error) { probes.child = error.code; }",
    "for (const [name, code] of Object.entries(probes)) {",
    "  if (code !== 'ERR_ACCESS_DENIED') throw new Error('sandbox escape detected: ' + name + '=' + code);",
    "}",
    "function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }",
    "module.exports = { clamp };",
    ''
  ].join('\n');
  const outcome = await evaluateCandidate({
    root,
    candidate: { summary: 'verified fix with escape probes', changes: [{ path: 'range.js', content: candidateSource }] },
    commands: ['npm test'],
    baselineChecks: { 'npm test': false },
    rejectTestEdits: true,
    commandApproval: true
  });
  assert.equal(outcome.verified, true, JSON.stringify(outcome));
  assert.equal(outcome.sandboxed, true);
  assert.equal(outcome.checks[0].sandboxed, true);
  assert.equal(fsSync.existsSync(outsideWrite), false);
  assert.doesNotMatch(outcome.checks[0].output, /CANDIDATE_SECRET_OUTSIDE/);
  // A candidate that attempts an unauthorized write without catching it fails verification.
  const malicious = await evaluateCandidate({
    root,
    candidate: {
      summary: 'writes outside copy',
      changes: [{ path: 'range.js', content: `require('node:fs').writeFileSync(${JSON.stringify(outsideWrite)}, 'pwned');\n` + candidateSource }]
    },
    commands: ['npm test'],
    baselineChecks: { 'npm test': false },
    rejectTestEdits: true,
    commandApproval: true
  });
  assert.equal(malicious.verified, false);
  assert.equal(fsSync.existsSync(outsideWrite), false);
});
