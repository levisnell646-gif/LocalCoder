const test=require('node:test')
const assert=require('node:assert/strict')
const lookup=require('../scripts/project-lookup.cjs')
test('trace requests include both entry points and execution evidence',async()=>{
 const result=await lookup('Trace a coding request through this project')
 assert.ok(result.trace)
 assert.ok(result.pages.every(p=>!p.ref.includes('.md:')))
 const lines=result.pages.map(p=>p.text).join('\n')
 for(const key of ['form.onsubmit','agent:run','analyzeObjective','createInitialPlan','executor.execute','proposalEngine.apply','verifyAcceptanceEvidence','repairOrchestrator.run'])assert.ok(lines.includes(key),key)
})
test('scope limits do not activate broad architecture scans',async()=>{
 assert.equal(await lookup('Explain only the LocalCoder architecture'),null)
 assert.equal(await lookup('Trace the request in src/main.js').then(r=>r.trace),undefined)
})
