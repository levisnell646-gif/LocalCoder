async function configure(env=process.env,request=fetch){
 const base='http://127.0.0.1:8080/v1'
 const headers={'content-type':'application/json'}
 if(env.LOCALAI_API_KEY)headers.authorization='Bearer '+env.LOCALAI_API_KEY
 async function call(path,body){
  const r=await request(base+path,{redirect:'error',headers,signal:AbortSignal.timeout(body?90000:5000),...(body?{method:'POST',body:JSON.stringify(body)}:{})})
  if(!r.ok)throw Error('LocalAI HTTP '+r.status)
  return r.json()
 }
 const models=(await call('/models')).data.map(x=>x.id).filter(Boolean)
 if(!models.length)throw Error('Install a chat model at http://127.0.0.1:8080 first.')
 const coder=env.LOCALAI_CODER_MODEL||models.find(x=>/coder/i.test(x))||(models.length===1?models[0]:null)
 const review=env.LOCALAI_REVIEW_MODEL||coder
 for(const model of new Set([coder,review])){
  if(!models.includes(model))throw Error('Choose LOCALAI_CODER_MODEL and LOCALAI_REVIEW_MODEL from '+models.join(', '))
  const r=await call('/chat/completions',{model,stream:false,temperature:0,response_format:{type:'json_object'},messages:[{role:'user',content:'Return JSON only: {"ready":true}'}]})
  const c=r.choices?.[0]
  if(c?.finish_reason!=='stop'||JSON.parse(c.message.content).ready!==true)throw Error('JSON inference check failed for '+model)
 }
 Object.assign(env,{LOCALCODER_BACKEND:'localai',LOCALAI_CODER_MODEL:coder,LOCALAI_REVIEW_MODEL:review})
 return {coder,review}
}
module.exports=configure
if(require.main===module)configure().then(({coder,review})=>{
 process.env.LOCALCODER_PORT||='3183'
 const port=Number(process.env.LOCALCODER_PORT)
 require('./local-chat.cjs').listen(port,'127.0.0.1',()=>console.log('LocalCoder http://127.0.0.1:'+port+' · --plan LocalAI '+coder+' / '+review+' · ordinary chat Ollama'))
}).catch(e=>{console.error(e.cause?.code==='ECONNREFUSED'?'Start LocalAI on 127.0.0.1:8080 first.':e.message);process.exitCode=1})
