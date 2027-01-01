const test=require('node:test')
const assert=require('node:assert/strict')
const read=require('../scripts/ollama-stream.cjs')
test('chat joins split UTF8 and reports progress without private text',async()=>{
 const bytes=Buffer.from('{"message":{"thinking":"private"}}\n{"message":{"content":"✓"}}\n{"done":true,"eval_count":7}')
 const updates=[]
 const result=await read({body:Array.from(bytes,n=>Buffer.from([n]))},(...args)=>updates.push(args))
 assert.equal(result.message.content,'✓')
 assert.equal(result.eval_count,7)
 assert.deepEqual(updates,[[1,0],[2,1],[3,1]])
})
test('partial and invalid drafts cannot be saved from a broken stream',async()=>{
 for(const data of ['{"message":{"content":"partial"}}','bad','{"error":"failed"}','{"done":true}\n{}']){
  await assert.rejects(read(new Response(data),()=>{}))
 }
})
