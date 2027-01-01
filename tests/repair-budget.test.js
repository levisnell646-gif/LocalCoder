const {test}=require('node:test')
const assert=require('node:assert/strict')
const {boundedRepairRequest: fit}=require('../src/agent/agent-runtime')
test('repair prompts retain the user request and both ends of long failures',()=>{
  const issue='Error near line 2'+'x'.repeat(14000)+'exit 1'
  const request='Preserve all existing features.'
  const result=fit(request+issue,request,issue)
  assert.ok(result.length<8000)
  assert.ok(result.includes(request)&&result.includes('Error near line 2')&&result.endsWith('exit 1'))
  assert.equal(fit('short',request,issue),'short')
  assert.equal(fit(issue,'a'.repeat(7998),issue),'a'.repeat(7998))
})
