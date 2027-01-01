const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {AgentOrchestrator}=require('../src/agent/orchestrator');
const {ToolExecutor}=require('../src/agent/tool-executor');
test('missing build folder goes directly to proposal while existing and restricted paths keep discovery',async t=>{
  const root=fs.mkdtempSync(path.resolve('.build-check-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const request="Build a complete, functional task management web application inside projects/task-manager/. Requirements: - Professional dark-themed interface. - Create, edit, delete and complete tasks. - Task priorities, deadlines and categories. - Search, sorting and filtering. - Persistent data storage. - Separate HTML, CSS and JavaScript files. - Responsive layout. - Functional automated tests. Plan the architecture before writing code. Implement the application, execute the tests, investigate failures and repair them independently. If an approach fails, try an alternative approach. Verify every requirement before claiming completion. Do not modify LocalCoder's own source code, weaken tests or bypass permissions. Provide a final report describing what you built, actual test results, problems encountered and anything that remains unfinished.";
  async function menu(originalRequest,denied=false) {
    const executor=new ToolExecutor({root});
    if(denied)executor.resolvePath=async()=>{throw Object.assign(Error('denied'),{code:'EACCES'})};
    let names;
    const model={async respond({tools}){names=tools.map(t=>t.name);return {type:'final',summary:'No action',acceptanceEvidence:[]}}};
    await new AgentOrchestrator({executor,model,maxIterations:1}).run({originalRequest,canonicalObjective:originalRequest,acceptanceCriteria:[{id:'a',description:'build',verification:'inspect'}],constraints:[],exclusions:[],requirements:[]});
    return names;
  }
  assert.deepEqual(await menu(request),['propose_changes']);
  assert.equal(fs.existsSync(path.join(root,'projects')),false);
  assert.ok((await menu(request,true)).includes('list_files'));
  assert.ok(!(await menu(request+' Read only.')).includes('propose_changes'));
  fs.mkdirSync(path.join(root,'projects/task-manager'),{recursive:true});
  assert.ok((await menu(request)).includes('list_files'));
});