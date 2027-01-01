const test=require('node:test'),assert=require('node:assert/strict'),{testConflictHint:h}=require('../src/agent/test-conflict');
const oracle={command:'requirement_oracle:x',passed:true},fail={command:'npm test',passed:false};
test('test conflict requires independent passing evidence',()=>{assert.equal(h([fail],true),'');assert.equal(h([{...oracle,passed:false},fail],true),'');assert.equal(h([oracle],true),'');assert.match(h([oracle,fail],true),/not proof/);assert.match(h([oracle,fail],false),/do not edit/);});
