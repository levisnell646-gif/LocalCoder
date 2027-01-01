const test=require('node:test')
const assert=require('node:assert/strict')
const builder=require('../scripts/assistant-builder.cjs')
const {session}=require('../scripts/assistant-runtime.cjs')
const config={name:'Mentor',role:'Coach',modes:[{command:'review',instruction:'Check logic'}]}
test('profile strings remain data and reserved commands cannot be shadowed',()=>{
 const data={...config,role:'"; throw Error("x"); //'}
 const source=builder.render(data)
 const box={module:{},require:{main:null}}
 require('node:vm').runInNewContext(source,box)
 assert.equal(box.module.exports.role,data.role)
 assert.throws(()=>builder.profile({...config,modes:[{command:'save',instruction:'bad'}]}))
})
test('build route returns a review ticket and rejects wrong locations',async t=>{
 t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(url,'http://127.0.0.1:11434/api/chat')
  return Response.json({done:true,message:{content:JSON.stringify(config)}})
 })
 const edit=require('../scripts/web-edits.cjs')(require('path').resolve(__dirname,'..'))
 const create=file=>edit({action:'create',file,instruction:'--assistant Mentor'},new AbortController().signal)
 await assert.rejects(create('wrong-path.cjs'),/projects/)
 const d=await create('projects/temporary-profile-check.cjs')
 assert.equal(d.content,builder.render(config))
 assert.ok(d.ticket)
 await edit({action:'discard',ticket:d.ticket})
})
test('custom commands carry context and reset clears it',async()=>{
 const seen=[]
 const chat=session(config,{request:async (url,o)=>{
  seen.push(JSON.parse(o.body).messages)
  return Response.json({done:true,message:{content:'ok'}})
 }})
 await chat('/review add')
 await chat('continue')
 await chat('/reset')
 await chat('hello')
 assert.match(seen[0][1].content,/Check logic/)
 assert.equal(seen[1].length,4)
 assert.equal(seen[2].length,2)
 await assert.rejects(chat('/shell whoami'))
})
test('draft requires separate save and can be discarded',async()=>{
 const calls=[]
 const chat=session(config,{edit:async o=>{calls.push(o.action);return {ticket:'id',content:'hello',file:o.file,saved:o.file||'demo'}}})
 await assert.rejects(chat('/draft ../bad.js write it'))
 await chat('/draft projects/demo.js write it')
 assert.deepEqual(calls,['create'])
 await chat('/discard')
 await assert.rejects(chat('/save'))
 await chat('/draft projects/demo.js write it')
 await chat('/save')
 assert.deepEqual(calls,['create','discard','create','save'])
})
