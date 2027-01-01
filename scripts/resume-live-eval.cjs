'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {TASKS:base,runTask,checkOllama,summarize}=require('./benchmark-suite');
const group=process.argv[3]||'baseline';
if(!['baseline','heldout'].includes(group))throw Error('Unknown suite');
const TASKS=group==='heldout'?require('./heldout-eval.cjs').TASKS:base;
const root=path.resolve(__dirname,'..');
function fingerprint(){
 const hash=crypto.createHash('sha256');
 if(process.env.LOCALCODER_ADAPTIVE==='1')hash.update('adaptive-routing-v1');
 for(const folder of ['src','scripts','tests']){
  const base=path.join(root,folder);
  for(const name of fs.readdirSync(base,{recursive:true}).sort()){
   if(!/\.(?:[cm]?js|json|html|css|ts)$/.test(name))continue;
   const p=path.join(base,name);
   if(!fs.lstatSync(p).isFile()||path.relative(root,fs.realpathSync(p)).startsWith('..'))continue;
   hash.update(JSON.stringify([folder,name,fs.statSync(p).size])).update(fs.readFileSync(p));
  }
 }
 return hash.digest('hex');
}
async function main(){
 const model=process.argv[4]||'qwen3.5:4b';
 if(!['qwen3.5:4b','qwen3.5:9b','qwen2.5-coder:7b'].includes(model))throw Error('Unknown model');
 const profile=process.argv[5]||'standard';
 if(!['standard','connector'].includes(profile))throw Error('Unknown timing profile');
 const timeoutMs=profile==='connector'?100000:150000, mode='live';
 const hash=fingerprint();
 const dir=path.join(root,'.lc-eval-'+hash.slice(0,16)+'-'+group+'-'+model.split(':')[1]+(profile==='standard'?'':'-100s'));
 if(!fs.existsSync(dir))fs.mkdirSync(dir);
 if(fs.lstatSync(dir).isSymbolicLink()||!fs.statSync(dir).isDirectory())throw Error('Invalid checkpoint directory');
 const results=[];
 const limit=process.argv[2]==='next'?1:process.argv[2]==='batch'?TASKS.length:0;
 let ran=0;
 for(const task of TASKS){
  if(!/^[a-z0-9-]+$/.test(task.id))throw Error('Invalid task ID');
  const file=path.join(dir,task.id+'.json');
  if(fs.existsSync(file)){
   if(fs.lstatSync(file).isSymbolicLink())throw Error('Invalid checkpoint');
   const c=JSON.parse(fs.readFileSync(file,'utf8'));
   if(c.timeoutMs!==timeoutMs||c.hash!==hash||c.result.id!==task.id||c.result.model!==model||c.result.mode!==mode||typeof c.result.passed!=='boolean')throw Error('Mismatched checkpoint');
   results.push(c.result);
  }else if(ran<limit){
   console.error('Evaluating '+group+' '+task.id);
   await checkOllama(model);
   const result=await runTask(task,{mode,model,timeoutMs});
   if(fingerprint()!==hash)throw Error('Source changed during run');
   const tmp=file+'.'+crypto.randomUUID()+'.tmp';
   fs.writeFileSync(tmp,JSON.stringify({hash,timeoutMs,finishedAt:new Date().toISOString(),result}),{flag:'wx'});
   fs.linkSync(tmp,file);fs.unlinkSync(tmp);
   results.push(result);ran++;
   console.log(task.id,result.passed,result.elapsedMs);
  }
 }
 const s=results.length?summarize(results):{};
 console.log(JSON.stringify({group,model,hash,profile,timeoutMs,timeouts:results.filter(t=>t.stages?.some(s=>s.status==='timeout')).map(t=>t.id),completed:results.length,total:TASKS.length,first:s.firstAttemptSuccess,passed:s.passed,regressions:s.regressions,falseClaims:s.falseCompletionClaims,failed:results.filter(t=>!t.passed).map(t=>t.id)}));
}
main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1});
