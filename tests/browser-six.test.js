const test = require('node:test')
const assert = require('node:assert/strict')
const adaptive = require('../src/agent/adaptive-search')
const {publicAgentResult} = require('../scripts/browser-agent.cjs')
test('Auto escalates after failure and manual selection stays fixed', async t => {
  const adapter = {model:'qwen3.5:4b', baseUrl:'http://127.0.0.1:11434'}
  t.mock.method(globalThis,'fetch',async()=>({json:async()=>({models:[{name:'qwen3.5:9b'}]})}))
  const run = enabled => adaptive.run(adapter,'fix typo',{adaptive:enabled},async()=>{
    const state = adaptive.current(adapter)
    if(state) adaptive.repair(state,90000)
    return {autonomous:{}}
  })
  assert.equal((await run(false)).autonomous.routing,undefined)
  assert.equal((await run(true)).autonomous.routing.model,'qwen3.5:9b')
  adapter.model='qwen3.5:9b'
  await adaptive.run(adapter,'fix typo',{adaptive:true},async()=>assert.equal(adaptive.current(adapter).model,adapter.model))
})
test('browser shows verification metadata without raw memory or examples',()=>{
  const a=publicAgentResult({autonomous:{experience:{retrievedIds:['private'],recordedId:'private'},
    checks:[{property:{supported:true,seed:42,counterexample:'private'}}],
    routing:{model:'qwen3.5:9b',attempts:1}}}).autonomous
  assert.equal(a.checks[0].property.seed,42)
  assert.equal(a.routing.attempts,1)
  assert.deepEqual(a.experience,{retrieved:1,saved:true})
  assert.ok(!JSON.stringify(a).includes('private'))
})
