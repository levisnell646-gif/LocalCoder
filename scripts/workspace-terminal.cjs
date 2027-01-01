'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const os=require('node:os')
const {execFile}=require('node:child_process')
const history=[]
function automatic(file){
 return typeof file==='string' && file.length<220 &&
 /^projects\/(?:[a-z0-9][a-z0-9_-]*\/){0,5}[a-z0-9][a-z0-9_-]*\.(?:js|cjs|mjs|html|css|md|txt|py|json)$/i.test(file) &&
 !/(?:^|\/)(?:test(?:s|[-_][^/]*)?|node_modules|permissions|conftest|sitecustomize|usercustomize|setup|package(?:-lock)?|agents|backup|src|scripts|dist|build|vendor)(?:[./])|credential|secret|password|token|private|backup|\.env|(?:^|\/)(?:con|prn|aux|nul|com\d|lpt\d)[./]/i.test(file)
}
function log(action,status){
 history.unshift(new Date().toISOString()+' '+action+' '+status)
 history.length=Math.min(history.length,30)
}
async function draft(editor,payload,signal,progress){
 const append=payload.action==='append'
 const auto=payload.autoSave===true&&automatic(payload.file)&&
   (append||['create','edit'].includes(payload.action))&&
   typeof payload.instruction==='string'&&payload.instruction.trim()
 if(append&&!auto)throw Error('Append requires auto-save and a permitted projects/ file.')
 const result=await editor(append?{action:'edit',file:payload.file}:payload,signal,progress)
 if(!auto)return result
 const content=append?result.before+(result.before&&!result.before.endsWith('\n')?'\n':'')+payload.instruction:result.content
 if(signal.aborted){await editor({action:'discard',ticket:result.ticket});signal.throwIfAborted()}
 const saved=await editor({action:'save',ticket:result.ticket,content},signal)
 log(payload.action+' '+payload.file,saved.unchanged?'unchanged':'verified')
 return {...saved,automatic:true,file:payload.file}
}
async function source(root,file){
 if(!/^(?:src|scripts|projects)\/(?:[a-z0-9_-]+\/){0,5}[a-z0-9_-]+\.[cm]?js$/i.test(file)||/secret|token|password|credential|private|node_modules|backup|(?:^|\/)(?:con|prn|aux|nul|com\d|lpt\d)[./]/i.test(file))throw Error('Use a relative JS file in src, scripts or projects.')
 let p=await fs.realpath(root)
 for(const part of file.split('/')){
   p=path.join(p,part)
   if((await fs.lstat(p)).isSymbolicLink()||await fs.realpath(p)!==p)throw Error('Linked or aliased file blocked.')
 }
 const stat=await fs.stat(p)
 if(!stat.isFile()||stat.nlink!==1||stat.size>200000)throw Error('Unsafe or oversized file.')
 return fs.readFile(p,'utf8')
}
async function run(root,command,signal){
 if(typeof command!=='string'||command.length>240)throw Error('Invalid action')
 signal.throwIfAborted()
 if(command==='history')return history.join('\n')||'No recent actions.'
 if(command==='status'){
   const gb=n=>(n/1073741824).toFixed(1)
   let models='Ollama unavailable'
   try{
     const r=await fetch('http://127.0.0.1:11434/api/ps',{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(3000)])})
     models=(await r.json()).models.slice(0,5).map(m=>String(m.name).slice(0,80)+' · '+gb(m.size_vram)+' GiB model VRAM · '+m.context_length+' context').join('\n')||'No Ollama model loaded'
   }catch{signal.throwIfAborted()}
   const endpoints=await Promise.all([8000,8080].map(async port=>{
     try{
       const r=await fetch('http://127.0.0.1:'+port+'/v1/models',{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(2000)])})
       const list=(await r.json()).data
       return 'Port '+port+' · '+list.slice(0,3).map(m=>String(m.id).slice(0,70)+(Number.isInteger(m.max_model_len)?' · '+m.max_model_len+' context':'')).join(', ')
     }catch{signal.throwIfAborted();return 'Port '+port+' · unavailable'}
   }))
   models+='\n'+endpoints.join('\n')
   log('status','read')
   return [process.version,os.cpus()[0]?.model,gb(os.freemem())+' / '+gb(os.totalmem())+' GiB RAM free',models].join('\n')
 }
 const match=command.match(/^check ([a-z0-9_./-]+)$/i)
 if(!match)throw Error('Allowed: status, history, check projects/name.js. Use /test for reviewed tests.')
 const file=match[1], code=await source(root,file)
 signal.throwIfAborted()
 return new Promise((resolve,reject)=>{
   const args=['--check']
   if(file.endsWith('.mjs'))args.push('--input-type=module')
   const child=execFile(process.execPath,args,{cwd:root,env:{SystemRoot:process.env.SystemRoot||''},windowsHide:true,timeout:8000,maxBuffer:16384,signal},(err,out,stderr)=>{
     log(command,err?'failed':'passed')
     if(signal.aborted)return reject(signal.reason)
     if(!err)return resolve('Syntax passed: '+file)
     const line=stderr.match(/\[stdin\]:(\d+)/)?.[1]
     resolve(line?'Syntax error in '+file+' at line '+line:'Syntax check failed or timed out.')
   })
   child.stdin.on('error',()=>{})
   child.stdin.end(code)
 })
}
module.exports={run,draft,automatic,log}
