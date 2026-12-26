const test=require('node:test')
const assert=require('node:assert/strict')
const editor=require('../scripts/web-edits.cjs')
const page=js=>'<html><body><button>Go</button><script>'+js+'</script></body></html>'
const bad=page("b.addEventListener('click',act);panel.innerHTML=buttons.map(b=>b.outerHTML).join('')")
test('detects lost event listeners and missing keyboard support together',()=>{
 assert.throws(()=>editor.validateGeneratedPage(bad,'keyboard support'),/loses listeners.*keyboard/)
})
test('sends control diagnostics to repair before offering a ticket',async t=>{
 let calls=0
 const good=page("document.addEventListener('keydown',e=>document.title=e.key)")
 t.mock.method(globalThis,'fetch',async(_,options)=>{
  if(++calls===2)assert.match(JSON.parse(options.body).prompt,/loses listeners.*keyboard/)
  return Response.json({done:true,done_reason:'stop',eval_count:90,response:JSON.stringify({source_chunk:calls===1?bad:good,complete:true})})
 })
 const result=await editor(__dirname)({action:'create',file:'control-quality.html',instruction:'Create a page with keyboard support'},new AbortController().signal)
 assert.equal(calls,2)
 assert.equal(result.content,good)
 assert.ok(result.ticket)
})

test('retry truncated JSON without accepting partial code or changing user text',async t=>{
 const caps=[],good=page("document.title='ready'")
 t.mock.method(globalThis,'fetch',async (_,options)=>{
  const {prompt,options:config}=JSON.parse(options.body)
  caps.push(config.num_predict)
  assert.ok(prompt.includes('2400-token example'))
  assert.ok(!prompt.includes('discardThis'))
  return Response.json({done:true,done_reason:caps.length===1?'length':'stop',prompt_eval_count:300,eval_count:caps.length===1?2400:50,response:caps.length===1?'{"source_chunk":"discardThis':JSON.stringify({source_chunk:good,complete:true})})
 })
 const result=await editor(__dirname)({action:'create',file:'retry-quality.html',instruction:'Build a 2400-token example page'},new AbortController().signal)
 assert.deepEqual(caps,[2400,4800])
 assert.equal(result.content,good)
})
