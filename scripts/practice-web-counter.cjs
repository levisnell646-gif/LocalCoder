const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const vm=require('node:vm')
const {performance}=require('node:perf_hooks')
const crypto=require('node:crypto')
const editor=require('./web-edits.cjs')
const root=path.resolve(__dirname,'..')
const instruction='Create a CommonJS JavaScript module exporting createCounter(initial = 0). It returns an object with get(), increment(), decrement(), and reset() methods. Increment and decrement update the value and return the new value. Reset restores the initial value and returns it. Support repeated calls and negative values. Return only the complete source file.'

function summarizeGeneration(events){
 const groups=new Map()
 for(const event of events){
  if(!Number.isInteger(event.attempt))continue
  const generationId=typeof event.generationId==="string"?event.generationId:"legacy"
  const key=generationId+":"+event.attempt
  if(!groups.has(key))groups.set(key,{generationId,attempt:event.attempt,rows:[]})
  groups.get(key).rows.push(event)
 }
 const attempts=[...groups.values()].map(group=>{
  const rows=group.rows
  const last=rows.at(-1)||{}
  const requestMap=new Map()
  for(const row of rows){
   const metric=row.lastRequest
   if(metric&&Number.isInteger(metric.requestIndex))requestMap.set(metric.requestIndex,metric)
  }
  const requests=[...requestMap.values()].sort((a,b)=>a.requestIndex-b.requestIndex)
  const actualEvalTokens=requests.reduce((sum,item)=>sum+(Number(item.actualEvalCount)||0),0)
  return {
   generationId:group.generationId==="legacy"?null:group.generationId,
   attempt:group.attempt,stage:last.stage||null,
   tokens:requests.length?actualEvalTokens:Math.max(0,...rows.map(item=>Number(item.tokens)||0)),
   cumulativeTokenBudget:last.budget??null,requestTokenCap:last.requestTokenCap??null,
   maxDraftChars:last.maxDraftChars??null,maxDraftBytes:last.maxDraftBytes??null,
   maxRuntimeMs:last.maxRuntimeMs??null,context:last.context||null,
   requests:Math.max(requests.length,...rows.map(item=>Number(item.requests)||0)),
   requestMs:Math.max(0,...rows.map(item=>Number(item.requestMs)||0)),
   requestedNumPredict:requests.reduce((sum,item)=>sum+(Number(item.requestedNumPredict)||0),0),
   actualEvalTokens,
   promptEvalTokens:requests.reduce((sum,item)=>sum+(Number(item.promptEvalCount)||0),0),
   responseBytes:requests.reduce((sum,item)=>sum+(Number(item.responseBytes)||0),0),
   candidateBytes:requests.length?requests.at(-1).candidateBytes:null,
   finishReasons:requests.map(item=>item.doneReason),
   requestMetrics:requests,
   lastError:last.error||requests.at(-1)?.protocolError||requests.at(-1)?.requestError||null
  }
 })
 return {
  attempts,
  totalOutputTokens:attempts.reduce((sum,item)=>sum+item.actualEvalTokens,0),
  totalPromptTokens:attempts.reduce((sum,item)=>sum+item.promptEvalTokens,0),
  totalRequestedTokens:attempts.reduce((sum,item)=>sum+item.requestedNumPredict,0),
  totalRequests:attempts.reduce((sum,item)=>sum+item.requests,0),
  totalRequestMs:attempts.reduce((sum,item)=>sum+item.requestMs,0)
 }
}

async function main(){
 const fixture=await fs.mkdtemp(path.join(root,'projects','.practice-web-counter-'))
 const started=performance.now(),progress=[],snapshotIds=[]
 let draft=null,saved=null,content=null,readBackVerified=false,sourceShape=null,behaviorChecksPassed=false,repairs=0
 const edit=editor(fixture)
 const signal=new AbortController().signal
 const verify=content=>{
  let phase='evaluating counter.js'
  try{
   const loaded={exports:{}}
   new vm.Script(content,{filename:'counter.js'}).runInNewContext({module:loaded,exports:loaded.exports})
   phase='inspecting module.exports'
   const moduleExports=loaded.exports
   const canInspect=moduleExports!==null&&(typeof moduleExports==='object'||typeof moduleExports==='function')
   sourceShape={
    moduleExportsType:typeof moduleExports,
    exportKeys:canInspect?Object.keys(moduleExports):[],
    createCounterType:null
   }
   phase='reading module.exports.createCounter'
   const make=moduleExports?.createCounter
   sourceShape.createCounterType=typeof make
   assert.equal(sourceShape.createCounterType,'function','module.exports.createCounter must be callable; observed export shape: '+JSON.stringify(sourceShape))
   phase='calling createCounter(5)'
   const counter=make(5)
   phase='initial get';assert.equal(counter.get(),5)
   phase='first increment';assert.equal(counter.increment(),6)
   phase='second increment';assert.equal(counter.increment(),7)
   phase='decrement';assert.equal(counter.decrement(),6)
   phase='reset to initial';assert.equal(counter.reset(),5)
   phase='get after reset';assert.equal(counter.get(),5)
   phase='negative initial decrement'
   const negative=make(-2);assert.equal(negative.decrement(),-3)
   phase='negative initial reset';assert.equal(negative.reset(),-2)
   behaviorChecksPassed=true
  }catch(error){
   throw new Error('Counter acceptance check failed at '+phase+': '+error.message+'; '+String(error.stack||'').split('\n').slice(0,4).join('\n'))
  }
 }
 const saveAndReadBack=async candidate=>{
  saved=await edit({action:'save',ticket:candidate.ticket,content:candidate.content})
  assert.ok(saved.snapshot,'a recovery snapshot must be created before saving')
  if(typeof saved.snapshot==='string')snapshotIds.push(saved.snapshot);else if(saved.snapshot?.id)snapshotIds.push(saved.snapshot.id)
  content=await fs.readFile(path.join(fixture,'counter.js'),'utf8')
  readBackVerified=content===candidate.content
  assert.equal(readBackVerified,true,'saved counter source must match the proposed bytes exactly')
 }
 try{
  draft=await edit({action:'create',file:'counter.js',instruction},signal,entry=>progress.push(entry))
  await saveAndReadBack(draft)
  try{verify(content)}catch(error){
   repairs=1
   draft=await edit({action:'edit',file:'counter.js',instruction:'Repair the existing counter module because these executable acceptance checks failed: '+error.message+'. '+"The CommonJS module must expose createCounter as a named property accessible as require(\"./counter.js\").createCounter; declare createCounter as a local function or const, then export that exact binding through the plain data-property object literal module.exports = { createCounter } (or exports.createCounter = createCounter). Do not use getter/setter properties for the export, and do not assign the function directly to module.exports. Inside createCounter, declare let value = initial in its own function scope; every method must read and write that local value, never an undeclared/global counter identifier. get returns the current value; increment/decrement update and return it; reset restores initial and returns it. Preserve working behavior and return the complete source."},signal,entry=>progress.push(entry))
   await saveAndReadBack(draft)
   verify(content)
  }
  console.log(JSON.stringify({
   benchmark:'counter module',model:'qwen3:4b',result:'PASS',
   durationMs:Math.round(performance.now()-started),bytes:Buffer.byteLength(content),
   sha256:crypto.createHash('sha256').update(content).digest('hex'),
   readBackVerified, snapshotIds, sourceShape,behaviorChecksPassed,repairAttempts:repairs,
   generation:summarizeGeneration(progress),
   checks:['initial value','repeated increment/decrement','reset to initial','negative initial value','CommonJS named export','recovery snapshot and exact read-back']
  }))
 }catch(error){
  console.error(JSON.stringify({
   benchmark:'counter module',model:'qwen3:4b',result:'FAIL',
   durationMs:Math.round(performance.now()-started),
   bytes:content===null?null:Buffer.byteLength(content),
   sha256:content===null?null:crypto.createHash('sha256').update(content).digest('hex'),
   readBackVerified,snapshotIds,sourceShape,behaviorChecksPassed,repairAttempts:repairs,
   generation:summarizeGeneration(progress),lastProgress:progress.at(-1)||null,error:error.message
  }))
  process.exitCode=1
 }finally{await fs.rm(fixture,{recursive:true,force:true})}
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1})
module.exports={summarizeGeneration};
