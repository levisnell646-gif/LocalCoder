const test = require('node:test')
const assert = require('node:assert/strict')
const {checkPairedScenarios} = require('../src/agent/orchestrator')
const request = 'Add reader.test.js testing valid data and missing files.'
const check = (content,task=request) => checkPairedScenarios(task,[{path:'reader.test.js',content}])
test('flag bundled positive and negative tests before staging',()=>{
  assert.throws(()=>check("test('both',()=>{});\n// test('extra',()=>{})"),{code:'RETURN_CONTRACT'})
  check("test('valid',()=>{}); test('missing',()=>{})")
})
test('preserve explicitly combined tests and parameterized suites',()=>{
  check("test('both',()=>{})",request+' Use one test.')
  check("for (const row of examples) test(row.name, row.check)")
  check("test('valid',()=>{})",'Add reader.test.js testing valid data.')
})

test('new Node test requests receive concrete test runner guidance',()=>{
  const {buildAgentSystemPrompt} = require('../src/agent/ollama-model')
  const prompt = originalRequest => buildAgentSystemPrompt([{name:'propose_changes'}],{objective:{originalRequest}})
  assert.match(prompt(request),/TWO distinct test calls/)
  assert.doesNotMatch(prompt('Update the reader documentation.'),/TWO distinct test calls/)
})

test('test repairs protect existing JSON unless the user requests the change',async()=>{
  const {protectedRepairData} = require('../src/agent/agent-runtime')
  const changes=[{path:'package.json'},{path:'reader.js'},{path:'fresh-example-21993.json'}]
  assert.deepEqual(await protectedRepairData(process.cwd(),request,changes),['package.json'])
  assert.deepEqual(await protectedRepairData(process.cwd(),request+' Update package.json.',changes),[])
})
