const test=require('node:test');
const assert=require('node:assert/strict');
const {runRequirementOracle}=require('../src/agent/requirement-oracle');
const request='Implement function square(n) which returns the number multiplied by itself.';
const files={'square.js':'function square(n) {}'};
test('generated cases are reproducible and failures prevent acceptance',async()=>{
 const batches=[];
 for(let i=0;i<2;i++){
 const result=await runRequirementOracle({root:process.cwd(),request,files,verify:async(root,file,items)=>{
 batches.push(items);return items.map(a=>({...a,passed:!a.name.includes('generated')}));
 }});
 assert.equal(result.passed,false);
 assert(result.criteria[0].failures.length>0);
 }
 assert.deepEqual(batches[0],batches[1]);
 assert(batches[0].length>6);
});
test('generated cases do not prevent a correct implementation from passing',async()=>{
 const result=await runRequirementOracle({root:process.cwd(),request,files,verify:async(root,file,items)=>items.map(a=>({...a,passed:a.args[0]**2===a.expected}))});
 assert.equal(result.passed,true);
});
