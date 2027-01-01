'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  compactConversation,
  compactToolResult,
  dedupeSystemMessages,
  EVIDENCE_PRIORITY
} = require('../src/agent/context-manager');

function jsonMessage(role, value) {
  return { role, content: JSON.stringify(value) };
}

test('context budgeting prioritizes requirements, implementation, dependencies, failures, and verified solutions while deduplicating', () => {
  const objective = {
    originalRequest: 'Fix the parser and keep all existing behavior.',
    canonicalObjective: 'Fix the parser.',
    requirements: ['Preserve original requirements', 'Keep all tests passing', 'Do not access files outside workspace'],
    constraints: ['No new dependencies', 'Tests must stay unchanged'],
    exclusions: ['No cloud calls'],
    acceptanceCriteria: [{ id: 'AC-1', description: 'Parser returns expected values.', verification: 'Run npm test.' }]
  };
  const systemPrompt = { role: 'system', content: 'SYSTEM: preserve constraints and cite evidence.' };
  const messages = [
    systemPrompt,
    { role: 'system', content: 'SYSTEM: preserve constraints and cite evidence.' },
    jsonMessage('user', { originalRequest: objective.originalRequest }),
    jsonMessage('assistant', { type: 'tool_call', tool: 'read_file', arguments: { path: 'src/parser.js' } }),
    jsonMessage('user', { toolResult: { tool: 'read_file', result: { path: 'src/parser.js', content: 'OLD_IMPLEMENTATION_MARKER\nexport const value = 1;' } } }),
    jsonMessage('assistant', { type: 'tool_call', tool: 'read_file', arguments: { path: 'src/parser.js' } }),
    jsonMessage('user', { toolResult: { tool: 'read_file', result: { path: 'src/parser.js', content: 'NEW_IMPLEMENTATION_MARKER\nexport const value = 2;' } } }),
    jsonMessage('assistant', { type: 'tool_call', tool: 'search_files', arguments: { query: 'parse' } }),
    jsonMessage('user', { toolResult: { tool: 'search_files', result: { query: 'parse', filesScanned: 4, matches: [{ path: 'src/parser.js', line: 1, text: 'export function parse() {}' }] } } }),
    jsonMessage('assistant', { type: 'tool_call', tool: 'run_tests', arguments: { command: 'npm test' } }),
    jsonMessage('user', { toolResult: { tool: 'run_tests', result: { command: 'npm test', passed: false, exitCode: 1, output: 'PASS noise\n'.repeat(400) + 'FAIL parse.test.js\nAssertionError: expected 2 but got 1 at src/parser.js:4\n' + 'PASS trailing noise\n'.repeat(400) } } }),
    jsonMessage('assistant', { type: 'tool_call', tool: 'run_tests', arguments: { command: 'npm run check' } }),
    jsonMessage('user', { toolResult: { tool: 'run_tests', result: { command: 'npm run check', passed: true, exitCode: 0, output: 'PASS irrelevant noisy passing output\n'.repeat(500) } } }),
    jsonMessage('assistant', { type: 'tool_call', tool: 'search_memory', arguments: { query: 'parser' } }),
    jsonMessage('user', { toolResult: { tool: 'search_memory', result: [{ id: 'm1', kind: 'solution', text: 'Verified parser fix: clamp the index before slicing.' }] } }),
    jsonMessage('assistant', { type: 'tool_call', tool: 'git_status', arguments: {} }),
    jsonMessage('user', { toolResult: { tool: 'git_status', result: { branch: 'main', clean: false } } }),
    { role: 'assistant', content: 'Still investigating the parser failure with the latest evidence.' }
  ];

  const verifiedExperiences = [{
    category: 'debugging',
    failureSignature: 'assertion-mismatch parse.test.js',
    rootCause: 'Parser sliced one character past the end.',
    correction: { summary: 'Clamp the slice end to string length.', method: 'contract', paths: ['src/parser.js'] },
    failedApproaches: [{ approach: 'Ignore the failing test.' }],
    confidence: 0.82
  }];

  const result = compactConversation(messages, {
    objective,
    plan: [{ id: 'STEP-1', title: 'Fix parser', status: 'in_progress', requirementIds: ['AC-1'] }],
    testResults: [{ command: 'npm test', passed: false, exitCode: 1, output: 'noise\n'.repeat(500) + 'AssertionError: expected 2 but got 1\n' + 'tail\n'.repeat(500) }],
    verifiedExperiences,
    maxChars: 9_000,
    keepRecentMessages: 6
  });
  assert.equal(result.compacted, true);
  assert.equal(result.removedSystemDuplicates, 1);
  assert.ok(result.removedDuplicates >= 1);
  assert.ok(result.afterChars <= 9_000);
  assert.deepEqual(result.messages[0], systemPrompt);
  assert.equal(result.messages.filter(message => message.role === 'system').length, 1);
  const continuity = result.messages.map(message => {
    if (message.role !== 'user') return null;
    try { return JSON.parse(message.content); } catch { return null; }
  }).find(value => value?.contextCompactionVersion === 1);
  assert.ok(continuity);
  // Original requirements and constraints always survive.
  assert.equal(continuity.objective.originalRequest, objective.originalRequest);
  assert.deepEqual(continuity.objective.requirements, objective.requirements);
  assert.deepEqual(continuity.objective.constraints, objective.constraints);
  assert.deepEqual(continuity.objective.acceptanceCriteria, objective.acceptanceCriteria);
  // Failure diagnostics survive even at the start/middle of huge logs.
  assert.ok(continuity.latestTestResults[0].output.includes('AssertionError: expected 2 but got 1'));
  // Verified prior solutions are carried explicitly.
  assert.equal(continuity.verifiedExperiences[0].correction.summary, 'Clamp the slice end to string length.');
  // Current implementation is retained and stale duplicate file reads are removed.
  const reads = continuity.evidence.filter(item => item.tool === 'read_file' && item.result?.path === 'src/parser.js');
  assert.equal(reads.length, 1);
  assert.match(reads[0].result.excerpt, /NEW_IMPLEMENTATION_MARKER/);
  assert.doesNotMatch(JSON.stringify(continuity.evidence), /OLD_IMPLEMENTATION_MARKER/);
  // Higher-value implementation/dependency/failure/prior-solution evidence is present.
  assert.ok(continuity.evidence.some(item => item.tool === 'search_files'));
  assert.ok(continuity.evidence.some(item => item.kind === 'tool_result' && item.tool === 'run_tests' && item.result.passed === false));
  assert.ok(continuity.evidence.some(item => item.tool === 'search_memory'));
});

test('failure output compaction retains diagnostics while passing terminal output is bounded', () => {
  const failingLog = 'passing line\n'.repeat(8_000) + 'FAIL parser.test.js\nAssertionError [ERR_ASSERTION]: expected 2, got 1\nat src/parser.js:12:7\n' + 'passing tail\n'.repeat(8_000);
  const failing = compactToolResult('run_tests', { command: 'npm test', passed: false, exitCode: 1, output: failingLog });
  assert.match(failing.output, /parser\.test\.js/);
  assert.match(failing.output, /AssertionError/);
  assert.match(failing.output, /src\/parser\.js:12/);
  assert.ok(failing.output.length <= 2_500);
  const passing = compactToolResult('run_tests', { command: 'npm test', passed: true, exitCode: 0, output: 'PASS noise line\n'.repeat(5_000) });
  assert.ok(passing.output.length < 700);
  assert.match(passing.output, /passing output truncated/);
});

test('system message deduplication removes only duplicate system messages', () => {
  const deduped = dedupeSystemMessages([
    { role: 'system', content: 'A' },
    { role: 'system', content: 'A' },
    { role: 'user', content: 'A' },
    { role: 'system', content: 'B' }
  ]);
  assert.equal(deduped.removed, 1);
  assert.equal(deduped.messages.length, 3);
  assert.ok(EVIDENCE_PRIORITY.current_implementation > EVIDENCE_PRIORITY.dependency);
  assert.ok(EVIDENCE_PRIORITY.dependency > EVIDENCE_PRIORITY.failure_evidence);
  assert.ok(EVIDENCE_PRIORITY.failure_evidence > EVIDENCE_PRIORITY.verified_prior_solution);
  assert.ok(EVIDENCE_PRIORITY.verified_prior_solution > EVIDENCE_PRIORITY.recent_action);
});
