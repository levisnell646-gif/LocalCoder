const test=require('node:test'),assert=require('node:assert/strict');
const {runRequirementOracle}=require('../src/agent/requirement-oracle');
const run=propertyOptions=>runRequirementOracle({request:'Implement function square(n) which returns the number multiplied by itself.',files:{'square.js':'function square(n) {}'},propertyOptions,verify:async(r,f,items)=>items.map(a=>({...a,actual:Math.abs(a.args[0])>=30?0:a.expected,passed:Math.abs(a.args[0])<30}))});
test('shrink and replay a failing square',async()=>{
 const first=await run({}); const p=first.criteria[0].property;
 assert.equal(first.passed,false);assert.ok(p.shrinks>0);assert.equal(Math.abs(p.counterexample.args[0]),30);
 assert.deepEqual((await run({seed:p.seed,path:p.path})).criteria[0].property.counterexample.args,p.counterexample.args);
});
test('property runner supports reference and metamorphic cases',async()=>{
 for(const kind of ['indexSearch','rotateRight','validationShape']){
 const report=await require('../src/agent/contract-properties').check({kind,functionName:'f'},null,async items=>items.map(a=>({...a,passed:true})));
 assert.equal(report.runs,10);assert.ok(report.checks.length>0);
 }
});
test('saved minimal counterexample is checked first on the next revision',async()=>{
 const savedFailures=new Map(),batches=[];
 for(const fixed of [false,true]){
 const out=await runRequirementOracle({savedFailures,request:'Implement function square(n) which returns the number multiplied by itself.',files:{'square.js':'function square(n) {}'},propertyOptions:{numRuns:10},verify:async(r,f,items)=>{
 if(items.length>1)batches.push(items);
 return items.map(a=>({...a,actual:fixed?a.expected:0,passed:fixed||Math.abs(a.args[0])<30}));
 }});
 assert.equal(out.passed,fixed);
 }
 assert.ok(batches[1].some(x=>x.name.startsWith('replay:')&&Math.abs(x.args[0])===30));
});
test('incomplete assertion evidence fails closed',async()=>{
 const out=await runRequirementOracle({request:'Implement function square(n) which returns the number multiplied by itself.',files:{'square.js':'function square(n) {}'},verify:async()=>[]});
 assert.equal(out.passed,false);assert.match(out.criteria[0].evidence,/Missing or mismatched/);
});
test('bounded numeric reference rejects missing upper guard and accepts correct code',async()=>{
 const {runRequirementOracle}=require('../src/agent/requirement-oracle');
 const request='Fix clamp in bounds.js so values below min return min, values above max return max, and in-range values are unchanged.';
 for(const correct of [false,true]){
  const out=await runRequirementOracle({request,files:{'bounds.js':'exports.clamp=function clamp(x,a,b){}'},propertyOptions:{numRuns:6},verify:async(r,f,items)=>items.map(a=>{
   const [x,min,max]=a.args;
   const actual=correct?Math.min(max,Math.max(min,x)):Math.max(min,x);
   return {...a,actual,passed:actual===a.expected};
  })});
  assert.equal(out.attempted,true);
  assert.equal(out.passed,correct);
 }
});