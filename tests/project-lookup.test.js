const test=require('node:test')
const assert=require('node:assert/strict')
const lookup=require('../scripts/project-lookup.cjs')
test('automatic browsing leaves ordinary chat and restricted prompts alone',async()=>{
  assert.equal(await lookup('Hi there'),null)
  assert.equal(await lookup('Explain only src/main.js without reading other files'),null)
})
test('lookup refuses unavailable or outside paths',async()=>{
  for(const path of ['../secret.js','node_modules/electron/index.js','src/../package.json'])
    assert.equal((await lookup('What is in '+path+'?')).missing,true)
})
test('lookup prioritizes definition and can retrieve a distant caller',async()=>{
  const {pages}=await lookup('Where is proposeExplicitTestExpectationCorrection called in src/agent/agent-runtime.js?')
  assert.ok(pages.length<=3)
  assert.ok(pages.every(p=>p.file==='src/agent/agent-runtime.js'))
  assert.match(pages[0].text,/function proposeExplicitTestExpectationCorrection/)
  assert.match(pages[0].text,/strictEqual\|deepEqual/)
  assert.ok(pages.some(p=>p.text.includes('await proposeExplicitTestExpectationCorrection(')))
})
