'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {buildAutonomousAcceptanceEvidence}=require('../src/agent/agent-runtime');
test('specific failure descriptions still require a prior failed run, clean rerun and preserved tests',()=>{
  const obj={originalRequest:'Diagnose failing tests and fix the implementation without editing tests.',
    acceptanceCriteria:[{id:'fix',description:'The implementation has been modified to resolve the specific failure observed in the test suite.'}]};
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
 for(const phrase of ['identified root cause of the test failure','specific root cause identified from the failing test suite']){
 obj.acceptanceCriteria[0].description='The implementation has been modified to resolve the '+phrase+'.';
 assert.ok(proof(trace));
 }
  assert.ok(!proof(trace.filter(o=>o.tool!=='run_tests')));
  assert.ok(!proof(trace,false));
  assert.ok(!proof([...trace,obs('test_write_audit',{changed:true})]));
});



test('duplicate sorting evidence requires a successful typed verifier',()=>{
 const objective={originalRequest:'Sort data',acceptanceCriteria:[{id:'sort',description:'sorter correctly sorts arrays containing duplicate values'}]};
 function verify(passed,kind='sortedCopy'){
 const obs=[{type:'tool_result',tool:'requirement_oracle',result:{criteria:[{kind,functionName:'sorter',passed,assertionCount:6,evidence:'executed'}]}}];
 return buildAutonomousAcceptanceEvidence(objective,obs,[{command:'npm test',passed:true,output:'ℹ tests 2'}]).some(x=>x.status==='passed');
 }
 assert.ok(verify(true));assert.ok(!verify(false));assert.ok(!verify(true,'other'));
});
test('routing uses available deep model for grid and simultaneous repairs within budget',()=>{
 const {plan}=require('../src/agent/adaptive-search');
 for(const q of ['4-directionally connected cells','Fix both functions']){
 assert.equal(plan(q,['qwen3.5:9b']).model,'qwen3.5:9b');
 if(q.includes('connected'))assert.equal(plan(q,['qwen3.5:9b'],100000).model,'qwen3.5:4b');
 assert.equal(plan(q,['qwen3.5:9b'],5000).model,'qwen3.5:4b');
 }
});
test('rounding advice is limited to relevant requests',()=>{
 const {taskAdvice}=require('../src/agent/ollama-model');
 assert.match(taskAdvice('round to two decimals'),/unrounded/);
 assert.equal(taskAdvice('write a greeting'),'');
});
test('explicit item pricing arithmetic checks unrounded totals and default rates',()=>{
 const {evaluateContract,deriveRequirementContracts}=require('../src/agent/requirement-oracle');
 const [c]=deriveRequirementContracts('Implement invoice(items, taxRate = 0). subtotal = sum of price * quantity. tax = subtotal * taxRate. total = round((subtotal + tax) * 100) / 100. Return subtotal and tax rounded to 2 decimals and zeros for an empty array.');
 assert.equal(c.kind,'pricedItems');
 assert.deepEqual(evaluateContract(c,[[{price:7,quantity:5}]]).expected,{subtotal:35,tax:0,total:35});
 assert.deepEqual(evaluateContract(c,[[{price:1.234,quantity:2}],0.08]).expected,{subtotal:2.47,tax:0.2,total:2.67});
 assert.equal(deriveRequirementContracts('Implement invoice(items, rate) using discounts.').length,0);
});
test('grid examples distinguish isolated starts from connected crosses',()=>{
 const {evaluateContract}=require('../src/agent/requirement-oracle');
 const fill=g=>evaluateContract({kind:'fill4'},[g,1,1,3]).expected;
 assert.deepEqual(fill([[1,2,1],[2,2,2],[1,2,1]]),[[1,3,1],[3,3,3],[1,3,1]]);
 assert.deepEqual(fill([[2,1,2],[1,2,1],[2,1,2]]),[[2,1,2],[1,3,1],[2,1,2]]);
});
test('local grid variables expose incorrect isolated fill expectations before staging',()=>{
 const {diagnoseGeneratedTestExpectations}=require('../src/agent/requirement-oracle');
 const request='Implement paint(grid,row,col,color). Change all four-directionally connected cells of the same original color. Return the modified grid.';
 const check=expected=>diagnoseGeneratedTestExpectations(request,{'paint.test.js':'function example(){const g=[[1,1],[1,2]]; const got=paint(g,1,1,3); assert.deepEqual(got,'+expected+')}'}).mismatches.length;
 assert.equal(check('[[3,3],[3,3]]'),1);
 assert.equal(check('[[1,1],[1,3]]'),0);
});