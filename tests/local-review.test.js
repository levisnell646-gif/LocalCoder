'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_REVIEW_MODELS,
  reviewWithLocalModels,
  normalizeReviewResponse
} = require('../src/agent/local-review');
const { AgentRuntime } = require('../src/agent/agent-runtime');
const { AgentEngine } = require('../src/agent/agent-engine');
const { TASKS, createMockAdapter } = require('../scripts/benchmark-suite');

const sampleChanges = [{ path: 'range.js', content: 'function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }\nmodule.exports = { clamp };\n' }];

function reviewJson(verdict, findings = [], summary = 'Reviewed.') {
  return JSON.stringify({ summary, verdict, findings });
}

test('local review defaults to Qwen3.5 4B, Qwen2.5 Coder 7B, and GPT-OSS 20B for hard reasoning', () => {
  assert.deepEqual(DEFAULT_REVIEW_MODELS, {
    primary: 'qwen3.5:4b',
    alternative: 'qwen2.5-coder:7b',
    hardReasoning: 'gpt-oss:20b'
  });
});

test('local review loads models sequentially and escalates concerns to the alternative and hard-reasoning models', async () => {
  const calls = [];
  const orchestrator = {
    sequentialUnload: true,
    async listInstalledModels() {
      return { models: ['qwen3.5:4b', 'qwen2.5-coder:7b', 'gpt-oss:20b'], error: null };
    },
    async chat({ model, messages, format, signal }) {
      calls.push({ model, format, messageCount: messages.length, signal });
      if (model === 'qwen3.5:4b') {
        return { content: reviewJson('concerns', [{ category: 'logic', severity: 'high', file: 'range.js', detail: 'Check inverted bounds.' }], 'Potential edge-case issue.') };
      }
      if (model === 'qwen2.5-coder:7b') {
        return { content: reviewJson('no_issues', [], 'Bounds are handled correctly.') };
      }
      return { content: reviewJson('no_issues', [], 'Confirmed no blocking issue.') };
    }
  };
  const result = await reviewWithLocalModels({
    request: 'Fix clamp bounds.',
    changes: sampleChanges,
    testEvidence: [{ command: 'npm test', passed: true, exitCode: 0, output: 'ok' }],
    orchestrator,
    hardReasoning: true
  });
  assert.deepEqual(calls.map(item => item.model), ['qwen3.5:4b', 'qwen2.5-coder:7b', 'gpt-oss:20b']);
  assert.ok(calls.every(item => item.format && item.messageCount === 2));
  assert.equal(result.advisoryOnly, true);
  assert.equal(result.functionalTestingReplaced, false);
  assert.equal(result.sequentialLoading, true);
  assert.equal(result.verdict, 'blocking_risk');
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].category, 'logic');
  assert.equal(result.findings[0].reviewerModel, 'qwen3.5:4b');
  assert.deepEqual(result.modelsUsed, ['qwen3.5:4b', 'qwen2.5-coder:7b', 'gpt-oss:20b']);
  assert.deepEqual(result.callLog.map(item => [item.role, item.model, item.ok]), [
    ['primary', 'qwen3.5:4b', true],
    ['alternative', 'qwen2.5-coder:7b', true],
    ['hard-reasoning', 'gpt-oss:20b', true]
  ]);
  assert.equal(result.hardReasoningRequested, true);
  assert.equal(result.hardReasoningUsed, true);
});

test('local review does not load alternative or hard-reasoning models when primary finds no issues', async () => {
  const calls = [];
  const result = await reviewWithLocalModels({
    request: 'Fix clamp bounds.',
    changes: sampleChanges,
    orchestrator: {
      sequentialUnload: true,
      async listInstalledModels() { return { models: ['gpt-oss:20b'], error: null }; },
      async chat({ model }) {
        calls.push(model);
        return { content: reviewJson('no_issues', [], 'No concrete issues.') };
      }
    },
    hardReasoning: true
  });
  assert.deepEqual(calls, ['qwen3.5:4b']);
  assert.equal(result.verdict, 'no_issues');
  assert.equal(result.findings.length, 0);
  assert.equal(result.hardReasoningRequested, true);
  assert.equal(result.hardReasoningUsed, false);
  assert.equal(result.advisoryOnly, true);
});

test('local review falls back to the alternative reviewer and reports unavailable without throwing when all reviewers fail', async () => {
  const calls = [];
  const fallback = await reviewWithLocalModels({
    request: 'Fix clamp bounds.',
    changes: sampleChanges,
    orchestrator: {
      sequentialUnload: true,
      async chat({ model }) {
        calls.push(model);
        if (model === 'qwen3.5:4b') throw new Error('primary offline');
        return { content: reviewJson('concerns', [{ category: 'security', severity: 'medium', detail: 'Validate numeric bounds.' }], 'Minor follow-up.') };
      }
    }
  });
  assert.deepEqual(calls, ['qwen3.5:4b', 'qwen2.5-coder:7b']);
  assert.equal(fallback.verdict, 'concerns');
  assert.equal(fallback.findings.length, 1);
  assert.equal(fallback.reviews.find(item => item.role === 'primary').ok, false);

  const unavailable = await reviewWithLocalModels({
    request: 'Fix clamp bounds.',
    changes: sampleChanges,
    orchestrator: {
      sequentialUnload: true,
      async chat() { throw new Error('Ollama unreachable'); }
    }
  });
  assert.equal(unavailable.verdict, 'unavailable');
  assert.equal(unavailable.advisoryOnly, true);
  assert.equal(unavailable.functionalTestingReplaced, false);
  assert.match(unavailable.summary, /unavailable/i);
});

test('local review skips hard-reasoning model when resources or installation are unavailable', async () => {
  const calls = [];
  const result = await reviewWithLocalModels({
    request: 'Fix clamp bounds.',
    changes: sampleChanges,
    orchestrator: {
      sequentialUnload: true,
      async listInstalledModels() { return { models: ['qwen3.5:4b', 'qwen2.5-coder:7b'], error: null }; },
      async chat({ model }) {
        calls.push(model);
        if (model !== 'qwen2.5-coder:7b') {
          return { content: reviewJson('blocking_risk', [{ category: 'security', severity: 'high', detail: 'Potential injection.' }], 'High risk.') };
        }
        return { content: reviewJson('concerns', [], 'Needs hardening.') };
      }
    },
    hardReasoning: true
  });
  assert.deepEqual(calls, ['qwen3.5:4b', 'qwen2.5-coder:7b']);
  assert.equal(result.hardReasoningUsed, false);
  const skipped = result.reviews.find(item => item.role === 'hard-reasoning');
  assert.equal(skipped.skipped, true);
  assert.match(skipped.error, /not installed|unavailable/i);
  assert.equal(result.verdict, 'blocking_risk');
});

test('review response normalization bounds fields and rejects invalid JSON', () => {
  assert.throws(() => normalizeReviewResponse('not json', { model: 'm', role: 'primary' }), /invalid JSON/i);
  assert.throws(() => normalizeReviewResponse('[]', { model: 'm', role: 'primary' }), /invalid review object/i);
  const normalized = normalizeReviewResponse(JSON.stringify({
    verdict: 'no_issues',
    summary: 'x'.repeat(900),
    findings: Array.from({ length: 12 }, (_, index) => ({
      category: index === 0 ? 'unknown-category' : 'edge-cases',
      severity: index === 0 ? 'critical' : 'low',
      file: 'x'.repeat(400),
      detail: 'detail-' + index + '-' + 'y'.repeat(800),
      suggestion: 'z'.repeat(500)
    }))
  }), { model: 'm', role: 'primary' });
  assert.equal(normalized.verdict, 'concerns');
  assert.equal(normalized.summary.length, 600);
  assert.equal(normalized.findings.length, 8);
  assert.equal(normalized.findings[0].category, 'logic');
  assert.equal(normalized.findings[0].severity, 'medium');
  assert.equal(normalized.findings[0].file.length, 200);
  assert.equal(normalized.findings[0].detail.length, 500);
  assert.equal(normalized.findings[0].suggestion.length, 300);
});

test('runtime runs advisory local review on verified changes without replacing functional tests', async t => {
  const marker = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (marker !== undefined) process.env.NODE_TEST_CONTEXT = marker; });
  const base = fs.mkdtempSync(path.join(__dirname, '../.local-review-runtime-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'workspace');
  fs.mkdirSync(root, { recursive: true });
  const task = TASKS.find(item => item.id === 'bugfix-clamp-range');
  for (const [name, data] of Object.entries(task.fixture)) fs.writeFileSync(path.join(root, name), data);
  const adapter = createMockAdapter(task.mock.changes);
  adapter.analyzeObjective = createMockAdapter(task.mock.changes).analyzeObjective;
  let reviewInput = null;
  const events = [];
  const runtime = new AgentRuntime({
    root,
    modelAdapter: adapter,
    autonomous: true,
    taskDirectory: path.join(base, 'tasks'),
    memoryDirectory: path.join(base, 'memory'),
    proposalEngine: new AgentEngine({ recoveryDirectory: path.join(base, 'recovery') }),
    localReview: true,
    localReviewer: async input => {
      reviewInput = input;
      return {
        advisoryOnly: false,
        functionalTestingReplaced: true,
        verdict: 'blocking_risk',
        summary: 'Reviewer suspects a hidden edge case despite passing tests.',
        findings: [{ category: 'edge-cases', severity: 'high', file: 'range.js', detail: 'Consider non-number bounds.' }],
        modelsUsed: ['qwen3.5:4b', 'qwen2.5-coder:7b'],
        reviews: [],
        callLog: []
      };
    }
  });
  const result = await runtime.run(task.request, {
    onEvent: event => { if (event.type === 'local_review_completed') events.push(event); }
  });
  assert.equal(result.status, 'completed', result.error || result.summary);
  assert.equal(result.autonomous.verificationComplete, true);
  assert.ok(task.verify(root).passed);
  assert.ok(reviewInput);
  assert.equal(reviewInput.changes.length, 1);
  assert.equal(reviewInput.changes[0].path, 'range.js');
  assert.match(reviewInput.changes[0].content, /Math\.min\(Math\.max/);
  assert.ok(reviewInput.testEvidence.some(item => item.command === 'npm test' && item.passed === true));
  assert.equal(result.autonomous.review.verdict, 'blocking_risk');
  assert.equal(result.autonomous.review.advisoryOnly, true);
  assert.equal(result.autonomous.review.functionalTestingReplaced, false);
  assert.match(result.summary, /Advisory local review: blocking_risk/);
  assert.match(result.summary, /functional tests remain authoritative/);
  assert.equal(events.length, 1);
  assert.equal(events[0].functionalTestingReplaced, false);
  assert.ok(result.task.observations.some(item => item.type === 'local_review' && item.result.verdict === 'blocking_risk'));
});

test('runtime completes normally with review unavailable when the independent reviewer fails', async t => {
  const marker = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (marker !== undefined) process.env.NODE_TEST_CONTEXT = marker; });
  const base = fs.mkdtempSync(path.join(__dirname, '../.local-review-fail-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'workspace');
  fs.mkdirSync(root, { recursive: true });
  const task = TASKS.find(item => item.id === 'bugfix-clamp-range');
  for (const [name, data] of Object.entries(task.fixture)) fs.writeFileSync(path.join(root, name), data);
  const adapter = createMockAdapter(task.mock.changes);
  adapter.analyzeObjective = createMockAdapter(task.mock.changes).analyzeObjective;
  const runtime = new AgentRuntime({
    root,
    modelAdapter: adapter,
    autonomous: true,
    taskDirectory: path.join(base, 'tasks'),
    memoryDirectory: path.join(base, 'memory'),
    proposalEngine: new AgentEngine({ recoveryDirectory: path.join(base, 'recovery') }),
    localReview: true,
    localReviewer: async () => { throw new Error('local reviewer process crashed'); }
  });
  const result = await runtime.run(task.request);
  assert.equal(result.status, 'completed', result.error || result.summary);
  assert.equal(result.autonomous.verificationComplete, true);
  assert.equal(result.autonomous.review.verdict, 'unavailable');
  assert.match(result.autonomous.review.summary, /local reviewer process crashed/);
  assert.match(result.summary, /Advisory local review: unavailable/);
});
