const test = require('node:test')
const assert = require('node:assert/strict')
const { agentModelForHeader } = require('../scripts/browser-agent.cjs')
const model = 'qwen3.5:9b'
test('browser accepts installed 9B without opening arbitrary model selection', () => {
  assert.equal(agentModelForHeader(model), model)
  assert.equal(agentModelForHeader('qwen3.5:unknown'), null)
  assert.equal(agentModelForHeader('qwen3.5'),'qwen3.5:4b')
})
test('9B browser draft uses Ollama chat at 8192 and stays staged', async t => {
  const edit = require('../scripts/web-edits.cjs')(process.cwd())
  const requests = []
  t.mock.method(global,'fetch',async (url,options)=>{
    requests.push([url, JSON.parse(options.body)])
    return Response.json({done:true,done_reason:'stop',eval_count:18,message:{content:JSON.stringify({source_chunk:'module.exports = { value: 3 };',complete:true})}})
  })
  const file = 'projects/browser-model-'+process.pid+'.js'
  await edit({file, action:'create',instruction:'Export a value of three',useQwen35:model},new AbortController().signal)
  assert.equal(requests.length,1)
  const [url,body] = requests[0]
  assert.equal(url,'http://127.0.0.1:11434/api/chat')
  assert.equal(body.model,model)
  assert.equal(body.options.num_ctx,8192)
  assert.equal(body.think,false)
  assert.equal(require('node:fs').existsSync(file),false)
})

test('browser prefers installed 4B, remembers a user override and falls back if missing', async () => {
  const src = require('node:fs').readFileSync(require.resolve('../scripts/local-chat.cjs'),'utf8')
  const setup = src.slice(src.indexOf("fetch('/models')"),src.indexOf('function bubble('))
  const storage = new Map()
  const localStorage = {getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}
  const load = async names => {
    const engine = {options:['qwen', 'qwen3.5:4b',model].map(value=>({value})),value:'qwen',get selectedOptions(){return this.options.filter(o=>o.value===this.value)}}
    require('node:vm').runInNewContext(setup,{engine,localStorage,active:false,messages:[],fetch:async()=>({json:async()=>names})})
    await new Promise(resolve=>setImmediate(resolve))
    return engine
  }
  const all=['qwen3:4b','qwen3.5:4b',model]
  const engine=await load(all)
  assert.equal(engine.value,'qwen3.5:4b')
  engine.value=model
  engine.onchange()
  assert.equal((await load(all)).value,model)
  assert.equal((await load([model])).value,model)
  assert.equal((await load(['qwen3:4b'])).value,'qwen')
})
