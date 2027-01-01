const test=require('node:test'), assert=require('node:assert/strict');
const {plan,repair,search,run,current}=require('../src/agent/adaptive-search');
const fast='qwen3.5:4b',deep='qwen3.5:9b', request='update a.js b.js c.js';
test('routing respects availability and time',()=>{
 assert.equal(plan(request,[deep]).model,deep);
 assert.equal(plan(request,[]).model,fast);
 assert.equal(plan(request,[deep],2000).model,fast);
 const s=plan('fix typo',[deep]);assert.equal(s.model,fast);
 assert.equal(repair(s,68000),2);assert.equal(s.model,deep);
 assert.equal(repair(s,10000),1);
});
test('search asks for distinct strategies when the batch is short',async()=>{
 const prompts=[];
 const out=await search(async a=>{prompts.push(a.strategy.guidance);return {candidates:[{summary:a.strategy.guidance,changes:[{path:"a.js",content:"exports.x="+prompts.length}]}]}},{},plan('fix typo',[deep]),()=>60000);
 assert.equal(out.candidates.length,2);assert.notEqual(prompts[0],prompts[1]);
});
test('short deadline limits generation to one',async()=>{
 const out=await search(async a=>({candidates:[{summary:"fix",changes:[{path:"a.js",content:String(a.maxCandidates)}]}]}),{},plan(request,[]),()=>8000);
 assert.equal(out.candidates[0].changes[0].content,"1");
});
test('concurrent requests keep model decisions separate',async t=>{
 const old=process.env.LOCALCODER_ADAPTIVE;
 t.after(()=>{if(old===undefined)delete process.env.LOCALCODER_ADAPTIVE;else process.env.LOCALCODER_ADAPTIVE=old});
 process.env.LOCALCODER_ADAPTIVE='1';
 t.mock.method(globalThis,'fetch',async()=>({json:async()=>({models:[{name:deep}]})}));
 const adapter={model:fast,baseUrl:'http://127.0.0.1:11434'};
 const routes=await Promise.all([request,'fix typo'].map(q=>run(adapter,q,{},async()=>{await Promise.resolve();return current(adapter).model})));
 assert.deepEqual(routes,[deep,fast]);assert.equal(current(adapter),null);
});