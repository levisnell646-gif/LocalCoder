const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const z=require('../src/agent/symbolic-verifier');
test('typed constraints and malformed input',async()=>{
 const vars=['Int','Real','Uint32','Bool'].map((type,i)=>({name:'x'+i,type,op:i===3?'eq':'gt',value:[3,0.5,2,true][i]}));
 assert.equal((await z.solveBounds(vars)).status,'sat');
 assert.equal((await z.solveBounds([...vars,{...vars[0],op:'lt'}])).status,'unsat');
 assert.equal((await z.verifyConstraints(['x > 0','junk'])).supported,false);
});
test('symbolic witness rejects 32-bit truncation and accepts corrected code',async t=>{
 const root=fs.mkdtempSync(path.join(__dirname,'.witness-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const fixed of [false,true]){
 const source='exports.pow2=n=>Number.isInteger(n)&&n>0&&'+(fixed?'(BigInt(n)&(BigInt(n)-1n))===0n':'(n&(n-1))===0');
 fs.writeFileSync(path.join(root,'p.js'),source);
 const out=await require('../src/agent/requirement-oracle').runRequirementOracle({root,files:{'p.js':source},request:'Implement function pow2(n) in p.js. Return true if n is a power of two and false otherwise.'});
 assert.ok(out.checks.some(x=>x.name.includes('z3')&&x.passed===fixed));assert.equal(out.passed,fixed);
 }
});
test('mutation test detects faults without altering source',async t=>{
 const testDir=fs.mkdtempSync(path.join(__dirname,'.mut-'));t.after(()=>fs.rmSync(testDir,{recursive:true,force:true}));
 const sourceFile=path.join(testDir,'sum.js'),src='exports.sum = function(a,b){return a + b;}';
 fs.writeFileSync(sourceFile,src);fs.writeFileSync(path.join(testDir,'sum.test.js'),"require('node:test')('sum',()=>require('node:assert').equal(require('./sum').sum(3,4),7))");
 const r=await require('../src/agent/mutation-tester').runMutationTest({sourceFile,testDir,maxMutants:3});
 assert.ok(r.killed>0,JSON.stringify(r));assert.equal(fs.readFileSync(sourceFile,'utf8'),src);
});