const test=require('node:test'),assert=require('node:assert/strict');
const {buildAutonomousAcceptanceEvidence:build}=require('../src/agent/agent-runtime');
test('specific applied-file claim requires audited, changed and verified readback',()=>{
 const objective={originalRequest:'Update price.js',acceptanceCriteria:[{id:'A',description:'The change is applied to price.js.'}]};
 const evidence=(content,verified,appliedPaths)=>build(objective,[
 {type:'tool_result',tool:'read_file',result:{path:'price.js',content:'before'}},
 {type:'tool_result',tool:'read_back_after_apply',result:{path:'price.js',content,verified}},
 {type:'tool_result',tool:'file_write_audit',result:{appliedPaths}}
 ],[{command:'npm test',passed:true}]);
 assert.equal(evidence('after',true,['price.js']).length,1);
 assert.equal(evidence('before',true,['price.js']).length,0);
 assert.equal(evidence('after',false,['price.js']).length,0);
 assert.equal(evidence('after',true,['other/price.js']).length,0);
});