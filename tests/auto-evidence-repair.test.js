const test=require('node:test'),assert=require('node:assert/strict')
const {AgentOrchestrator}=require('../src/agent/orchestrator')
const {createObjectiveDraft,establishObjective}=require('../src/agent/objective-engine')
const {ToolExecutor}=require('../src/agent/tool-executor')
const adaptive=require('../src/agent/adaptive-search')
test('evidence-only failure escalates without inventing a search round',()=>{
  const s=adaptive.plan('fix typo',['qwen3.5:9b'])
  adaptive.escalate(s,10000);assert.equal(s.model,'qwen3.5:4b')
  adaptive.escalate(s,90000,'unverified acceptance criteria')
  assert.equal(s.model,'qwen3.5:9b')
  assert.equal(s.attempts,0)
  assert.equal(s.reason,'unverified acceptance criteria')
})
test('internal review accepts actual observed file rather than treating e.g. as a path',async()=>{
  const req='Provide acceptance evidence. Do not modify any file. Only read files and cite exact observed excerpts. Category labels (e.g., Food).'
  const criterion={id:'AC1',description:'Identify the category label.',verification:'Quote the category label.'}
  const obj=establishObjective(createObjectiveDraft(req),{canonicalObjective:req,requirements:[criterion.description],constraints:['Do not modify any file'],exclusions:[],ambiguities:[],acceptanceCriteria:[criterion]})
  const model={respond:async({messages,tools})=>{
    assert.equal(tools.length,0)
    assert.match(messages[0].content,/verifiedReviewRecords/)
    return {type:'final',summary:'Category label observed.',acceptanceEvidence:[{criterionId:'AC1',status:'passed',evidence:'Category: Food'}]}
  }}
  const executor=new ToolExecutor({root:process.cwd()})
  const o=new AgentOrchestrator({model,executor,maxIterations:2})
  o.reviewRecords=[{type:'tool_result',tool:'read_back_after_apply',result:{path:'projects/categories.html',verified:true,content:'Category: Food'}}]
  const r=await o.run(obj)
  assert.equal(r.verification?.complete,true,JSON.stringify(r.verification||r.summary))
  assert.equal(r.task.observations.some(x=>x.type==='premature_final_overridden'||x.type==='scope_violation'),false)
})

test('runtime escalates when checks pass but acceptance is unverified',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path')
  const {AgentRuntime}=require('../src/agent/agent-runtime')
  const root=await fs.mkdtemp(path.join(process.cwd(),'backups','adaptive-test-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const model={model:'qwen3.5:4b',baseUrl:'http://127.0.0.1:11434',respond:async()=>{}}
  t.mock.method(globalThis,'fetch',async()=>({json:async()=>({models:[{name:'qwen3.5:9b'}]})}))
  const content='module.exports = 31;'
  const objective={originalRequest:'Create a module for a probe.',requirements:[],constraints:[],exclusions:[],
    acceptanceCriteria:[{id:'AC01',description:'The probe is calibrated.',verification:'Check the calibration trace.'}]}
  let passes=0
  t.mock.method(AgentOrchestrator.prototype,'run',async()=>{
    passes++
    assert.equal(adaptive.current(model).model,'qwen3.5:9b')
    return {evidence:[{criterionId:'AC01',status:'passed',evidence:'calibration trace OK'}]}
  })
  const runtime=Object.assign(Object.create(AgentRuntime.prototype),{
    root,model,detectTestCommands:async()=>({commands:['npm test']}),
    proposalEngine:{apply:async()=>{await fs.writeFile(path.join(root,'probe.js'),content);return {applied:['probe.js']}}},
    createExecutor:()=>({execute:async()=>{}}),recordComputedValueEvaluations:async()=>{}
  })
  const executor={proposal:{changes:[{path:'probe.js',content}]},
    execute:async()=>({command:'npm test',passed:true,exitCode:0,output:'calibration trace OK'})}
  const result=await adaptive.run(model,objective.originalRequest,{adaptive:true},()=>runtime.finishAutonomous({reviewProposal:{token:'fixture'}},objective,executor,{},new AbortController().signal))
  assert.equal(passes,1)
  assert.equal(result.status,'completed')
  assert.equal(result.autonomous.routing.model,'qwen3.5:9b')
  assert.equal(result.autonomous.repairAttempts,0)
})
