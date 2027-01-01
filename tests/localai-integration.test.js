const test=require('node:test')
const assert=require('node:assert/strict')
const configure=require('../scripts/start-localai.cjs')
test('LocalAI checks JSON before enabling and keeps prompts on loopback',async()=>{
 const env={}
 await configure(env,async(url,o)=>{
  assert.ok(url.startsWith('http://127.0.0.1:8080/v1/'))
  assert.equal(o.redirect,'error')
  return Response.json(url.endsWith('/models')?{data:[{id:'coder'}]}:{choices:[{finish_reason:'stop',message:{content:'{"ready":true}'}}]})
 })
 assert.equal(env.LOCALAI_CODER_MODEL,'coder')
 assert.equal(env.LOCALCODER_BACKEND,'localai')
})
test('missing models leave backend unchanged',async()=>{
 const env={}
 await assert.rejects(configure(env,async()=>Response.json({data:[]})),/Install/)
 assert.equal(env.LOCALCODER_BACKEND,undefined)
})
test('LocalAI planned generation routes both roles',async t=>{
 const results=[{steps:['implement'],requirements:['one']},'exports.one=()=>1',{checks:[{id:0,pass:true,evidence:'returns one'}],missing:[]}]
 const ids=[]
 const old={...process.env}
 Object.assign(process.env,{LOCALCODER_BACKEND:'localai',LOCALAI_CODER_MODEL:'code',LOCALAI_REVIEW_MODEL:'review'})
 t.after(()=>{for(const k of ['LOCALCODER_BACKEND','LOCALAI_CODER_MODEL','LOCALAI_REVIEW_MODEL'])if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k]})
 t.mock.method(globalThis,'fetch',async(url,o)=>{
  assert.equal(url,'http://127.0.0.1:8080/v1/chat/completions')
  ids.push(JSON.parse(o.body).model)
  const item=results.shift()
  return Response.json({choices:[{finish_reason:'stop',message:{content:typeof item==='string'?item:JSON.stringify(item)}}]})
 })
 await require('../scripts/planned-code.cjs').build('return one')
 assert.deepEqual(ids,['code','code','review'])
})
