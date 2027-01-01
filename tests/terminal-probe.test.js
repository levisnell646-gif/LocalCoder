const test=require('node:test')
const assert=require('node:assert/strict')
const {validate,run}=require('../scripts/terminal-probe.cjs')
const {build}=require('../scripts/planned-code.cjs')
test('empty terminal assertions cannot count as a pass',()=>{
 assert.throws(()=>validate([{input:'test',expect:''}]))
})
test('unapproved writes fail even with correct output',async()=>{
 const wc={executeJavaScriptInIsolatedWorld:async()=>({turns:[{out:'ok',writes:['x']}]})}
 assert.match(await run(wc,'',[{input:'no',expect:'ok'}]),/unexpected virtual writes/)
})
test('a printed fixture answer without a request fails',async()=>{
 const wc={executeJavaScriptInIsolatedWorld:async()=>({turns:[{out:'fixture-reply',requests:0,writes:[]}]})}
 assert.match(await run(wc,'',[{input:'hi',expect:'fixture-reply'}]),/no fixture/)
})
test('failed interaction returns to writer and same inputs run again before review',async t=>{
 const inputs=[],requests=[]
 const responses=[{steps:['echo'],requirements:['echo']},{source:'console.log(1)'},{source:'console.log(2)'},{checks:[{id:0,pass:true,evidence:'checked'}],missing:[]}]
 t.mock.method(globalThis,'fetch',async(url,o)=>{
  requests.push(JSON.parse(o.body))
  return Response.json({done:true,message:{content:JSON.stringify(responses.shift())}})
 })
 t.mock.method(require('../scripts/page-probe.cjs'),'verify',async(_,plan)=>{
  inputs.push(plan.steps)
  return inputs.length===1?'wrong answer':''
 })
 const d=await build('Echo --terminal [{"input":"a","expect":"a"}]')
 assert.deepEqual(inputs[0],inputs[1])
 assert.equal(d.attempt,2)
 assert.match(requests[2].messages[1].content,/wrong answer/)
})
