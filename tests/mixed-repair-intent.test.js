const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs/promises'),path=require('node:path')
const {createObjectiveDraft,establishObjective,classifyRequestIntent}=require('../src/agent/objective-engine')
const {AgentOrchestrator,requestRequiresCodeProposal,createTaskToolPolicy}=require('../src/agent/orchestrator')
const {ToolExecutor}=require('../src/agent/tool-executor')
const request='Inspect the existing expense tracker at projects/expense-tracker/index.html. Identify all unfinished requirements, bugs, and missing functionality.\n\nAutomatically repair them, test the actual application functionality, and independently verify every requirement. Escalate to Qwen 9B when necessary.\n\nPreserve working functionality. Do not claim completion until all acceptance criteria pass. Report the verified results, model switches, repair attempts, and remaining problems.'
function objective(text, constraints=[]){
 return establishObjective(createObjectiveDraft(text),{canonicalObjective:text,requirements:['Repair identified issues'],constraints,exclusions:[],ambiguities:[],acceptanceCriteria:[{id:'AC1',description:'Repair the existing application.',verification:'Inspect the staged correction.'}]})
}
test('exact failed request requires a proposal despite model-generated blanket read-only constraints',()=>{
 const obj=objective(request,['Read-only','Do not modify files','Do not run tests'])
 assert.equal(requestRequiresCodeProposal(obj),true)
 assert.equal(createTaskToolPolicy(obj).explicitlyReadOnly,false)
 assert.equal(createTaskToolPolicy(obj).allowDependencyDiscovery,true)
 assert.equal(createTaskToolPolicy(obj).commandsForbidden,false)
 assert.equal(classifyRequestIntent('Inspect app.js and explain how to repair it.').requiresCodeProposal,false)
 assert.equal(classifyRequestIntent('Inspect app.js, do not repair it.').requiresCodeProposal,false)
 assert.equal(classifyRequestIntent('Report repair attempts and remaining problems.').requiresCodeProposal,false)
})
test('explicit user restrictions still win even with a repair verb',()=>{
 for(const text of [
  'Inspect and repair app.js. Do not modify anything.',
  'Inspect app.js and explain how to repair it without changing files.',
  'Read-only inspection of app.js. Do not inspect other files. Do not run tests.',
  'Inspect app.js. Repair the bugs in a suggestion only. No edits.'
 ]){
  const obj=objective(text)
  assert.equal(requestRequiresCodeProposal(obj),false,text)
  assert.equal(createTaskToolPolicy(obj).explicitlyReadOnly,true,text)
  assert.equal(createTaskToolPolicy(obj).allowDependencyDiscovery,false,text)
 }
 assert.equal(createTaskToolPolicy(objective('Inspect app.js and repair it. Do not run tests.')).commandsForbidden,true)
 assert.equal(requestRequiresCodeProposal(objective('Inspect and repair app.js. No changes to tests.')),true)
})
test('mixed inspection and repair can read linked JS after reading the named HTML and stage a real proposal',async t=>{
 const root=await fs.mkdtemp(path.join(process.cwd(),'backups','mixed-intent-test-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 await fs.mkdir(path.join(root,'projects','expense-tracker'),{recursive:true})
 const html='projects/expense-tracker/index.html',js='projects/expense-tracker/app.js'
 await fs.writeFile(path.join(root,html),'<script src="app.js"></script>')
 await fs.writeFile(path.join(root,js),'module.exports = (a,b) => a-b;')
 const decisions=[
  {type:'tool_call',tool:'read_file',arguments:{path:html}},
  {type:'tool_call',tool:'read_file',arguments:{path:js}},
  {type:'tool_call',tool:'propose_changes',arguments:{summary:'Correct the calculation',changes:[{path:js,content:'module.exports = (a,b) => a+b;'}]}},
  {type:'final',summary:'Correction staged.',acceptanceEvidence:[{criterionId:'AC1',status:'passed',evidence:'module.exports = (a,b) => a+b;'}]}
 ]
 const menus=[]
 const model={respond:async({tools,messages})=>{menus.push(tools.map(t=>t.name));assert.match(messages[0].content,/taskAuthorization/);return decisions.shift()}}
 const executor=new ToolExecutor({root,commandApproval:true})
 const result=await new AgentOrchestrator({model,executor}).run(objective(request))
 assert.ok(menus[1].includes('read_file'))
 assert.ok(menus[1].includes('propose_changes'))
 assert.ok(menus[1].includes('run_tests'))
 assert.equal(result.status,'awaiting_approval')
 assert.equal(path.normalize(result.proposal.changes[0].path),path.normalize(js))
 assert.equal(await fs.readFile(path.join(root,js),'utf8'),'module.exports = (a,b) => a-b;')
})

test('autonomous application respects explicit ban on executing tests',async t=>{
 const {AgentRuntime}=require('../src/agent/agent-runtime')
 const root=await fs.mkdtemp(path.join(process.cwd(),'backups','no-commands-test-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const content='module.exports = 31;'
 const objective={originalRequest:'Repair probe.js. Do not run tests or commands.',requirements:[],constraints:[],exclusions:[],
 acceptanceCriteria:[{id:'AC01',description:'The probe is calibrated.',verification:'Check calibration.'}]}
 const runtime=Object.assign(Object.create(AgentRuntime.prototype),{
  root,model:{respond:async()=>{}},detectTestCommands:async()=>{assert.fail('must not discover or execute test commands')},
  proposalEngine:{apply:async()=>{await fs.writeFile(path.join(root,'probe.js'),content);return {applied:['probe.js']}}},
  createExecutor:()=>({execute:async()=>{}}),recordComputedValueEvaluations:async()=>{}
 })
 const executor={proposal:{changes:[{path:'probe.js',content}]},execute:async(tool)=>{assert.notEqual(tool,'run_tests');return {}}}
 const result=await runtime.finishAutonomous({reviewProposal:{token:'fixture'}},objective,executor,{},new AbortController().signal)
 assert.match(result.autonomous.checksSkipped,/forbids running tests/)
 assert.equal(result.autonomous.verificationComplete,false)
})

test('evidence review carries the observed HTML entry point and verified linked repair',async t=>{
 const {AgentRuntime}=require('../src/agent/agent-runtime')
 const root=await fs.mkdtemp(path.join(process.cwd(),'backups','linked-review-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const content='module.exports = 31;'
 const obj={originalRequest:'Inspect index.html and repair the calculation.',requirements:[],constraints:[],exclusions:[],acceptanceCriteria:[{id:'AC1',description:'The probe is calibrated.',verification:'Check calibration trace.'}]}
 let reviewed=false
 t.mock.method(AgentOrchestrator.prototype,'run',async function(){
  reviewed=true
  assert.ok(this.reviewRecords.some(x=>x.tool==='read_file'&&x.result.path==='index.html'))
  assert.ok(this.reviewRecords.some(x=>x.tool==='read_back_after_apply'&&x.result.path==='app.js'))
  return {evidence:[{criterionId:'AC1',status:'passed',evidence:'calibration trace OK'}]}
 })
 const runtime=Object.assign(Object.create(AgentRuntime.prototype),{
  root,model:{respond:async()=>{}},detectTestCommands:async()=>({commands:['npm test']}),
  proposalEngine:{apply:async()=>{await fs.writeFile(path.join(root,'app.js'),content);return {applied:['app.js']}}},
  createExecutor:()=>({execute:async()=>{}}),recordComputedValueEvaluations:async()=>{}
 })
 const executor={proposal:{changes:[{path:'app.js',content}]},execute:async()=>({command:'npm test',passed:true,exitCode:0,output:'calibration trace OK'})}
 const result=await runtime.finishAutonomous({reviewProposal:{token:'fixture'},task:{observations:[{type:'tool_result',tool:'read_file',result:{path:'index.html',content:'<script src="app.js"></script>'}}]}},obj,executor,{},new AbortController().signal)
 assert.equal(reviewed,true)
 assert.equal(result.verification.complete,true)
})
