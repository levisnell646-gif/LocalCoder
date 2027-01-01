const test=require('node:test');
const assert=require('node:assert/strict');
const {verifyAcceptanceEvidence:verify}=require('../src/agent/orchestrator');
const goal=description=>({acceptanceCriteria:[{id:'a',description}]});
const claim=[{criterionId:'a',status:'passed',evidence:'old success'}];
const audit=(kind,summary)=>({type:'tool_result',tool:'read_only_'+kind+'_audit',result:{summary}});
const files=audit('file','No file modifications were made during this read-only task.');
const commands=audit('command','No command or test tools were executed during this read-only task.');
const both=goal('No file modifications and no commands.');
test('combined audit requires both observations',()=>{
 assert.equal(verify(both,[],[],[files]).complete,false);
 assert.equal(verify(both,[],[],[files,commands]).complete,true);
 assert.equal(verify(both,[],[],[files,audit('command','A command was executed.')]).complete,false);
});
test('stale command evidence cannot support completion',()=>{
 const old={command:'node --test',passed:true,stdout:'old success'};
 assert.equal(verify(goal('behavior'),claim,[old]).complete,true);
 assert.equal(verify(goal('behavior'),claim,[old,{...old,stdout:'changed output'}]).complete,false);
});
test('later audit violation overrides earlier positive audit',()=>{
 assert.equal(verify(goal('No file modifications'),[],[],[files,audit('file','Files changed')]).complete,false);
});
