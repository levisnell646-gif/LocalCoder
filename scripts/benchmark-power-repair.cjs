'use strict';
const {runTask}=require('./benchmark-suite');
const {verifyBehaviorAssertions}=require('../src/agent/independent-verifier');
const task={
 id:'repair-integer-power',category:'bug-fix',preserveTests:true,
 request:'Fix function isPower(n) in power.js. Return true if n is a positive integer power of two, otherwise return false. Support all safe integers including values larger than 32 bits and reject fractions. Keep existing tests and run them.',
 fixture:{'package.json':'{"name":"powers","scripts":{"test":"node --test"}}','power.js':'exports.isPower = function isPower(n){return Number.isInteger(n)&&n>0&&(n&(n-1))===0};','power.test.js':"const test=require('node:test'),assert=require('node:assert/strict'),{isPower}=require('./power');test('small',()=>{assert.equal(isPower(8),true);assert.equal(isPower(9),false)})"},
 async verify(dir){
  const rows=await verifyBehaviorAssertions(dir,'power.js',[[1,true],[0,false],[3,false],[1.5,false],[2**40,true],[2**40+1,false],[2**44+8,false],[2**48-1,false],[-8,false]].map(([x,expected])=>({name:'power '+x,args:[x],functionName:'isPower',expected})));
  return {passed:rows.every(x=>x.passed),details:rows.filter(x=>!x.passed).map(x=>x.name+' '+(x.error||x.actual))};
 }
};
if(require.main===module)runTask(task,{mode:'live',model:'qwen3.5:4b',timeoutMs:90000}).then(r=>{
 const file='.lc-repair-'+Date.now()+'.json';
 require('node:fs').writeFileSync(file,JSON.stringify(r,null,2),{flag:'wx'});
 console.log(file,r.passed,r.repairAttempts,JSON.stringify(r).slice(0,460));
}).catch(e=>{console.error(e);process.exitCode=1});
module.exports={task};