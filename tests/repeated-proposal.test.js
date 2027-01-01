const test = require('node:test');
const assert = require('node:assert/strict');
const { repeatedCallSummary } = require('../src/agent/orchestrator');
test('blocked proposals keep paths without duplicating source or mutating history', () => {
  const changes = [{path:'a.js', content:'x'.repeat(4000)}, {path:'b.js', content:'y'.repeat(4000)}];
  const summary = repeatedCallSummary('propose_changes', {changes});
  assert.deepEqual(summary.paths, ['a.js','b.js']);
  assert.ok(JSON.stringify(summary).length < 100);
  assert.equal(changes[0].content.length, 4000);
});
test('blocked edits bound feedback and preserve ordinary tool arguments', () => {
  const edits = Array(30).fill({path:'p'.repeat(500)});
  const summary = repeatedCallSummary('propose_edits', {edits});
  assert.equal(summary.count, 30);
  assert.equal(summary.paths.length, 12);
  assert.equal(summary.paths[0].length, 180);
  assert.equal(repeatedCallSummary('read_file', edits), edits);
});
