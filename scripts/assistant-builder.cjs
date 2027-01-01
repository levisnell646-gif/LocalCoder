const schema={type:'object',properties:{
 name:{type:'string'},role:{type:'string'},
 modes:{type:'array',items:{type:'object',properties:{command:{type:'string'},instruction:{type:'string'}},required:['command','instruction'],additionalProperties:false}}
},required:['name','role','modes'],additionalProperties:false}
const reserved=new Set('help exit reset files read search ask draft save discard'.split(' '))
function profile(data){
 const clean=(s,max)=>{
  if(typeof s!=='string'||!s.trim()||s.length>max||/[\x00-\x1f\x7f-\x9f]/.test(s))throw Error('Invalid profile text')
  return s.trim()
 }
 if(!Array.isArray(data?.modes)||!data.modes.length||data.modes.length>8)throw Error('Expected 1–8 modes')
 const used=new Set(reserved)
 const modes=data.modes.map(m=>{
  const command=clean(m.command,24).replace(/^\//,'').toLowerCase()
  if(!/^[a-z][a-z0-9-]*$/.test(command)||used.has(command))throw Error('Duplicate, reserved or invalid command '+command)
  used.add(command)
  return {command,instruction:clean(m.instruction,600)}
 })
 return {name:clean(data.name,50),role:clean(data.role,900),modes}
}
function render(data){
 const config=JSON.stringify(profile(data),null,2)
 return "// LocalCoder terminal assistant. Run with Node from this projects folder.\nconst profile = "+config+"\nmodule.exports = profile\nif (require.main === module) require('../scripts/assistant-runtime.cjs').start(profile).catch(error=>{console.error(error.message); process.exitCode=1})\n"
}
async function build(request,signal,progress=()=>{}){
 let feedback=''
 for(let attempt=1;attempt<=2;attempt++){
  progress({stage:'Designing terminal assistant',attempt,tokens:0,context:8192,budget:null})
  const r=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(90000)]),body:JSON.stringify({
   model:'qwen3:4b',stream:false,think:false,format:schema,options:{num_ctx:8192,temperature:0.1},
   messages:[{role:'system',content:'Design a local terminal assistant profile. Return name, concise role and 2 to 5 modes. Each mode has a unique lowercase command word and specific instruction for transforming user input. Built-ins already handle chat, memory, files and draft approvals. Never use these reserved mode names: '+[...reserved].join(', ')+'. Modes are text only. No shell, external tools or network.'},{role:'user',content:request+feedback}]
  })})
  if(!r.ok)throw Error('Ollama profile generation failed '+r.status)
  const result=await r.json()
  signal?.throwIfAborted()
  try{
   if(!result.done||result.done_reason==='length')throw Error('Incomplete profile')
   const source=render(JSON.parse(result.message.content))
   new (require('node:vm').Script)(source)
   progress({stage:'Assistant profile checked',attempt,tokens:result.eval_count||0,context:8192,budget:null})
   return source
  }catch(e){if(attempt===2)throw e;feedback='\nCorrect the profile: '+e.message.slice(0,140)}
 }
}
module.exports={profile,render,build}
