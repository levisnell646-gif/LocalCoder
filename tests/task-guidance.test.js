const {test}=require('node:test')
const assert=require('node:assert/strict')
const {route,workPlan,createReadMap}=require('../src/agent/task-guidance')
const small='qwen3.5:4b',large='qwen3.5:9b'
test('Auto selects installed models only and falls back without downloading',()=>{
  assert.equal(route('Debug failing tests',[small,large]).model,large)
  assert.equal(route('Create a parser',[large,small]).model,small)
  assert.equal(route('Debug this',[small]).model,small)
  assert.throws(()=>route('Fix a crash',['untrusted']))
})
test('multi-file plan keeps requirements separate from files and tests',()=>{
  const {workPlan:steps}=workPlan({originalRequest:'Create src/lib.js, index.js and lib.test.js.',acceptanceCriteria:[{id:'AC1'},{id:'AC2'}]})
  assert.deepEqual(steps[0].inspect,['src/lib.js','index.js'])
  assert.deepEqual(steps[1].interfaces,['index.js'])
  assert.deepEqual(steps[2].tests,['lib.test.js'])
  assert.deepEqual(steps[2].checks,['AC1','AC2'])
})
test('read map follows local dependencies, ignores denied files and refreshes changed imports',()=>{
  const map=createReadMap()
  const a={path:'src/a.js',content:"const b=require('./b')"}
  const b={path:'src/b.js',content:'function sum(x,y){return x+y}\nmodule.exports={sum}'}
  assert.deepEqual(map('read_file',{...a,error:'denied'}),{})
  assert.deepEqual(map('read_file',b).codeMap.usedBy,[])
  assert.deepEqual(map('read_file',a).codeMap.dependsOn,[b.path])
  const hint=map('read_file',b).codeMap
  assert.deepEqual(hint.usedBy,[a.path])
  assert.deepEqual(hint.exports,['sum'])
  assert.deepEqual(hint.symbols,['sum@1'])
  map('read_file',{...a,content:'const x=1'})
  assert.deepEqual(map('read_file',b).codeMap.usedBy,[])
  assert.deepEqual(createReadMap()('read_file',b).codeMap.usedBy,[])
})
test('browser Auto routes agent calls and leaves manual model and approval choices intact',async t=>{
  const http=require('node:http')
  const seen=[]
  const agent={run:async(request,{model,autonomous})=>{seen.push([model,autonomous]);return {status:'completed'}}}
  const server=require('../scripts/local-chat.cjs').createServer({agent})
  t.mock.method(global,'fetch',async url=>{
    assert.equal(url,'http://127.0.0.1:11434/api/tags')
    return Response.json({models:[{name:small},{name:large}]})
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const host='127.0.0.1:'+(process.env.LOCALCODER_PORT||3178)
  const post=(model,request)=>new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port:server.address().port,path:'/agent',method:'POST',
      headers:{Host:host,Origin:'http://'+host,'Content-Type':'application/json','X-LocalCoder-Model':model}},res=>{
        let body=''
        res.on('data',chunk=>body+=chunk)
        res.on('end',()=>res.statusCode===200?resolve(JSON.parse(body)):reject(Error(body)))
    })
    req.on('error',reject)
    req.end(JSON.stringify({request,autonomous:false}))
  })
  assert.equal((await post('auto','Debug a crash')).routing.model,large)
  assert.equal((await post('auto','Create a helper')).routing.model,small)
  assert.equal((await post(small,'Debug a crash')).routing,undefined)
  assert.deepEqual(seen,[[large,false],[small,false],[small,false]])
})
