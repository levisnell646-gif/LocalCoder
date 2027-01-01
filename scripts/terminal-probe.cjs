// These functions are serialized into a sandboxed renderer and its worker.
// No Electron bridge, host files, credentials or live model requests.
function workerMain(program){
 const send=self.postMessage.bind(self)
 const output=(...args)=>send({out:args.join(' ').slice(0,1500)})
 const fail=e=>send({failure:String(e?.message||e).slice(0,300)})
 self.onunhandledrejection=e=>fail(e.reason)
 self.onerror=msg=>fail(msg)
 const files=new Map([['sample.txt','violet lantern']])
 const clean=name=>{
  name=String(name).replace(/^\.\/|^\/work\//,'')
  if(!/^[\w-][\w.-]*$/.test(name))throw Error('Virtual workspace: flat files only')
  return name
 }
 const fs={
  existsSync:n=>files.has(clean(n)),
  readFileSync(n){if(!files.has(clean(n)))throw Error('ENOENT');return files.get(clean(n))},
  readdirSync(){return [...files.keys()]},
  writeFileSync(n,s){n=clean(n);files.set(n,String(s));send({write:n})},
  promises:{}
 }
 for(const key of ['readFile','writeFile','readdir']){
  fs.promises[key]=async(...a)=>fs[key+'Sync'](...a)
  fs[key]=(...a)=>{const cb=a.pop();fs.promises[key](...a).then(v=>cb(null,v),cb).catch(fail)}
 }
 const events={},queue=[],stdin={isTTY:true},stdout={write:output}
 let question,closed=false
 const rl={
  on(k,fn){events[k]=fn;return rl},setPrompt(){},prompt(){},
  question(q,cb){output(q);question=cb},close(){if(!closed){closed=true;events.close?.();send({closed:true})}},
  [Symbol.asyncIterator](){return {next:()=>new Promise(resolve=>queue.push(resolve))}}
 }
 stdin.on=rl.on
 self.onmessage=async e=>{
  try{
   const line=e.data
   if(closed)return
   if(question){const cb=question;question=null;await cb(line)}
   else if(queue.length)queue.shift()({value:line,done:false})
   else if(events.line)await events.line(line)
   else if(events.data)await events.data(line+'\n')
   else throw Error('No input handler for this turn. readline.question consumes one line only. Keep listening after every command until exit.')
  }catch(err){fail(err)}
 }
 const proc={stdin,stdout,stderr:stdout,argv:['node','draft.cjs'],env:{},cwd:()=>'/work',exit(code=0){if(code)fail('exit '+code);rl.close()}}
 const path={join:(...x)=>x.join('/'),resolve:(...x)=>x.join('/'),basename:x=>x.split('/').pop(),sep:'/'}
 const modules={fs,'fs/promises':fs.promises,path,process:proc,readline:{createInterface:()=>rl},'readline/promises':{createInterface:()=>({...rl,question:q=>new Promise(cb=>rl.question(q,cb))})}}
 const mod={exports:{}}
 function load(id){
  id=id.replace(/^node:/,'')
  if(!Object.hasOwn(modules,id)){fail('Unsupported sandbox module '+id);throw Error('Blocked module')}
  return modules[id]
 }
 load.main=mod
 async function localFetch(url,opts){
  const u=new URL(url)
  if(!/^http:\/\/(localhost|127\.0\.0\.1):11434\/api\/(chat|generate)$/.test(u.href)||opts?.method?.toUpperCase()!=='POST')throw Error('Only fixture Ollama POST requests supported')
  const data=JSON.parse(opts.body)
  const chat=u.pathname==='/api/chat'
  if(!data.model||!(chat?Array.isArray(data.messages)&&data.messages.length:data.prompt))throw Error('Invalid Ollama request')
  send({request:true})
  const reply=chat?{message:{role:'assistant',content:'fixture-reply'}}:{response:'fixture-reply'}
  return Response.json({...reply,done:true})
 }
 try{
  const ret=program(load,mod,mod.exports,proc,{log:output,error:output,warn:output,info:output},localFetch)
  Promise.resolve(ret).catch(fail)
 }catch(e){fail(e)}
 send({ready:true})
}
function interact(code,inputs){
 return new Promise(resolve=>{
  const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}))
  const worker=new Worker(url)
  const turns=[],startup={out:''}
  let current=startup,index=0,finished=false,timer,closed=false,count=0
  function finish(failure){
   if(finished)return
   finished=true;clearTimeout(timer);clearTimeout(deadline)
   worker.terminate();URL.revokeObjectURL(url)
   resolve({failure,startup,turns})
  }
  const deadline=setTimeout(()=>finish('Terminal timeout'),5000)
  function advance(){
   if(finished)return
   if(index===inputs.length)return finish('')
   if(closed)return finish('Program closed before all inputs')
   current={out:'',writes:[],requests:0};turns.push(current)
   worker.postMessage(inputs[index++])
   timer=setTimeout(advance,240)
  }
  worker.onerror=e=>finish(e.message||'Worker startup failed')
  worker.onmessage=({data:m})=>{
   if(++count>180)return finish('Excessive output')
   if(m.failure)return finish(String(m.failure))
   if(m.closed)closed=true
   if(m.out)current.out=(current.out+String(m.out)+'\n').slice(-3000)
   if(m.write||m.request){
    if(current===startup)return finish('Unexpected startup file write or API call')
    if(m.write)current.writes.push(m.write)
    if(m.request)current.requests++
   }
   if(m.ready&&!timer)timer=setTimeout(advance,100)
  }
 })
}
function validate(steps){
 if(!Array.isArray(steps)||!steps.length||steps.length>10||steps.some(s=>!s||typeof s.input!=='string'||typeof s.expect!=='string'||(s.write!==undefined&&typeof s.write!=='string')))throw Error('Use 1–10 terminal steps with input and expect strings')
 if(!steps.some(s=>s.expect.trim()||s.write))throw Error('Terminal checks need expected output or a write')
 return steps
}
async function run(wc,source,steps){
 validate(steps)
 const worker='('+workerMain.toString()+')(function(require,module,exports,process,console,fetch){\n'+source+'\n})'
 const code='('+interact.toString()+')('+JSON.stringify(worker)+','+JSON.stringify(steps.map(s=>s.input))+')'
 const result=await wc.executeJavaScriptInIsolatedWorld(1210,[{code}])
 if(result.failure)return 'Terminal turn '+result.turns.length+': '+result.failure.slice(0,300)
 for(const [i,s] of steps.entries()){
  const t=result.turns[i],prefix='Terminal input '+JSON.stringify(s.input)+': '
  if(!t)return prefix+'missing response'
  if(t.writes.length!==(s.write?1:0)||s.write&&t.writes[0]!==s.write)return prefix+'unexpected virtual writes '+JSON.stringify(t.writes).slice(0,120)+' expected '+(s.write||'none')
  if(s.expect.includes('fixture-reply')&&!t.requests)return prefix+'no fixture API request'
  if(!t.out.includes(s.expect))return prefix+'expected '+JSON.stringify(s.expect)+' got '+JSON.stringify(t.out.slice(0,180))
 }
 return ''
}
module.exports={run,validate}
