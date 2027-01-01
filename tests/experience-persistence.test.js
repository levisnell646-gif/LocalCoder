'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const STORE_MODULE = require.resolve('../src/agent/experience-memory');
const RUNTIME_MODULE = require.resolve('../src/agent/agent-runtime');
const ENGINE_MODULE = require.resolve('../src/agent/agent-engine');
const BENCHMARK_MODULE = require.resolve('../scripts/benchmark-suite');

function runSession(scriptPath, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [scriptPath], { encoding: 'utf8', timeout: 60000, env });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim());
}

test('verified experience memory persists and updates reuse history across separate Node processes', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-experience-sessions-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const storeFile = path.join(dir, 'experiences.json');
  const sessionScript = (name, body) => {
    const scriptPath = path.join(dir, name + '.js');
    return fs.writeFile(scriptPath, [
      "'use strict';",
      `const { ExperienceStore } = require(${JSON.stringify(STORE_MODULE)});`,
      `const store = new ExperienceStore(${JSON.stringify(storeFile)});`,
      '(async () => {',
      body,
      '})().catch(error => { console.error(error.stack || error); process.exit(1); });',
      ''
    ].join('\n')).then(() => scriptPath);
  };

  const session1 = await sessionScript('session-1', [
    "  const recorded = await store.record({",
    "    category: 'debugging',",
    "    failureSignature: 'npm test fails: clamp returns lower bound for high values',",
    "    rootCause: 'Math.max(value, min) ignored the upper bound.',",
    "    correction: { summary: 'Use Math.min(Math.max(value, min), max).', method: 'repair-agent', paths: ['range.js'] },",
    "    failedApproaches: [{ approach: 'Return value directly', evidence: 'Low values remained incorrect.' }],",
    "    verification: { passed: true, checks: [{ command: 'npm test', passed: true, exitCode: 0 }] },",
    "    source: 'experience-persistence-test',",
    "    taskId: 'practice-persistence-clamp',",
    "    request: 'Fix clamp so values below min and above max are bounded.'",
    "  });",
    "  const entries = await store.load();",
    "  console.log(JSON.stringify({ recorded, entryCount: entries.length, id: entries[0].id }));"
  ].join('\n'));

  const session2 = await sessionScript('session-2', [
    "  const entries = await store.load();",
    "  const retrieved = await store.retrieve({ category: 'debugging', failureSignature: 'clamp returns lower bound for high values', query: 'clamp bounds', limit: 3 });",
    "  if (!retrieved.length) throw new Error('experience was not retrieved in the second process');",
    "  const reuse = await store.recordReuse(retrieved[0].id, { success: true, verified: true });",
    "  console.log(JSON.stringify({ entryCount: entries.length, retrieved: retrieved.length, retrievedId: retrieved[0].id, reuse }));"
  ].join('\n'));

  const session3 = await sessionScript('session-3', [
    "  const entries = await store.load();",
    "  console.log(JSON.stringify({ entryCount: entries.length, reuseCount: entries[0].reuseCount, successCount: entries[0].successCount, confidence: entries[0].confidence }));"
  ].join('\n'));

  const first = runSession(session1);
  assert.equal(first.recorded.saved, true);
  assert.equal(first.entryCount, 1);
  const second = runSession(session2);
  assert.equal(second.entryCount, 1);
  assert.equal(second.retrieved, 1);
  assert.equal(second.retrievedId, first.id);
  assert.equal(second.reuse.reuseCount, 1);
  assert.equal(second.reuse.successCount, 2);
  const third = runSession(session3);
  assert.equal(third.entryCount, 1);
  assert.equal(third.reuseCount, 1);
  assert.equal(third.successCount, 2);
  const persisted = JSON.parse(await fs.readFile(storeFile, 'utf8'));
  assert.equal(persisted.version, 1);
  assert.equal(persisted.entries.length, 1);
  assert.equal(persisted.entries[0].reuseCount, 1);
  assert.equal(persisted.entries[0].verification.passed, true);
});

test('AgentRuntime records and retrieves verified experience across separate OS processes and sessions', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-runtime-experience-sessions-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const memoryDirectory = path.join(dir, 'memory');
  const sessionScript = (name, sessionIndex) => {
    const scriptPath = path.join(dir, name + '.js');
    const body = [
      "'use strict';",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      `const { AgentRuntime } = require(${JSON.stringify(RUNTIME_MODULE)});`,
      `const { AgentEngine } = require(${JSON.stringify(ENGINE_MODULE)});`,
      `const { TASKS, createMockAdapter } = require(${JSON.stringify(BENCHMARK_MODULE)});`,
      'const memoryDirectory = ' + JSON.stringify(memoryDirectory) + ';',
      'const sessionIndex = ' + sessionIndex + ';',
      '(async () => {',
      "  const task = TASKS.find(item => item.id === 'bugfix-clamp-range');",
      "  const root = path.join(__dirname, 'workspace-' + sessionIndex);",
      "  fs.mkdirSync(root, { recursive: true });",
      "  for (const [name, data] of Object.entries(task.fixture)) fs.writeFileSync(path.join(root, name), data);",
      "  const broken = [{ path: 'range.js', content: task.fixture['range.js'].replace('Math.max(value, min)', 'Math.max(value, value)') }];",
      '  const adapter = createMockAdapter(broken);',
      '  adapter.analyzeObjective = createMockAdapter(task.mock.changes).analyzeObjective;',
      '  let seenVerifiedExperiences = 0;',
      '  let seenGuidance = false;',
      '  const runtime = new AgentRuntime({',
      '    root,',
      '    modelAdapter: adapter,',
      '    autonomous: true,',
      '    taskDirectory: path.join(__dirname, "tasks-" + sessionIndex),',
      '    memoryDirectory,',
      '    proposalEngine: new AgentEngine({ recoveryDirectory: path.join(__dirname, "recovery-" + sessionIndex) }),',
      '    candidateRepair: true,',
      '    repairCandidateGenerator: input => {',
      '      seenVerifiedExperiences = Array.isArray(input.verifiedExperiences) ? input.verifiedExperiences.length : 0;',
      '      seenGuidance = /Verified prior experiences/.test(String(input.experienceGuidance || ""));',
      '      return { candidates: [',
      '        { summary: "bad candidate", changes: [{ path: "range.js", content: "function clamp(value, min, max) { return min; }\\nmodule.exports = { clamp };\\n" }] },',
      '        { summary: "verified clamp fix", changes: task.mock.changes }',
      '      ] };',
      '    }',
      '  });',
      '  const result = await runtime.run(task.request);',
      '  const persisted = JSON.parse(fs.readFileSync(path.join(memoryDirectory, "experiences.json"), "utf8"));',
      '  console.log(JSON.stringify({',
      '    status: result.status,',
      '    recordedId: result.autonomous?.experience?.recordedId || null,',
      '    retrievedIds: result.autonomous?.experience?.retrievedIds || [],',
      '    seenVerifiedExperiences,',
      '    seenGuidance,',
      '    entryCount: persisted.entries.length,',
      '    verificationPassed: persisted.entries[0]?.verification?.passed === true',
      '  }));',
      '})().catch(error => { console.error(error.stack || error); process.exit(1); });',
      ''
    ].join('\n');
    return fs.writeFile(scriptPath, body, 'utf8').then(() => scriptPath);
  };

  const firstScript = await sessionScript('runtime-session-1', 1);
  const secondScript = await sessionScript('runtime-session-2', 2);
  const first = runSession(firstScript);
  assert.equal(first.status, 'completed');
  assert.ok(first.recordedId);
  assert.equal(first.entryCount, 1);
  assert.equal(first.verificationPassed, true);
  const second = runSession(secondScript);
  assert.equal(second.status, 'completed');
  assert.ok(second.seenVerifiedExperiences >= 1);
  assert.equal(second.seenGuidance, true);
  assert.ok(second.retrievedIds.includes(first.recordedId));
  const persisted = JSON.parse(await fs.readFile(path.join(memoryDirectory, 'experiences.json'), 'utf8'));
  assert.equal(persisted.entries.length, 1);
  assert.ok(persisted.entries[0].reuseCount >= 1);
});
