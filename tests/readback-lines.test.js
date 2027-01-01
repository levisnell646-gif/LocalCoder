const test=require('node:test'),assert=require('node:assert/strict');
const {buildAutonomousAcceptanceEvidence:build}=require('../src/agent/agent-runtime');
const {verifyAcceptanceEvidence:verify}=require('../src/agent/orchestrator');
function run(contents,passed=true,path='receipt.txt',verified=true){
 const objective={originalRequest:'Create receipt.txt.',acceptanceCriteria:[{id:'R',description:'The file receipt.txt exists and contains exactly one line.'}]};
 const obs=contents.map(content=>({type:'tool_result',tool:'read_back_after_apply',result:{path,content,verified}}));
 const checks=[{command:'npm test',passed}];
 return verify(objective,build(objective,obs,checks),checks,obs).complete;
}
test('single-line output supports zero, LF and CRLF',()=>{
 for(const text of ['0','ok\n','ok\r\n'])assert.equal(run([text]),true);
});
test('no stale, extra, absent or wrong-file evidence',()=>{
 for(const text of ['','\n','A\n\n','A\nB','A\rB'])assert.equal(run(['ok',text]),false);
 assert.equal(run(['ok'],true,'receipt.txt',false),false);
 assert.equal(run(['ok'],false),false);
 assert.equal(run(['ok'],true,'other.txt'),false);
});