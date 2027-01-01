const test=require('node:test')
const assert=require('node:assert/strict')
const {inspect,evaluate,build}=require('../scripts/planned-code.cjs')
test('static checks flag unfinished integrations and package violations',()=>{
 assert.equal(inspect("require('third-party') // placeholder",'Local Ollama without using external packages').length,3)
 assert.deepEqual(inspect("require('node:fs')",'no external packages'),[])
})
test('missing or duplicate review evidence fails closed',()=>{
 const check={id:0,pass:true,evidence:'line one'}
 for(const checks of [[],[check,check],[{...check,evidence:''}]])assert.equal(evaluate({checks,missing:[]},['req']).length,1)
})
test('plan conflicts and failed checks are repaired before returning code',async t=>{
 const results=[{steps:['npm install abc'],requirements:['sum']},{steps:['write sum'],requirements:['sum']},{source:'// TODO'},{source:'exports.sum=(a,b)=>a+b'},{checks:[{id:0,pass:true,evidence:'adds operands'}],missing:[]}]
 const calls=[]
 t.mock.method(globalThis,'fetch',async(url,o)=>{
  calls.push(JSON.parse(o.body))
  return Response.json({done:true,message:{content:JSON.stringify(results.shift())}})
 })
 const draft=await build('sum without external packages')
 assert.equal(draft.attempt,2)
 assert.notEqual(calls[0].model,calls.at(-1).model)
 assert.match(calls[3].messages[1].content,/unfinished/)
})
test('cancelled runs never call the model',async()=>{
 await assert.rejects(build('test',AbortSignal.abort()),{name:'AbortError'})
})

test('a repeated rejected draft triggers fresh implementation and separate review',async t=>{
 const calls=[]
 const answer={source:'exports.run=()=>0'}
 const check=pass=>({checks:[{id:0,pass,evidence:pass?'returns one':'returns zero'}],missing:[]})
 const results=[{steps:['implement'],requirements:['return one']},answer,check(false),answer,{source:'exports.run=()=>1'},check(true)]
 t.mock.method(globalThis,'fetch',async(url,o)=>{
  calls.push(JSON.parse(o.body))
  return Response.json({done:true,message:{content:JSON.stringify(results.shift())}})
 })
 const draft=await build('return one')
 assert.equal(draft.attempt,3)
 assert.equal(draft.writer,calls[2].model)
 assert.equal(draft.reviewer,calls[1].model)
 assert.equal(calls[4].model,draft.writer)
 assert.equal(calls[5].model,draft.reviewer)
 const request=JSON.parse(calls[4].messages[1].content)
 assert.equal(request.previous,undefined)
 assert.match(request.issues.join(' '),/returns zero/)
})

test('no-package policy reaches plan, implementation and repair even for service names',async t=>{
 const calls=[]
 const results=[{steps:['call API'],requirements:['request']},{source:"require('ollama')"}, {source:"exports.call=url=>fetch(url)"},{checks:[{id:0,pass:true,evidence:'fetch'}],missing:[]}]
 t.mock.method(globalThis,'fetch',async(url,o)=>{
  calls.push(JSON.parse(o.body).messages)
  return Response.json({done:true,message:{content:JSON.stringify(results.shift())}})
 })
 await build('Call Ollama without using external packages')
 for(const messages of calls.slice(0,3))assert.match(messages[0].content,/No SDKs/)
 assert.match(calls[2][1].content,/Non-builtin import: ollama/)
 assert.match(calls[2][1].content,/No evidence of Ollama request/)
})

test('flags a probable typo in a request constant even when syntax is valid',()=>{
 assert.match(inspect("const SERVICE_URL='local';http.request(SERVIICE_URL,{})",'').join(' '),/SERVIICE_URL against declared SERVICE_URL/)
 assert.deepEqual(inspect("const SERVICE_URL='local';fetch(SERVICE_URL)",''),[])
})

test('raw generation preserves escaped newlines, quotes and literal tag text',async t=>{
 const source=String.raw`exports.msg=()=>'don\'t split\\n</think>'`
 const results=[JSON.stringify({steps:['implement'],requirements:['message']}),source,JSON.stringify({checks:[{id:0,pass:true,evidence:'literal'}],missing:[]})]
 t.mock.method(globalThis,'fetch',async(url,o)=>{
  if(results.length===2)assert.equal(JSON.parse(o.body).format,undefined)
  return Response.json({done:true,message:{content:results.shift()}})
 })
 assert.equal((await build('export a message')).source,source)
})
