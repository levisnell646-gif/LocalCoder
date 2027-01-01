const {test} = require('node:test')
const assert = require('node:assert/strict')
const {buildAutonomousAcceptanceEvidence: derive} = require('../src/agent/agent-runtime')
test('helper extraction requires matching expression and passing tests',()=>{
  const objective={originalRequest:'Refactor score.js.',acceptanceCriteria:[{id:'AC02',description:'The total function in score.js calls adjust and produces the same results.'}]}
  const before='function total(a) { return a.value * 2; } module.exports = { total };'
  const after='function adjust(x) { return x * 2; } function total(a) { return adjust(a.value); } module.exports = { total, adjust };'
  function check(content,passed=true){
    const events=[{tool:'read_file',content:before},{tool:'read_back_after_apply',content}].map(x=>({type:'tool_result',tool:x.tool,result:{path:'score.js',verified:true,content:x.content}}))
    return derive(objective,events,[{command:'npm test',passed}]).some(x=>x.evidence==='adjust(a.value)')
  }
  assert.equal(check(after),true)
  assert.equal(check(after.replace('* 2','* 3')),false)
  assert.equal(check(after,false),false)
  assert.equal(check(after.replace('adjust(a.value)','adjust(a.other)')),false)
})
