'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { AgentRuntime } = require('../src/agent/agent-runtime');
const { establishObjective } = require('../src/agent/objective-engine');
const { createBrowserAgent, agentModelForHeader } = require('../scripts/browser-agent.cjs');

let base;
let server;
let workspace;
let appData;
let chatModule;
let tempRoot;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function fakeModel(kind, phrase) {
  const fileName = kind === 'autonomous' ? 'generated.md' : kind === 'discard' ? 'discard-me.txt' : 'hello.txt';
  let staged = false;
  return {
    async analyzeObjective(draft) {
      return establishObjective(draft, {
        canonicalObjective: 'Create ' + fileName + ' with the requested phrase.',
        requirements: ['Create ' + fileName],
        constraints: ['Only modify the selected workspace'],
        exclusions: [],
        ambiguities: [],
        acceptanceCriteria: [{
          id: 'file-created',
          description: fileName + ' exists and contains the requested phrase',
          verification: 'Read the file back from the selected workspace'
        }]
      });
    },
    async respond() {
      if (!staged) {
        staged = true;
        const content = kind === 'autonomous' ? '# Test\nAUTONOMOUS FILE CONTENT\n' : phrase + '\n';
        return {
          type: 'tool_call',
          tool: 'propose_changes',
          arguments: { summary: 'Create ' + fileName, changes: [{ path: fileName, content }] }
        };
      }
      return {
        type: 'final',
        summary: 'Created ' + fileName + '.',
        acceptanceEvidence: [{ criterionId: 'file-created', status: 'passed', evidence: phrase }]
      };
    }
  };
}

function hangingModel() {
  return {
    async analyzeObjective(draft) {
      return establishObjective(draft, {
        canonicalObjective: 'Create cancel-me.txt.',
        requirements: ['Create cancel-me.txt'],
        constraints: ['Only modify the selected workspace'],
        exclusions: [],
        ambiguities: [],
        acceptanceCriteria: [{ id: 'file-created', description: 'cancel-me.txt exists', verification: 'Read the file back' }]
      });
    },
    respond({ signal } = {}) {
      return new Promise((resolve, reject) => {
        const stop = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (signal?.aborted) return stop();
        signal?.addEventListener('abort', stop, { once: true });
      });
    }
  };
}

function runtimeFactory({ root, autonomous, proposalEngine, taskDirectory, memoryDirectory, request }) {
  if (request.includes('cancel-me.txt')) {
    return new AgentRuntime({
      root, modelAdapter: hangingModel(), autonomous, allowTests: autonomous,
      proposalEngine, taskDirectory, memoryDirectory, authorizedRoots: []
    });
  }
  let kind = 'hello';
  let phrase = 'hello from the browser agent';
  if (request.includes('generated.md')) { kind = 'autonomous'; phrase = 'AUTONOMOUS FILE CONTENT'; }
  else if (request.includes('discard-me.txt')) { kind = 'discard'; phrase = 'DISCARD ME'; }
  return new AgentRuntime({
    root,
    modelAdapter: fakeModel(kind, phrase),
    autonomous,
    allowTests: autonomous,
    proposalEngine,
    taskDirectory,
    memoryDirectory,
    authorizedRoots: []
  });
}

function request(pathname, payload, { origin = base, contentType = 'application/json', model = 'qwen' } = {}) {
  const headers = { Origin: origin, 'Content-Type': contentType, 'X-LocalCoder-Model': model };
  if (origin === null) delete headers.Origin;
  if (model === null) delete headers['X-LocalCoder-Model'];
  return fetch(base + pathname, { method: 'POST', headers, body: typeof payload === 'string' ? payload : JSON.stringify(payload) });
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-browser-agent-'));
  workspace = path.join(tempRoot, 'workspace');
  appData = path.join(tempRoot, 'app-data');
  await fs.mkdir(path.join(workspace, 'tests'), { recursive: true });
  await fs.writeFile(path.join(workspace, 'package.json'), JSON.stringify({
    name: 'browser-agent-fixture', private: true, scripts: { test: 'node --test tests/fixture.test.js' }
  }, null, 2));
  await fs.writeFile(path.join(workspace, 'tests', 'fixture.test.js'),
    'const test = require("node:test"); const assert = require("node:assert/strict"); test("fixture test passes", () => assert.equal(1, 1));\n');
  const port = await freePort();
  process.env.LOCALCODER_PORT = String(port);
  chatModule = require('../scripts/local-chat.cjs');
  const agent = createBrowserAgent({ root: workspace, dataDirectory: appData, runtimeFactory });
  server = chatModule.createServer({ agent });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  base = 'http://127.0.0.1:' + port;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

test('browser model selection accepts known local choices only', () => {
  assert.equal(agentModelForHeader(undefined), 'qwen3:4b');
  assert.equal(agentModelForHeader('qwen'), 'qwen3:4b');
  assert.equal(agentModelForHeader('qwen3:4b'), 'qwen3:4b');
  assert.equal(agentModelForHeader('qwen3.5'), 'qwen3.5:4b');
  assert.equal(agentModelForHeader('qwen3.5:4b'), 'qwen3.5:4b');
  assert.equal(agentModelForHeader('gpt-oss:20b'), 'gpt-oss:20b');
  assert.equal(agentModelForHeader('other-model:latest'), null);
});

test('browser chat page connects to the agent endpoints and its script parses', async () => {
  const response = await fetch(base + '/');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /id=agentMode/);
  assert.match(html, /fetch\('\/agent'/);
  assert.match(html, /\/agent\/apply/);
  assert.match(html, /\/agent\/discard/);
  assert.match(html, /\/agent\/cancel/);
  assert.match(html, /qwen3\.5:4b/);
  const script = html.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(script, 'the page must contain one inline script');
  assert.doesNotThrow(() => new Function(script[1]));
  const status = await fetch(base + '/agent/status');
  assert.equal(status.status, 200);
  const state = await status.json();
  assert.equal(state.running, false);
  assert.equal(state.stage, 'Idle');
});

test('browser agent endpoint rejects invalid input and cross-origin or wrong-type posts', async () => {
  const valid = { request: 'Create a file named hello.txt containing the phrase hello from the browser agent.' };
  assert.equal((await request('/agent', valid, { origin: 'http://127.0.0.1:1' })).status, 403);
  assert.equal((await request('/agent', valid, { origin: null })).status, 403);
  assert.equal((await request('/agent', valid, { contentType: 'text/plain' })).status, 403);
  assert.equal((await request('/agent', { ...valid, extra: true })).status, 400);
  assert.equal((await request('/agent', { request: '   ' })).status, 400);
  assert.equal((await request('/agent', { request: 'a'.repeat(8001) })).status, 400);
  assert.equal((await request('/agent', { ...valid, autonomous: 'yes' })).status, 400);
  assert.equal((await request('/agent', valid, { model: 'unknown-model' })).status, 400);
  assert.equal((await request('/agent', '{not json')).status, 400);
  assert.equal((await request('/agent/apply', { token: 'not-a-real-token' })).status, 400);
  assert.equal((await request('/agent/apply', { token: 42 })).status, 400);
  assert.equal((await request('/agent/discard', { token: 42 })).status, 400);
  await assert.rejects(fs.access(path.join(workspace, 'hello.txt')));
});

test('browser agent stages a review proposal, applies only after approval, and rejects token reuse', async () => {
  const phrase = 'hello from the browser agent';
  const response = await request('/agent', { request: 'Create a file named hello.txt containing the phrase ' + phrase + '.', autonomous: false });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.status, 'awaiting_approval');
  assert.ok(result.reviewProposal && typeof result.reviewProposal.token === 'string');
  assert.equal(result.reviewProposal.fileCount, 1);
  assert.equal(result.reviewProposal.changes[0].path, 'hello.txt');
  assert.equal(result.reviewProposal.changes[0].before, null);
  assert.equal(result.reviewProposal.changes[0].content, phrase + '\n');
  await assert.rejects(fs.access(path.join(workspace, 'hello.txt')), 'staging must not write the file');
  const token = result.reviewProposal.token;

  assert.equal((await request('/agent/apply', { token }, { origin: 'http://127.0.0.1:1' })).status, 403);
  assert.equal((await request('/agent/apply', { token }, { contentType: 'text/plain' })).status, 403);
  assert.equal((await request('/agent/apply', { token: 'different-token' })).status, 400);
  await assert.rejects(fs.access(path.join(workspace, 'hello.txt')), 'failed approvals must not write the file');

  const applied = await request('/agent/apply', { token });
  assert.equal(applied.status, 200);
  const appliedBody = await applied.json();
  assert.deepEqual(appliedBody.applied, ['hello.txt']);
  assert.ok(appliedBody.recoverySnapshot && typeof appliedBody.recoverySnapshot.id === 'string');
  assert.equal(await fs.readFile(path.join(workspace, 'hello.txt'), 'utf8'), phrase + '\n');

  const replay = await request('/agent/apply', { token });
  assert.equal(replay.status, 400);
  assert.equal(await fs.readFile(path.join(workspace, 'hello.txt'), 'utf8'), phrase + '\n');
});

test('browser agent discard removes a staged proposal without writing', async () => {
  const response = await request('/agent', { request: 'Create a file named discard-me.txt containing the phrase DISCARD ME.', autonomous: false });
  assert.equal(response.status, 200);
  const result = await response.json();
  const token = result.reviewProposal && result.reviewProposal.token;
  assert.ok(token);
  const discarded = await request('/agent/discard', { token });
  assert.equal(discarded.status, 200);
  assert.deepEqual(await discarded.json(), { discarded: true });
  const replay = await request('/agent/apply', { token });
  assert.equal(replay.status, 400);
  await assert.rejects(fs.access(path.join(workspace, 'discard-me.txt')));
});

test('browser agent cancel endpoint stops an active run cleanly without writing files', async () => {
  const idle = await request('/agent/cancel', {});
  assert.equal(idle.status, 200);
  assert.deepEqual(await idle.json(), { cancelled: false });

  const pending = request('/agent', { request: 'Create a file named cancel-me.txt containing the phrase CANCEL ME.', autonomous: false });
  let running = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const state = await (await fetch(base + '/agent/status')).json();
    if (state.running && state.taskId) { running = state; break; }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(running, 'the agent task should start and report a task id');

  assert.equal((await request('/agent/cancel', { extra: true })).status, 400);
  assert.equal((await request('/agent/cancel', {}, { origin: 'http://127.0.0.1:1' })).status, 403);
  const cancelled = await request('/agent/cancel', {});
  assert.equal(cancelled.status, 200);
  assert.deepEqual(await cancelled.json(), { cancelled: true });

  const response = await pending;
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.status, 'cancelled');
  assert.equal(result.taskStatus, 'cancelled');
  assert.equal(result.reviewProposal, null);
  await assert.rejects(fs.access(path.join(workspace, 'cancel-me.txt')));
  assert.deepEqual(await (await request('/agent/cancel', {})).json(), { cancelled: false });
  const finalState = await (await fetch(base + '/agent/status')).json();
  assert.equal(finalState.running, false);
});

test('browser agent autonomous mode applies, verifies read-back, and runs allow-listed project tests', async () => {
  const fixtureTest = await fs.readFile(path.join(workspace, 'tests', 'fixture.test.js'), 'utf8');
  const response = await request('/agent', {
    request: 'Create a file named generated.md containing the phrase AUTONOMOUS FILE CONTENT.',
    autonomous: true
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.reviewProposal, null);
  assert.equal(result.autonomous.readBackVerified, 1);
  assert.equal(result.autonomous.verificationComplete, true);
  assert.deepEqual(result.autonomous.applied, ['generated.md']);
  assert.ok(result.autonomous.recoverySnapshots.length === 1);
  assert.ok(result.autonomous.checks.length >= 1);
  const testCheck = result.autonomous.checks.find(check => check.command === 'npm test');
  assert.ok(testCheck, 'autonomous mode must run the project test command');
  assert.equal(testCheck.passed, true);
  assert.equal(testCheck.blocked, false);
  assert.equal(result.status, 'completed');
  assert.equal(await fs.readFile(path.join(workspace, 'generated.md'), 'utf8'), '# Test\nAUTONOMOUS FILE CONTENT\n');
  assert.equal(await fs.readFile(path.join(workspace, 'tests', 'fixture.test.js'), 'utf8'), fixtureTest);
  const state = await (await fetch(base + '/agent/status')).json();
  assert.equal(state.running, false);
});
