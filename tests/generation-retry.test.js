const test=require('node:test')
const assert=require('node:assert/strict')
const editor=require('../scripts/web-edits.cjs')

function envelope(source_chunk,complete=true,metrics={}){
 return Response.json({
  done:true,
  done_reason:metrics.done_reason||(complete?'stop':'length'),
  eval_count:metrics.eval_count??120,
  prompt_eval_count:metrics.prompt_eval_count??40,
  response:JSON.stringify({source_chunk,complete})
 })
}
function assertEnvelopeRequest(body){
 assert.equal(body.model,'qwen3:4b')
 assert.equal(body.raw,true)
 assert.equal(body.stream,false)
 assert.equal(body.think,false)
 assert.equal(body.options.num_predict,2400)
 assert.match(body.prompt,/PREFER TO RETURN THE ENTIRE FILE IN ONE source_chunk/)
 assert.match(body.prompt,/module\.exports = \{ F \}/)
 assert.deepEqual(body.format,{
  type:'object',
  properties:{source_chunk:{type:'string'},complete:{type:'boolean'}},
  required:['source_chunk','complete'],
  additionalProperties:false
 })
}
function lastRequests(events){
 const seen=new Map()
 for(const event of events){
  if(event.lastRequest)seen.set(event.attempt+':'+event.lastRequest.requestIndex,event.lastRequest)
 }
 return [...seen.values()]
}

test('HTML generation continues a structured source chunk without discarding the prefix',async t=>{
 let calls=0
 const progress=[]
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  if(++calls===1){
   assert.equal(body.options.num_ctx,8192)
   return envelope('<!doctype html><html><head></head><body><script>const safe=1;',false,{eval_count:80})
  }
  assert.match(body.prompt,/Previously accepted source prefix|Previously generated source prefix|Previously emitted source prefix/)
  assert.match(body.prompt,/const safe=1/)
  return envelope('document.title=String(safe)</script></body></html>',true,{eval_count:50})
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-generation.html',instruction:'make a page with JavaScript'},new AbortController().signal,event=>progress.push(event))
 assert.match(draft.content,/<\/html>$/)
 assert.match(draft.content,/const safe=1;document.title/)
 assert.equal(calls,2)
 assert.equal(lastRequests(progress).length,2)
})

test('HTML complete envelope is accepted without an unnecessary continuation',async t=>{
 let calls=0
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  calls++
  return envelope('<!doctype html><html><head></head><body><button id="ok">OK</button></body></html>',true)
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-generation.html',instruction:'make a page'},new AbortController().signal)
 assert.match(draft.content,/<button id="ok">OK<\/button>/)
 assert.match(draft.content,/<\/html>$/)
 assert.equal(calls,1)
})

test('invalid HTML JavaScript is repaired from the exact prior candidate and validation error',async t=>{
 let calls=0
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  if(++calls===1)return envelope('<!doctype html><html><head></head><body><script>const =</script></body></html>',true)
  assert.match(body.prompt,/Previous complete candidate/)
  assert.match(body.prompt,/JavaScript|Unexpected token/)
  assert.match(body.prompt,/const =/)
  return envelope('<!doctype html><html><head></head><body><script>const value=1;</script></body></html>',true)
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-generation.html',instruction:'make a page'},new AbortController().signal)
 assert.match(draft.content,/const value=1/)
 assert.equal(calls,2)
})

test('complex web requests keep a per-request token cap without a cumulative token budget',()=>{
 const simple=editor.generationLimits('page.html',null,'Create a page.')
 const complex=editor.generationLimits('page.html',null,'Build a calculator with keyboard support, history, error handling, decimal numbers, clear controls, and recovery.')
 assert.equal(simple.perRequestTokens,2400)
 assert.equal(complex.perRequestTokens,2400)
 assert.equal(complex.maxDraftChars,36000)
 assert.equal(complex.maxRuntimeMs,300000)
 assert.ok(complex.maxDraftChars>simple.maxDraftChars)
 assert.equal(complex.numCtx,16384)
 const longExisting=editor.generationLimits('page.html','x'.repeat(10000),'Update this existing page.')
 assert.ok(longExisting.numCtx<=32768)
 assert.ok(longExisting.maxRuntimeMs>=300000)
})

test('source files continue across output caps without restarting the generated prefix',async t=>{
 let calls=0
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  if(++calls===1)return envelope('module.exports = ',false,{eval_count:12})
  assert.match(body.prompt,/Previously accepted source prefix/)
  assert.ok(body.prompt.includes('module.exports = '))
  return envelope('42;\n',true,{eval_count:2})
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-source.js',instruction:'export the number 42'},new AbortController().signal)
 assert.equal(draft.content,'module.exports = 42;\n')
 assert.equal(calls,2)
})

test('invalid source is repaired from the previous draft using a syntax error',async t=>{
 let calls=0
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  if(++calls===1)return envelope('const =\n',true,{eval_count:8})
  assert.match(body.prompt,/Previous complete candidate/)
  assert.match(body.prompt,/Unexpected token/)
  assert.match(body.prompt,/const =/)
  return envelope('const answer = 42;\nmodule.exports = answer;\n',true,{eval_count:12})
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-source.js',instruction:'export answer'},new AbortController().signal)
 assert.match(draft.content,/module\.exports = answer/)
 assert.equal(calls,2)
})

test('source-only envelope preserves explanatory-looking comments and strings verbatim',async t=>{
 const source='// Here is the requested module:\nconst message = "This is the requested implementation.";\nmodule.exports = { message };\n'
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assertEnvelopeRequest(JSON.parse(options.body))
  return envelope(source,true)
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-source.js',instruction:'export a message'},new AbortController().signal)
 assert.equal(draft.content,source)
})

test('explanatory prose inside source_chunk is not stripped and is repaired as invalid source',async t=>{
 let calls=0
 const bad='Here are the requested implementation details.\nconst answer = 42;\nmodule.exports = answer;'
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  if(++calls===1)return envelope(bad,true)
  assert.match(body.prompt,/Previous complete candidate/)
  assert.match(body.prompt,/Here are the requested implementation details/)
  assert.match(body.prompt,/Syntax error|Unexpected token|Unexpected identifier/)
  return envelope('const answer = 42;\nmodule.exports = answer;',true)
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-source.js',instruction:'export answer'},new AbortController().signal)
 assert.equal(draft.content,'const answer = 42;\nmodule.exports = answer;')
 assert.equal(calls,2)
})

test('source repair receives the exact validated candidate without prose normalization',async t=>{
 let calls=0
 const failed='/* Reasoning-only placeholder text. */\nconst broken = ;\nmodule.exports = { broken };\n'
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  if(++calls===1)return envelope(failed,true,{eval_count:40})
  assert.match(body.prompt,/Previous complete candidate/)
  assert.ok(body.prompt.includes(failed))
  return envelope('const answer = 42;\nmodule.exports = { answer };\n',true,{eval_count:28})
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-normalized-repair.js',instruction:'export answer'},new AbortController().signal)
 assert.match(draft.content,/module\.exports = \{ answer \}/)
 assert.equal(calls,2)
})

test('source repair preserves the complete failed draft instead of truncating its tail',async t=>{
 let calls=0
 const invalid='/* REPAIR_HEAD '+ 'x'.repeat(24000) +' REPAIR_TAIL */\nconst broken = ;\n'
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  if(++calls===1)return envelope(invalid,true,{eval_count:2400})
  assert.match(body.prompt,/REPAIR_HEAD/)
  assert.match(body.prompt,/REPAIR_TAIL/)
  assert.match(body.prompt,/const broken = ;/)
  return envelope('const fixed = 42;\nmodule.exports = fixed;\n',true,{eval_count:10})
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-long-repair.js',instruction:'Create a calculator with keyboard support, history, error handling, and reset controls. Export a fixed answer.'},new AbortController().signal)
 assert.match(draft.content,/module\.exports = fixed/)
 assert.equal(calls,2)
})

test('HTML generation continues beyond the former cumulative token budget and reports request diagnostics',async t=>{
 let calls=0
 const progress=[]
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  if(++calls===1)return envelope('<!doctype html><html><head></head><body><p>continued HTML output</p>',false,{eval_count:2400,prompt_eval_count:150})
  assert.match(body.prompt,/continued HTML output/)
  return envelope('</body></html>',true,{eval_count:2400,prompt_eval_count:180})
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-long-page.html',instruction:'Create a page.'},new AbortController().signal,event=>progress.push(event))
 assert.match(draft.content,/<p>continued HTML output<\/p>/)
 assert.match(draft.content,/<\/html>$/)
 assert.equal(calls,2)
 assert.ok(progress.some(event=>event.tokens>=4800&&event.budget===null))
 const stats=lastRequests(progress)
 assert.equal(stats.length,2)
 assert.equal(stats[0].requestedNumPredict,2400)
 assert.equal(stats[0].actualEvalCount,2400)
 assert.equal(stats[0].promptEvalCount,150)
 assert.equal(stats[0].doneReason,'length')
 assert.ok(stats[0].responseBytes>0)
 assert.ok(stats[1].candidateBytes>stats[0].candidateBytes)
})

test('source generation continues beyond the former cumulative token budget using structured suffix chunks',async t=>{
 let calls=0
 const progress=[]
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  calls++
  if(calls===1)return envelope('module.exports = { answer: ',false,{eval_count:2400,prompt_eval_count:100})
  assert.match(body.prompt,/module\.exports = \{ answer:/)
  if(calls===2)return envelope('42 };',false,{eval_count:2400,prompt_eval_count:130})
  assert.match(body.prompt,/42 \};/)
  return envelope('\n',true,{eval_count:2400,prompt_eval_count:160})
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-long-source.js',instruction:'Export an answer.'},new AbortController().signal,event=>progress.push(event))
 assert.match(draft.content,/module\.exports = \{ answer: 42 \}/)
 assert.equal(calls,3)
 assert.ok(progress.some(event=>event.tokens>=7200&&event.budget===null))
 const stats=lastRequests(progress)
 assert.equal(stats.length,3)
 assert.equal(stats.reduce((sum,item)=>sum+item.requestedNumPredict,0),7200)
 assert.equal(stats.reduce((sum,item)=>sum+(item.actualEvalCount||0),0),7200)
 assert.deepEqual(stats.map(item=>item.doneReason),['length','length','stop'])
})

test('source generation stops at its overall wall-clock deadline',async t=>{
 const previous=process.env.LOCALCODER_WEB_GENERATION_TIMEOUT_MS
 process.env.LOCALCODER_WEB_GENERATION_TIMEOUT_MS='25'
 t.after(()=>{if(previous===undefined)delete process.env.LOCALCODER_WEB_GENERATION_TIMEOUT_MS;else process.env.LOCALCODER_WEB_GENERATION_TIMEOUT_MS=previous})
 t.mock.method(globalThis,'fetch',async(url,options)=>new Promise((resolve,reject)=>{
  if(options.signal.aborted)return reject(options.signal.reason)
  options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true})
 }))
 await assert.rejects(editor(__dirname)({action:'create',file:'trial-deadline.js',instruction:'Create a source file.'},new AbortController().signal),/wall-clock deadline/)
})

test('source generation rejects repeated continuation output instead of looping',async t=>{
 let calls=0
 const repeated='module.exports = { answer: '
 t.mock.method(globalThis,'fetch',async()=>{
  calls++
  return envelope(repeated,false,{eval_count:2400})
 })
 await assert.rejects(editor(__dirname)({action:'create',file:'trial-repeat.js',instruction:'Export an answer.'},new AbortController().signal),/repeated the same continuation/)
 assert.equal(calls,2)
})

test('malformed source envelope fails closed without accepting prose',async t=>{
 let calls=0
 t.mock.method(globalThis,'fetch',async()=>{
  calls++
  return Response.json({done:true,done_reason:'stop',eval_count:12,prompt_eval_count:20,response:'Here is the source.'})
 })
 await assert.rejects(editor(__dirname)({action:'create',file:'trial-bad-envelope.js',instruction:'Create a module.'},new AbortController().signal),/not valid JSON/)
 assert.equal(calls,1)
})

test('source envelope rejects extra fields and invalid finish records',async t=>{
 let calls=0
 t.mock.method(globalThis,'fetch',async()=>{
  calls++
  return Response.json({done:true,done_reason:'stop',eval_count:12,prompt_eval_count:20,response:JSON.stringify({source_chunk:'module.exports = 1;',complete:true,commentary:'extra'})})
 })
 await assert.rejects(editor(__dirname)({action:'create',file:'trial-extra-envelope.js',instruction:'Create a module.'},new AbortController().signal),/exactly source_chunk and complete/)
 assert.equal(calls,1)
})

test('final syntax failure remains attached to its exact request metrics',async t=>{
 const progress=[]
 t.mock.method(globalThis,'fetch',async()=>envelope('const =',true,{eval_count:33,prompt_eval_count:44}))
 await assert.rejects(
  editor(__dirname)({action:'create',file:'trial-final-invalid.js',instruction:'Create a module.'},new AbortController().signal,event=>progress.push(event)),
  /Nothing saved/
 )
 const failed=progress.find(event=>event.stage==='Validation error')
 assert.ok(failed)
 assert.match(failed.error,/Unexpected token/)
 assert.equal(failed.lastRequest.actualEvalCount,33)
 assert.equal(failed.lastRequest.promptEvalCount,44)
 assert.equal(failed.lastRequest.requestedNumPredict,2400)
 assert.equal(failed.lastRequest.protocolValid,true)
})
test('failed HTTP requests are counted with their requested token cap and status',async t=>{
 const progress=[]
 t.mock.method(globalThis,'fetch',async()=>new Response('',{status:503}))
 await assert.rejects(
  editor(__dirname)({action:'create',file:'trial-http-error.js',instruction:'Create a module.'},new AbortController().signal,event=>progress.push(event)),
  /Ollama generation failed: 503/
 )
 const failed=progress.find(event=>event.stage==='Request error')
 assert.ok(failed)
 assert.equal(failed.lastRequest.requestedNumPredict,2400)
 assert.equal(failed.lastRequest.httpStatus,503)
 assert.equal(failed.lastRequest.actualEvalCount,null)
 assert.ok(failed.lastRequest.elapsedMs>=0)
})
test('request transport errors are counted even when no model response is received',async t=>{
 const progress=[]
 t.mock.method(globalThis,'fetch',async()=>{throw new Error('simulated socket close')})
 await assert.rejects(
  editor(__dirname)({action:'create',file:'trial-socket-error.js',instruction:'Create a module.'},new AbortController().signal,event=>progress.push(event)),
  /simulated socket close/
 )
 const failed=progress.find(event=>event.stage==='Request error')
 assert.ok(failed)
 assert.equal(failed.lastRequest.requestError,'simulated socket close')
 assert.equal(failed.lastRequest.requestedNumPredict,2400)
 assert.equal(failed.lastRequest.actualEvalCount,null)
})

test('a short source file is requested as one complete chunk rather than tiny fragments',async t=>{
 let calls=0
 const expected='const createCounter = (initial = 0) => {\n  let value = initial;\n  return { get: () => value, increment: () => ++value, decrement: () => --value, reset: () => (value = initial) };\n};\nmodule.exports = { createCounter };'
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  assert.match(body.prompt,/Do not split a short file into lines or tiny fragments/)
  calls++
  return envelope(expected,true,{eval_count:133,prompt_eval_count:231})
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-small-module.js',instruction:'Create a small CommonJS module exporting createCounter.'},new AbortController().signal)
 assert.equal(draft.content,expected)
 assert.equal(calls,1)
})

test('a false complete flag continues even when the Ollama request itself stopped normally',async t=>{
 let calls=0
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  const body=JSON.parse(options.body)
  assertEnvelopeRequest(body)
  calls++
  if(calls===1)return envelope('const answer = ',false,{done_reason:'stop',eval_count:20})
  assert.match(body.prompt,/Previously accepted source prefix/)
  return envelope('42;\nmodule.exports = answer;\n',true,{done_reason:'stop',eval_count:15})
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-stop-false.js',instruction:'Export answer.'},new AbortController().signal)
 assert.equal(draft.content,'const answer = 42;\nmodule.exports = answer;\n')
 assert.equal(calls,2)
})

test('truncated structured JSON with done_reason length fails closed and records metrics',async t=>{
 const progress=[]
 t.mock.method(globalThis,'fetch',async()=>Response.json({
  done:true,done_reason:'length',eval_count:41,prompt_eval_count:52,
  response:'{"source_chunk":"const answer = ","complete":'
 }))
 await assert.rejects(
  editor(__dirname)({action:'create',file:'trial-truncated-envelope.js',instruction:'Create a module.'},new AbortController().signal,event=>progress.push(event)),
  /not valid JSON/
 )
 const failure=progress.find(event=>event.stage==='Protocol error')
 assert.ok(failure)
 assert.equal(failure.lastRequest.doneReason,'length')
 assert.equal(failure.lastRequest.actualEvalCount,41)
 assert.equal(failure.lastRequest.promptEvalCount,52)
})

test('overlapping suffix chunks are de-duplicated without changing the intended source',async t=>{
 let calls=0
 const prefix='const label = "0123456789ABCDEFGHIJabcdefghij'
 const overlap=prefix.slice(-32)
 const expected=prefix+'";\nmodule.exports = { label };\n'
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assertEnvelopeRequest(JSON.parse(options.body))
  calls++
  if(calls===1)return envelope(prefix,false)
  return envelope(overlap+'";\nmodule.exports = { label };\n',true)
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-overlap.js',instruction:'Export a label.'},new AbortController().signal)
 assert.equal(draft.content,expected)
 assert.equal(calls,2)
})

test('a chunk boundary inside a UTF-16 surrogate pair preserves the exact Unicode source',async t=>{
 let calls=0
 const expected='const label = "💡";\nmodule.exports = { label };\n'
 const marker=expected.indexOf('💡')
 const first=expected.slice(0,marker+1)
 const second=expected.slice(marker+1)
 assert.equal(first.charCodeAt(first.length-1),0xD83D)
 assert.equal(second.charCodeAt(0),0xDCA1)
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assertEnvelopeRequest(JSON.parse(options.body))
  calls++
  return calls===1?envelope(first,false):envelope(second,true)
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-unicode.js',instruction:'Export a Unicode label.'},new AbortController().signal)
 assert.equal(draft.content,expected)
 assert.equal(calls,2)
})

test('a chunk boundary between a backslash and quote preserves an escaped JavaScript string',async t=>{
 let calls=0
 const expected='const label = "escaped \\"quote\\"";\nmodule.exports = { label };\n'
 const splitAt=expected.indexOf('\\"')+1
 const first=expected.slice(0,splitAt)
 const second=expected.slice(splitAt)
 assert.equal(first.at(-1),'\\')
 assert.equal(second[0],'"')
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assertEnvelopeRequest(JSON.parse(options.body))
  calls++
  return calls===1?envelope(first,false):envelope(second,true)
 })
 const draft=await editor(__dirname)({action:'create',file:'trial-escaped-string.js',instruction:'Export a string containing escaped quotes.'},new AbortController().signal)
 assert.equal(draft.content,expected)
 assert.equal(calls,2)
})

test('candidate byte limit is checked separately from characters before accepting a chunk',async t=>{
 const progress=[]
 const large='/*'+'界'.repeat(30000)+'*/\nmodule.exports = 1;'
 assert.ok(large.length<36000)
 assert.ok(Buffer.byteLength(large,'utf8')>80000)
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assertEnvelopeRequest(JSON.parse(options.body))
  assert.match(JSON.parse(options.body).prompt,/keyboard support/)
  return envelope(large,true,{eval_count:2400,prompt_eval_count:500})
 })
 await assert.rejects(
  editor(__dirname)({action:'create',file:'trial-byte-limit.js',instruction:'Build a calculator with keyboard support, history, error handling, decimal numbers, clear controls, and recovery.'},new AbortController().signal,event=>progress.push(event)),
  /80000 byte draft limit/
 )
 const failed=progress.find(event=>event.stage==='Draft limit error')
 assert.ok(failed)
 assert.ok(failed.lastRequest.candidateChars<36000)
 assert.ok(failed.lastRequest.candidateBytes>80000)
 assert.equal(failed.maxDraftBytes,80000)
})

test('caller cancellation aborts an in-flight repair request without returning a draft',async t=>{
 const controller=new AbortController()
 let calls=0
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assertEnvelopeRequest(JSON.parse(options.body))
  calls++
  if(calls===1)return envelope('const =',true)
  return new Promise((resolve,reject)=>{
   if(options.signal.aborted)return reject(options.signal.reason)
   options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true})
   setTimeout(()=>controller.abort(new Error('cancelled during repair')),10)
  })
 })
 await assert.rejects(
  editor(__dirname)({action:'create',file:'trial-cancel-repair.js',instruction:'Create a module.'},controller.signal),
  /cancelled during repair/
 )
 assert.equal(calls,2)
})

test('overall deadline covers a repair request that begins near the deadline',async t=>{
 const previous=process.env.LOCALCODER_WEB_GENERATION_TIMEOUT_MS
 process.env.LOCALCODER_WEB_GENERATION_TIMEOUT_MS='150'
 t.after(()=>{if(previous===undefined)delete process.env.LOCALCODER_WEB_GENERATION_TIMEOUT_MS;else process.env.LOCALCODER_WEB_GENERATION_TIMEOUT_MS=previous})
 let calls=0
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assertEnvelopeRequest(JSON.parse(options.body))
  calls++
  if(calls===1){
   await new Promise(resolve=>setTimeout(resolve,100))
   return envelope('const =',true)
  }
  return new Promise((resolve,reject)=>{
   if(options.signal.aborted)return reject(options.signal.reason)
   options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true})
  })
 })
 await assert.rejects(
  editor(__dirname)({action:'create',file:'trial-deadline-repair.js',instruction:'Create a module.'},new AbortController().signal),
  /wall-clock deadline/
 )
 assert.equal(calls,2)
})
