'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {isolatedVerify}=require('../scripts/isolated-verify.cjs');
const {TASKS}=require('../scripts/benchmark-suite');
const {runRequirementOracle}=require('../src/agent/requirement-oracle');
const {buildAutonomousAcceptanceEvidence}=require('../src/agent/agent-runtime');
const {verifyAcceptanceEvidence}=require('../src/agent/orchestrator');
const {requestedTestsIssue}=require('../src/agent/repair-evidence');
const {wordProof,reexportProof}=require('../src/agent/contract-proof');
const task=id=>TASKS.find(t=>t.id===id);
function fixture(t,id) {
  const root=fs.mkdtempSync(path.join(__dirname,'..','.lc-probe-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const item=task(id);
  const files=new Map();
  const write=(f,s)=>{fs.writeFileSync(path.join(root,f),s);files.set(f,s)};
  for (const [f,s] of Object.entries(item.fixture)) write(f,s);
  for (const change of item.mock.changes) write(change.path,change.content);
  return {root,files,write,request:item.request};
}
test('HTTP verifier records a late uncaught error, a hang and a clean follow-up independently', async t=>{
  const id='api-local-fixture-client';
  const f=fixture(t,id);
  const good=f.files.get('api.js');
  f.write('api.js',good+'\nsetImmediate(()=>{throw Error("late request error")})');
  const failure=await isolatedVerify('baseline',id,0,f.root);
  assert.equal(failure.passed,false);
  assert.match(failure.details[0],/late request error/);
  f.write('api.js',good+'\nsetInterval(()=>{},5000)');
  assert.match((await isolatedVerify('baseline',id,0,f.root,500)).details[0],/timeout/);
  f.write('api.js',good);
  assert.equal((await isolatedVerify('baseline',id,0,f.root)).passed,true);
});
for (const [id,file,bad,descriptions] of [
 ['algorithm-flood-fill','floodfill.js','exports.floodFill=(g,r,c,v)=>{const x=g[r][c];return g}',[]],
 ['algorithm-rotate-array','rotate-array.js','exports.rotate=(a,k)=>a.slice(-k).concat(a.slice(0,-k))',['The rotate function in rotate-array.js correctly rotates the input array to the right by k steps.']],
 ['algorithm-merge-sort','merge-sort.js','exports.mergeSort=a=>a.sort((a,b)=>a-b).slice()',['The mergeSort function does not modify the original input array.']],
 ['algorithm-binary-search','binary-search.js','exports.binarySearch=(a,x)=>a.length?a.indexOf(x):0',['The implementation returns -1 when the input array is empty.']],
 ['app-password-validator','password.js','exports.validatePassword=p=>({valid:true,errors:""})',['The validatePassword function returns an object containing a boolean property valid and an array property errors.','The validation logic correctly identifies passwords with length less than 8 as invalid.','The validation logic correctly identifies passwords without uppercase letters as invalid.']]
]) test('independent positive and negative checks for '+id,async t=>{
  const f=fixture(t,id);
  const result=await runRequirementOracle(f);
  assert.equal(result.attempted,true);
  assert.equal(result.passed,true,JSON.stringify(result.criteria));
  const observations=[{type:'tool_result',tool:'requirement_oracle',result}];
  const checks=[{command:'node --test',passed:true}];
  const objective={originalRequest:f.request,acceptanceCriteria:descriptions.map((description,i)=>({id:String(i),description}))};
  const evidence=buildAutonomousAcceptanceEvidence(objective,observations,checks);
  assert.equal(verifyAcceptanceEvidence(objective,evidence,checks,observations).complete,true,JSON.stringify(evidence));
  f.write(file,bad);
  const negative=await runRequirementOracle(f);
  assert.equal(negative.passed,false);
  if (id.includes('flood')) assert.ok(negative.criteria[0].failures.some(x=>x.args[1]===-1));
});
const verified=(path,content)=>({result:{path,verified:true,content}});
test('word count requires a full source and exact output',()=>{
  const req='Count words in a.txt by whitespace in b.txt';
  const desc='b.txt contains a single integer representing the total number of whitespace-separated words in a.txt';
  const input={type:'tool_result',tool:'read_file',result:{path:'a.txt',content:'\tred  green\nblue'}};
  const proof=value=>wordProof(desc,req,[input],new Map([['b.txt',verified('b.txt',value)]]));
  assert.equal(proof('3'),'3');
  assert.equal(proof('13'),null);
  input.result.truncated=true;
  assert.equal(proof('3'),null);
});
test('all re-export bindings must originate in the specified sources',()=>{
  const m=new Map();
  const add=(name,src)=>m.set(name,verified(name,src));
  add('a.js','function a(){} module.exports={a};');
  add('b.js','function b(){} module.exports={b};');
  const check=src=>{add('c.js',src);return reexportProof('c.js re-exports all functions from a.js and b.js.',m)};
  const src="const {a}=require('./a'); const {b}=require('./b'); module.exports={a,b};";
  assert.equal(check(src),src);
  assert.equal(check(src.replace('./b','./a')),null);
  assert.equal(check(src.replace('{a,b}','{a}')),null);
});
test('separate scenarios in a DOM test request are checked before apply',()=>{
  const req=task('dom-render-list').request;
  const issue=n=>requestedTestsIssue(req,new Map([['render.test.js',"test('one',()=>{});".repeat(n)]]));
  assert.ok(issue(2));
  assert.equal(issue(3),null);
});
test('guard detects a grid read before bounds checks and literal expectations crossing colors',()=>{
  const {checkGridAccess,diagnoseGeneratedTestExpectations}=require('../src/agent/requirement-oracle');
  const req=task('algorithm-flood-fill').request;
  const unsafe='function floodFill(g,r,c,v){ const color=g[r][c]; return g; }';
  assert.throws(()=>checkGridAccess(req,new Map([['floodfill.js',unsafe]])),/validating the starting row/);
  assert.doesNotThrow(()=>checkGridAccess(req,new Map([['floodfill.js',unsafe.replace('const color','if(!g[r])return g; const color')]])));
  const report=diagnoseGeneratedTestExpectations(req,new Map([['fill.test.js','assert.deepEqual(floodFill([[1,2,1],[2,2,1]],0,0,9),[[9,2,9],[2,2,9]])']]));
  assert.deepEqual(report.mismatches[0].expectedByRequirement,[[9,2,1],[2,2,1]]);
});
test('HTTP test preflight rejects premature cleanup and unmatched error wording',()=>{
  const {checkHttpTests}=require('../src/agent/return-contract');
  const req=task('api-local-fixture-client').request;
  const check=content=>checkHttpTests(req,[{path:'api.test.js',content},{path:'api.js',content:"throw new Error('HTTP '+status)"}]);
  assert.throws(()=>checkHttpTests(req,[{path:'client.js',content:"http.get(url, callback)"}]),/ClientRequest/);
  assert.throws(()=>check("const test=require('node:test'); try { test('a',async()=>{}) } finally {server.close()}"),/cleanup/);
  assert.throws(()=>check("assert.ok(err.message.includes('HTTP error'))"),/prefix/);
  assert.doesNotThrow(()=>check("const test=require('node:test'); test('a',async()=>{try { await load() } finally { server.close() }})"));
});
test('short repair budget restricts the schema and token cap together',async()=>{
  const {generateCandidatesFromModel}=require('../src/agent/candidate-repair');
  let opts;
  await generateCandidatesFromModel({model:{chat:async(_,o)=>{opts=o;return {candidates:[]}}},request:'Repair',maxCandidates:1});
  assert.equal(opts.format.properties.candidates.maxItems,1);
  assert.equal(opts.options.num_predict,1600);
  assert.equal(opts.think,false);
});
test('root cause paraphrases still require a prior failed run, clean rerun and preserved tests',()=>{
  const obj={originalRequest:'Diagnose failing tests and fix the implementation without editing tests.',
    acceptanceCriteria:[{id:'fix',description:'The implementation has been modified to resolve the root cause of the test failures.'}]};
  const obs=(tool,result)=>({type:'tool_result',tool,result});
  const trace=[
    obs('read_file',{path:'total.js',content:'function total(a,b) { return a-b; }'}),
    obs('run_tests',{passed:false,command:'npm test'}),
    obs('test_write_audit',{changed:false}),
    obs('file_write_audit',{appliedPaths:['total.js']}),
    obs('read_back_after_apply',{path:'total.js',verified:true,content:'function total(a,b) { return a+b; }'})
  ];
  const proof=(records,passed=true)=>buildAutonomousAcceptanceEvidence(obj,records,[{command:'npm test',passed,output:'ℹ tests 2'}]).some(e=>e.status==='passed');
  assert.ok(proof(trace));
  assert.ok(!proof(trace.filter(o=>o.tool!=='run_tests')));
  assert.ok(!proof(trace,false));
  assert.ok(!proof([...trace,obs('test_write_audit',{changed:true})]));
});


