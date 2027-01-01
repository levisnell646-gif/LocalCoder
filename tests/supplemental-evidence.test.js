const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const {AgentRuntime} = require('../src/agent/agent-runtime')
const {AgentOrchestrator} = require('../src/agent/orchestrator')

test('final verification keeps a verified supplemental citation without a second edit', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'lc-evidence-'))
  t.after(() => fs.rm(root,{recursive:true,force:true}))
  const content = 'module.exports = 31;'
  const objective = {originalRequest:'Create a module for a probe.',requirements:[],constraints:[],exclusions:[],
    acceptanceCriteria:[{id:'AC01',description:'The probe is calibrated.',verification:'Check the calibration trace.'}]}
  let passes = 0
  t.mock.method(AgentOrchestrator.prototype,'run',async obj => {
    passes++
    assert.match(obj.originalRequest,/Check the calibration trace/)
    return {evidence:[{criterionId:'AC01',status:'passed',evidence:'calibration trace OK'}]}
  })
  const runtime = Object.assign(Object.create(AgentRuntime.prototype),{
    root, model:{respond:async()=>{}}, detectTestCommands:async()=>({commands:['npm test']}),
    proposalEngine:{apply:async()=>{await fs.writeFile(path.join(root,'probe.js'),content);return {applied:['probe.js']}}},
    createExecutor:()=>({execute:async()=>{}}), recordComputedValueEvaluations:async()=>{}
  })
  const executor = {proposal:{changes:[{path:'probe.js',content}]},
    execute:async()=>({command:'npm test',passed:true,exitCode:0,output:'calibration trace OK'})}
  const result = await runtime.finishAutonomous({reviewProposal:{token:'fixture'}},objective,executor,{},new AbortController().signal)
  assert.equal(passes,1)
  assert.equal(result.status,'completed')
  assert.equal(result.verification.criteria[0].evidence,'calibration trace OK')
  assert.equal(result.autonomous.repairAttempts,0)
})
