const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAutonomousAcceptanceEvidence } = require('../src/agent/agent-runtime');
const objective = { originalRequest: 'Create box.js exporting a Box class. Add box.test.js.', acceptanceCriteria: [{
  id: 'AC-FEATURE-IMPLEMENTED',
  description: 'The requested feature is implemented in the appropriate source file(s). Files mentioned: box.js, box.test.js. Symbols involved: Box.',
  verification: 'Read the implementation files and confirm the requested functions/classes exist.'
}] };
const applied = (path, content) => ({type:'tool_result', tool:'read_back_after_apply', result:{verified:true,path,content}});
const source = applied('box.js','class Box { value() { return 1; } }');
const spec = applied('box.test.js','assert.equal(new Box().value(), 1);');
const evidence = (...items) => buildAutonomousAcceptanceEvidence(objective,items,[{command:'npm test',passed:true,output:'ℹ tests 1'}]).find(e=>e.status==='passed');
test('mixed file metadata cites the implementation',()=>{
  assert.equal(evidence(spec,source)?.evidence,source.result.content);
});
test('a test alone cannot prove the implementation',()=>{
  assert.equal(evidence(spec),undefined);
});
test('test edits cannot substitute for unchanged source',()=>{
  assert.equal(evidence({...source,tool:'read_file'},source,spec),undefined);
});

test('an explicit test-file change can cite its own assertion',()=>{
  const task = {...objective, acceptanceCriteria:[{id:'AC-TEST-FILE',description:'The change is applied to box.test.js.'}]};
  const result = buildAutonomousAcceptanceEvidence(task,[source,spec],[{command:'npm test',passed:true}]);
  assert.equal(result[0]?.evidence,spec.result.content);
});
