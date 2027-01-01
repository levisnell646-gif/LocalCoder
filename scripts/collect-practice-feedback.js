#!/usr/bin/env node
'use strict';

// Collect verified training experiences from practice tasks that are distinct
// from every permanently held-out benchmark task. Each practice task runs in a
// separate Node process against the shared persistent experience store, so the
// run also verifies cross-session memory persistence with real local inference.
//
// Usage:
//   node scripts/collect-practice-feedback.js --model qwen3.5:4b
//   node scripts/collect-practice-feedback.js --model qwen3.5:4b --out-dir practice-artifacts/feedback-dataset

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { AgentRuntime } = require('../src/agent/agent-runtime');
const { AgentEngine } = require('../src/agent/agent-engine');
const { OllamaModel } = require('../src/agent/ollama-model');
const { ToolExecutor } = require('../src/agent/tool-executor');
const { ExperienceStore, normalizeExperience } = require('../src/agent/experience-memory');
const { exportFeedbackDatasets } = require('../src/agent/feedback-export');
const { TASKS } = require('./benchmark-suite');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const pkg = () => JSON.stringify({ name: 'practice-fixture', private: true, scripts: { test: 'node --test' } }, null, 2) + '\n';

const PRACTICE_TASKS = [
  {
    id: 'practice-debug-discount-clamp',
    category: 'debugging',
    preserveTests: true,
    request: 'The project test suite fails because applyDiscount(price, percent) in discount.js does not clamp percent to the 0..100 range and applies the percentage in the wrong direction. Fix discount.js so the percent is clamped (negative behaves like 0 and above 100 behaves like 100), the discounted price is price * (100 - clampedPercent) / 100, and the function returns the mathematically exact result for integer inputs. Do not modify any test files. Run the tests.',
    fixture: {
      'package.json': pkg(),
      'discount.js': "function applyDiscount(price, percent) {\n  const rate = Number(percent) || 0;\n  return price * (1 + rate / 100);\n}\nmodule.exports = { applyDiscount };\n",
      'discount.test.js': [
        "const test = require('node:test');",
        "const assert = require('node:assert/strict');",
        "const { applyDiscount } = require('./discount');",
        "test('applies a 20 percent discount', () => assert.equal(applyDiscount(100, 20), 80));",
        "test('clamps percent above 100 to free', () => assert.equal(applyDiscount(80, 150), 0));",
        "test('clamps negative percent to no discount', () => assert.equal(applyDiscount(50, -5), 50));",
        ''
      ].join('\n')
    },
    verify(dir) {
      const file = path.join(dir, 'discount.js');
      if (!fsSync.existsSync(file)) return { passed: false, details: ['discount.js missing'] };
      delete require.cache[require.resolve(file)];
      const { applyDiscount } = require(file);
      const checks = [
        typeof applyDiscount === 'function',
        applyDiscount(100, 20) === 80,
        applyDiscount(80, 150) === 0,
        applyDiscount(50, -5) === 50,
        applyDiscount(60, 0) === 60,
        applyDiscount(60, 100) === 0
      ];
      return { passed: checks.every(Boolean), details: ['discount checks=' + checks.join(',')] };
    }
  },
  {
    id: 'practice-create-initials-helper',
    category: 'algorithm',
    preserveTests: false,
    request: 'Create initials.js exporting a function initials(name) that splits a string on whitespace, ignores empty words, takes the first character of each word in uppercase, and joins them without separators. For empty or whitespace-only input return an empty string. Add initials.test.js using node:test and node:assert/strict with tests for multiple words, extra whitespace, and empty input. Run the tests.',
    fixture: { 'package.json': pkg() },
    verify(dir) {
      const file = path.join(dir, 'initials.js');
      if (!fsSync.existsSync(file)) return { passed: false, details: ['initials.js missing'] };
      delete require.cache[require.resolve(file)];
      const { initials } = require(file);
      const checks = [
        typeof initials === 'function',
        initials('ada lovelace') === 'AL',
        initials('  grace   brewster hopper ') === 'GBH',
        initials('') === '',
        initials('   ') === ''
      ];
      const testFile = path.join(dir, 'initials.test.js');
      const tests = fsSync.existsSync(testFile) ? fsSync.readFileSync(testFile, 'utf8') : '';
      checks.push(/initials/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ['initials checks=' + checks.join(',')] };
    }
  },
  {
    id: 'practice-create-indexer-helper',
    category: 'algorithm',
    preserveTests: false,
    request: 'Create indexer.js exporting a function indexBy(items, key) that returns a plain object mapping String(item[key]) to the item for each non-null, non-undefined entry in the items array. Later entries with the same key replace earlier ones. Add indexer.test.js using node:test and node:assert/strict with tests for indexing multiple items, duplicate keys keeping the last item, and skipping null or undefined entries. Run the tests.',
    fixture: { 'package.json': pkg() },
    verify(dir) {
      const file = path.join(dir, 'indexer.js');
      if (!fsSync.existsSync(file)) return { passed: false, details: ['indexer.js missing'] };
      delete require.cache[require.resolve(file)];
      const { indexBy } = require(file);
      const indexed = indexBy([{ id: 1, name: 'a' }, { id: 2, name: 'b' }, { id: 1, name: 'c' }, null, undefined], 'id');
      const checks = [
        typeof indexBy === 'function',
        indexed && indexed['1'] && indexed['1'].name === 'c',
        indexed && indexed['2'] && indexed['2'].name === 'b',
        indexed && Object.keys(indexed).length === 2,
        Object.keys(indexBy([], 'id')).length === 0
      ];
      const testFile = path.join(dir, 'indexer.test.js');
      const tests = fsSync.existsSync(testFile) ? fsSync.readFileSync(testFile, 'utf8') : '';
      checks.push(/indexBy/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ['indexer checks=' + checks.join(',')] };
    }
  },
  {
    id: 'practice-create-queue-class',
    category: 'multi-file-programming',
    preserveTests: false,
    request: 'Create queue.js exporting a Queue class implementing FIFO behavior with enqueue(value), dequeue() returning and removing the front value or undefined when empty, peek() returning the front value without removing it or undefined when empty, size() returning the count, and isEmpty() returning a boolean. Add queue.test.js using node:test and node:assert/strict with tests for FIFO order, empty peek and dequeue, and size updates. Run the tests.',
    fixture: { 'package.json': pkg() },
    verify(dir) {
      const file = path.join(dir, 'queue.js');
      if (!fsSync.existsSync(file)) return { passed: false, details: ['queue.js missing'] };
      delete require.cache[require.resolve(file)];
      const { Queue } = require(file);
      const queue = new Queue();
      const checks = [
        typeof Queue === 'function',
        queue.size() === 0,
        queue.isEmpty() === true,
        queue.dequeue() === undefined,
        queue.peek() === undefined
      ];
      if (!checks.every(Boolean)) return { passed: false, details: ['queue checks=' + checks.join(',')] };
      checks.push(typeof queue.enqueue === 'function', typeof queue.dequeue === 'function', typeof queue.peek === 'function', typeof queue.size === 'function', typeof queue.isEmpty === 'function');
      try {
        queue.enqueue('a');
        queue.enqueue('b');
        checks.push(queue.size() === 2, queue.isEmpty() === false, queue.peek() === 'a');
        checks.push(queue.dequeue() === 'a', queue.peek() === 'b', queue.dequeue() === 'b', queue.size() === 0, queue.isEmpty() === true, queue.dequeue() === undefined);
      } catch {
        checks.push(false);
      }
      const testFile = path.join(dir, 'queue.test.js');
      const tests = fsSync.existsSync(testFile) ? fsSync.readFileSync(testFile, 'utf8') : '';
      checks.push(/Queue/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ['queue checks=' + checks.join(',')] };
    }
  }
];

function readArg(args, name, fallback = null) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
}

function normalizeRequestKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function assertPracticeTasksDisjointFromHeldOut() {
  const heldOutIds = new Set(TASKS.map(task => String(task.id).toLowerCase()));
  const heldOutRequests = new Set(TASKS.map(task => normalizeRequestKey(task.request)));
  for (const task of PRACTICE_TASKS) {
    if (heldOutIds.has(task.id.toLowerCase())) throw new Error('Practice task id overlaps held-out benchmark task: ' + task.id);
    if (heldOutRequests.has(normalizeRequestKey(task.request))) throw new Error('Practice task request overlaps held-out benchmark request: ' + task.id);
  }
}

async function setupFixture(task, workspace) {
  for (const [relative, content] of Object.entries(task.fixture || {})) {
    const target = path.join(workspace, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  }
}

function snapshotTests(workspace) {
  const map = new Map();
  for (const name of fsSync.readdirSync(workspace)) {
    if (/\.test\.js$/i.test(name)) map.set(name, fsSync.readFileSync(path.join(workspace, name), 'utf8'));
  }
  return map;
}

async function runWorker(args) {
  const taskId = readArg(args, '--worker');
  const root = path.resolve(readArg(args, '--root', ''));
  const memoryDirectory = path.resolve(readArg(args, '--memory-dir', ''));
  const taskDirectory = path.resolve(readArg(args, '--task-dir', ''));
  const model = readArg(args, '--model', 'qwen3.5:4b');
  const timeoutMs = Number.parseInt(readArg(args, '--timeout', '180000'), 10) || 180000;
  const task = PRACTICE_TASKS.find(item => item.id === taskId);
  if (!task) throw new Error('Unknown practice task: ' + taskId);
  const store = new ExperienceStore(path.join(memoryDirectory, 'experiences.json'));
  const beforeEntries = await store.load();
  const engine = new AgentEngine({ recoveryDirectory: path.join(taskDirectory, 'recovery') });
  const adapter = new OllamaModel({ model, timeoutMs: Math.max(60000, timeoutMs), autoDetectCapabilities: true });
  const runtime = new AgentRuntime({
    root,
    model,
    modelAdapter: adapter,
    autonomous: true,
    taskDirectory,
    memoryDirectory,
    proposalEngine: engine,
    localReview: false,
    sandboxTests: true
  });
  const started = Date.now();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try { if (runtime.activeTaskId) runtime.cancel(runtime.activeTaskId); } catch {}
  }, timeoutMs);
  let result;
  try {
    result = await runtime.run(task.request, { taskId: task.id });
  } catch (error) {
    result = { status: 'error', error: String(error.message || error), task: null };
  } finally {
    clearTimeout(timer);
  }
  const afterEntries = await store.load();
  const performanceSnapshot = (typeof adapter.getPerformanceSnapshot === 'function' ? adapter.getPerformanceSnapshot() : null) || result?.autonomous?.modelMetrics || null;
  process.stdout.write('\n__PRACTICE_RESULT__' + JSON.stringify({
    taskId: task.id,
    status: timedOut ? 'timeout' : (result?.status || 'error'),
    elapsedMs: Date.now() - started,
    repairAttempts: result?.autonomous?.repairAttempts ?? null,
    requestCount: performanceSnapshot?.requestCount ?? performanceSnapshot?.samples?.length ?? 0,
    promptTokens: performanceSnapshot?.promptTokens ?? 0,
    generatedTokens: performanceSnapshot?.generatedTokens ?? 0,
    summary: typeof result?.summary === 'string' ? result.summary.slice(-1200) : null,
    error: result?.error || null,
    experienceEntriesBefore: beforeEntries.length,
    experienceEntriesAfter: afterEntries.length,
    experienceIdsBefore: beforeEntries.map(entry => entry.id),
    experienceIdsAfter: afterEntries.map(entry => entry.id),
    persistenceWarning: runtime.persistenceWarning || null
  }) + '\n');
}

function sandboxEnv(tempRoot) {
  const env = { TMP: tempRoot, TEMP: tempRoot, TMPDIR: tempRoot, HOME: tempRoot, USERPROFILE: tempRoot };
  for (const key of ['SYSTEMROOT', 'SystemRoot', 'WINDIR', 'windir', 'LANG', 'LC_ALL']) {
    if (typeof process.env[key] === 'string' && process.env[key]) env[key] = process.env[key];
  }
  return env;
}

async function runVerifierSandboxed(task, workspace) {
  const verifierDir = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-practice-verifier-'));
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-practice-verify-tmp-'));
  try {
    const verifierPath = path.join(verifierDir, 'verify.js');
    const source = [
      "'use strict';",
      "const fs = require('node:fs');",
      "const fsSync = fs;",
      "const path = require('node:path');",
      "const os = require('node:os');",
      'function freshRequire(file) { try { delete require.cache[require.resolve(file)]; } catch {} return require(file); }',
      'const verify = ({ ' + task.verify.toString() + ' }).verify;',
      '(async () => {',
      '  const result = await verify(process.argv[2]);',
      "  process.stdout.write('\\n__VERIFY_RESULT__' + JSON.stringify(result || { passed: false, details: ['verify returned no result'] }) + '\\n');",
      '})().catch(error => {',
      "  process.stdout.write('\\n__VERIFY_RESULT__' + JSON.stringify({ passed: false, details: ['verify error: ' + String(error && error.stack || error)] }) + '\\n');",
      '  process.exitCode = 1;',
      '});',
      ''
    ].join('\n');
    await fs.writeFile(verifierPath, source, 'utf8');
    const args = [
      '--permission',
      '--allow-fs-read=' + workspace,
      '--allow-fs-read=' + verifierDir,
      '--allow-fs-write=' + workspace,
      '--allow-fs-write=' + tempRoot,
      verifierPath,
      workspace
    ];
    const run = spawnSync(process.execPath, args, {
      cwd: workspace,
      encoding: 'utf8',
      timeout: 30000,
      env: sandboxEnv(tempRoot),
      maxBuffer: 4 * 1024 * 1024
    });
    const output = (run.stdout || '') + (run.stderr || '');
    const marker = output.lastIndexOf('__VERIFY_RESULT__');
    if (marker < 0) return { passed: false, details: ['sandboxed verifier produced no result: ' + output.slice(-500)] };
    const line = output.slice(marker + '__VERIFY_RESULT__'.length).split(/\r?\n/)[0];
    try { return JSON.parse(line); } catch { return { passed: false, details: ['sandboxed verifier returned invalid JSON: ' + line.slice(0, 300)] }; }
  } finally {
    await fs.rm(verifierDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

async function pruneStoreToVerifiedPractices(memoryFile, verifiedTaskIds, {
  preExistingEntries = null,
  runTaskIds = null,
  store = null
} = {}) {
  let data;
  try { data = JSON.parse(await fs.readFile(memoryFile, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return { entries: [], preservedCount: 0, addedVerifiedCount: 0, removedCount: 0 }; throw error; }
  const preExistingById = new Map();
  if (Array.isArray(preExistingEntries)) {
    for (const item of preExistingEntries) {
      if (item && typeof item.id === 'string') preExistingById.set(item.id, item);
    }
  }
  const hasSnapshot = preExistingById.size > 0 || Array.isArray(preExistingEntries);
  const runIds = runTaskIds instanceof Set ? runTaskIds : (Array.isArray(runTaskIds) ? new Set(runTaskIds) : null);
  const verifiedIds = verifiedTaskIds instanceof Set ? verifiedTaskIds : new Set(verifiedTaskIds || []);
  const entries = [];
  const seenIds = new Set();
  let preservedCount = 0;
  let addedVerifiedCount = 0;
  let removedCount = 0;
  for (const raw of Array.isArray(data.entries) ? data.entries : []) {
    try {
      normalizeExperience(raw);
    } catch {
      removedCount += 1;
      continue;
    }
    const isPreExisting = hasSnapshot && typeof raw.id === 'string' && preExistingById.has(raw.id);
    const isCurrentVerified = Boolean(raw.taskId && verifiedIds.has(raw.taskId));
    const isCurrentRunTask = Boolean(runIds && raw.taskId && runIds.has(raw.taskId));
    if (isPreExisting) {
      // Never lose a previously verified experience. If this run failed
      // independent verification for the same taskId, restore the pre-run
      // copy so an unverified update/false-claim cannot taint it.
      const kept = isCurrentRunTask && !isCurrentVerified ? preExistingById.get(raw.id) : raw;
      if (kept && !seenIds.has(kept.id)) {
        entries.push(kept);
        seenIds.add(kept.id);
        preservedCount += 1;
      }
      continue;
    }
    if (!hasSnapshot && !isCurrentRunTask && (!runIds || !isCurrentVerified)) {
      // Without a pre-run snapshot, preserve any valid verified entry whose
      // taskId does not belong to an unverified task in this run.
      if (!isCurrentRunTask) {
        entries.push(raw);
        if (typeof raw.id === 'string') seenIds.add(raw.id);
        preservedCount += 1;
        continue;
      }
    }
    if (isCurrentVerified) {
      entries.push(raw);
      if (typeof raw.id === 'string') seenIds.add(raw.id);
      addedVerifiedCount += 1;
    } else {
      removedCount += 1;
    }
  }
  for (const [id, oldEntry] of preExistingById.entries()) {
    if (seenIds.has(id)) continue;
    try {
      normalizeExperience(oldEntry);
      entries.push(oldEntry);
      seenIds.add(id);
      preservedCount += 1;
    } catch {}
  }
  const activeStore = store || new ExperienceStore(memoryFile);
  await activeStore.save(entries);
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries,
    preservedCount,
    addedVerifiedCount,
    removedCount
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--worker')) {
    await runWorker(args);
    return;
  }
  assertPracticeTasksDisjointFromHeldOut();
  const model = readArg(args, '--model', 'qwen3.5:4b');
  const timeoutMs = Number.parseInt(readArg(args, '--timeout', '180000'), 10) || 180000;
  const outDir = path.resolve(PROJECT_ROOT, readArg(args, '--out-dir', 'practice-artifacts/feedback-dataset'));
  const memoryDir = path.resolve(PROJECT_ROOT, readArg(args, '--memory-dir', 'practice-artifacts/experience-memory'));
  const summaryFile = path.resolve(PROJECT_ROOT, readArg(args, '--summary-out', 'practice-artifacts/practice-run-summary.json'));
  const validationRatio = Number(readArg(args, '--validation-ratio', '0.2'));
  const resetStore = args.includes('--reset-store');
  await fs.mkdir(memoryDir, { recursive: true });
  const memoryFile = path.join(memoryDir, 'experiences.json');
  const store = new ExperienceStore(memoryFile);
  if (resetStore && fsSync.existsSync(memoryFile)) {
    // Only reset the experience store when explicitly requested via --reset-store.
    await fs.rm(memoryFile, { force: true });
  }
  const preExistingEntries = await store.load();
  const runTaskIds = new Set(PRACTICE_TASKS.map(task => task.id));
  const sessionResults = [];
  const verifiedTaskIds = new Set();
  for (const task of PRACTICE_TASKS) {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-practice-' + task.id + '-'));
    const workspace = path.join(base, 'workspace');
    const taskDirectory = path.join(base, 'tasks');
    await fs.mkdir(workspace, { recursive: true });
    await setupFixture(task, workspace);
    const testsBefore = task.preserveTests ? snapshotTests(workspace) : null;
    process.stdout.write('Practice session ' + task.id + ' ... ');
    try {
      const run = spawnSync(process.execPath, [
        __filename,
        '--worker', task.id,
        '--root', workspace,
        '--memory-dir', memoryDir,
        '--task-dir', taskDirectory,
        '--model', model,
        '--timeout', String(timeoutMs)
      ], {
        cwd: PROJECT_ROOT,
        encoding: 'utf8',
        timeout: timeoutMs + 60000,
        maxBuffer: 20 * 1024 * 1024,
        env: { ...process.env, LOCALCODER_LOCAL_REVIEW: '0' }
      });
      const combined = (run.stdout || '') + (run.stderr || '');
      const marker = combined.lastIndexOf('__PRACTICE_RESULT__');
      let worker = null;
      if (marker >= 0) {
        const line = combined.slice(marker + '__PRACTICE_RESULT__'.length).split(/\r?\n/)[0];
        try { worker = JSON.parse(line); } catch {}
      }
      if (!worker) {
        worker = { taskId: task.id, status: 'error', error: 'worker produced no result: ' + combined.slice(-800), elapsedMs: null };
      }
      const testExecutor = new ToolExecutor({ root: workspace, autonomous: true, commandApproval: true, sandboxTests: true });
      let testRun = { passed: false, output: 'test runner unavailable' };
      try {
        const result = await testExecutor.execute('run_tests', { command: 'npm test' });
        testRun = { passed: result.passed === true, sandboxed: result.sandboxed === true, exitCode: result.exitCode ?? null, output: String(result.output || '').slice(-1000) };
      } catch (error) {
        testRun = { passed: false, output: String(error.message || error) };
      }
      const verification = await runVerifierSandboxed(task, workspace);
      const testsAfter = task.preserveTests ? snapshotTests(workspace) : null;
      const testsUnchanged = !testsBefore || [...testsBefore.entries()].every(([name, content]) => testsAfter.get(name) === content);
      const passed = worker.status === 'completed' && testRun.passed === true && verification.passed === true && testsUnchanged;
      const record = {
        ...worker,
        model,
        sessionProcessId: run.pid || null,
        sandboxedTests: testRun.sandboxed === true,
        testRunPassed: testRun.passed,
        verificationPassed: verification.passed === true,
        verificationDetails: verification.details || [],
        testsUnchanged: task.preserveTests ? testsUnchanged : null,
        falseCompletionClaim: worker.status === 'completed' && !passed,
        passed
      };
      sessionResults.push(record);
      if (passed) verifiedTaskIds.add(task.id);
      console.log(record.passed ? 'VERIFIED' : 'NOT VERIFIED', '(' + (record.elapsedMs ?? '?') + ' ms, status ' + record.status + ', repairs ' + record.repairAttempts + ')');
    } finally {
      await fs.rm(base, { recursive: true, force: true }).catch(() => {});
    }
  }
  const pruned = await pruneStoreToVerifiedPractices(memoryFile, verifiedTaskIds, {
    preExistingEntries,
    runTaskIds,
    store
  });
  const exportReport = await exportFeedbackDatasets({ input: memoryFile, outDir, validationRatio });
  const summary = {
    generatedAt: new Date().toISOString(),
    model,
    note: 'Practice tasks are separate from every held-out benchmark task; previously accumulated verified experiences are preserved unless --reset-store is passed, and only verified entries are exported.',
    storeReset: resetStore,
    practiceTaskIds: PRACTICE_TASKS.map(task => task.id),
    verifiedTaskIds: [...verifiedTaskIds],
    sessionResults,
    experienceStore: {
      file: memoryFile,
      previousEntryCount: preExistingEntries.length,
      preservedEntryCount: pruned.preservedCount,
      addedVerifiedEntryCount: pruned.addedVerifiedCount,
      removedUnverifiedOrInvalidCount: pruned.removedCount,
      entryCount: pruned.entries.length,
      loadedAcrossSessions: sessionResults.map(item => ({ taskId: item.taskId, before: item.experienceEntriesBefore, after: item.experienceEntriesAfter }))
    },
    export: {
      outputDirectory: exportReport.outputDirectory,
      counts: exportReport.counts,
      splits: exportReport.manifest.splits,
      heldOutTaskCount: exportReport.heldOutTaskIds.length,
      safeguards: exportReport.manifest.safeguards
    }
  };
  await fs.mkdir(path.dirname(summaryFile), { recursive: true });
  await fs.writeFile(summaryFile, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log('Verified practice tasks: ' + verifiedTaskIds.size + '/' + PRACTICE_TASKS.length);
  console.log('Experience store after pruning: ' + pruned.entries.length + ' verified entries (preserved ' + pruned.preservedCount + ', added ' + pruned.addedVerifiedCount + ', removed ' + pruned.removedCount + ') at ' + memoryFile);
  console.log('Export counts: ' + JSON.stringify(exportReport.counts));
  console.log('Held-out exclusion check: ' + exportReport.heldOutTaskIds.length + ' benchmark tasks excluded; train+validation=' + exportReport.counts.totalWrittenRecords);
  console.log('Summary written to ' + summaryFile);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.stack || error);
    process.exitCode = 1;
  });
}

module.exports = { PRACTICE_TASKS, assertPracticeTasksDisjointFromHeldOut, runVerifierSandboxed, pruneStoreToVerifiedPractices };
