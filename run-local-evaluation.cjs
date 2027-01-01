'use strict';
// Foreground only. Serial execution avoids concurrent Ollama model loads.
const {spawnSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const runner=path.join(__dirname,'scripts','resume-live-eval.cjs');
const model=process.argv[2]||'qwen3.5:4b';
const profile=process.argv[4]||'standard';
if(!['standard','connector'].includes(profile))throw Error('Unknown timing profile');
const maximum=Number(process.argv[3]||100);
if(!['qwen3.5:4b','qwen3.5:9b','qwen2.5-coder:7b'].includes(model)||!Number.isInteger(maximum)||maximum<0||maximum>100)throw Error('Choose a supported model and count 0..100');
let remaining=maximum,hash;
function invoke(op,group){
 const p=spawnSync(process.execPath,[runner,op,group,model,profile],{cwd:__dirname,encoding:'utf8',windowsHide:true,timeout:360000,maxBuffer:1048576});
 if(p.error||p.status!==0)throw Error(group+' '+op+' '+(p.error?.message||p.stderr?.slice(0,4000)||'Incomplete run'));
 const result=JSON.parse(p.stdout.trim().split(/\r?\n/).at(-1));
 if(hash&&hash!==result.hash)throw Error('Revision changed; refusing to combine scores');
 hash=result.hash;
 return result;
}
const reports=[];
for(const group of ['baseline','heldout']){
 let state=invoke('status',group);
 while(remaining>0&&state.completed<state.total){
   const next=invoke('next',group);
   if(next.completed!==state.completed+1)throw Error('Unexpected progress; check for concurrent evaluations');
   state=next;remaining--;
   console.log(group,state.completed+'/'+state.total,'verified',state.passed,'false claims',state.falseClaims);
 }
 reports.push(state);
}
console.log(JSON.stringify(reports));
