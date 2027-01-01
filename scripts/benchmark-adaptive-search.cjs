'use strict';
const fs=require('node:fs'),path=require('node:path');
const {OllamaModel}=require('../src/agent/ollama-model');
const policy=require('../src/agent/adaptive-search');
const {generateCandidatesFromModel,generateAndEvaluateRepairs}=require('../src/agent/candidate-repair');
async function main(){
 const root=fs.mkdtempSync(path.resolve('.adaptive-fixture-'));
 const source='exports.total = a => a.reduce((sum,x)=>sum-x,0);';
 const request='Repair total(a) in totals.js to sum signed numbers, returning zero for empty arrays. Preserve the named CommonJS export. Only edit totals.js.';
 const model=new OllamaModel({model:'qwen3.5:4b',timeoutMs:65000});
 try{
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'local-test',scripts:{test:'node --test'}}));
  fs.writeFileSync(path.join(root,'totals.js'),source);
  fs.writeFileSync(path.join(root,'totals.test.js'),"require('node:test')('sum',()=>{const {total}=require('./totals');for(const [a,b] of [[[],0],[[4,-1],3],[[-2,-1],-3],[[3,5,7],15]])require('node:assert/strict').equal(total(a),b)})");
  const start=Date.now();
  await policy.run(model,request,{},async()=>{
   const state=policy.current(model);
   if(!state)throw Error('Enable LOCALCODER_ADAPTIVE=1');
   const generated=await policy.search(generateCandidatesFromModel,{model,request,files:[{path:'totals.js',content:source}],failureDetails:'total([4,-1]) expected 3, got -3'},state,()=>90000-(Date.now()-start));
   const outcome=await generateAndEvaluateRepairs({root,rawCandidates:generated.candidates,commands:['npm test'],baselineChecks:{'npm test':false},rejectTestEdits:true});
   const report={state,elapsed:Date.now()-start,distinct:outcome.candidates.length,errors:generated.errors,checks:outcome.evaluations.map(x=>({verified:x.verified,sandboxed:x.checks.length>0&&x.checks.every(c=>c.sandboxed),reasons:x.rejectionReasons})),selected:!!outcome.selected,sourcePreserved:fs.readFileSync(path.join(root,'totals.js'),'utf8')===source};
   fs.writeFileSync('.adaptive-search-'+start+'.json',JSON.stringify(report),{flag:'wx'});console.log(report);
   if(!report.selected||!report.sourcePreserved||report.distinct<2)process.exitCode=1;
   return report;
  });
 }finally{fs.rmSync(root,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1});
