const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {verifyBehaviorAssertions,independentlyVerifyTask,runNodeTest}=require('../src/agent/independent-verifier');
test('restricted behavior workers reject capabilities and strip environment',async t=>{
 const dir=fs.mkdtempSync(path.join(__dirname,'.probe-'));
 t.after(()=>{fs.rmSync(dir,{recursive:true,force:true});delete process.env.LC_PRIVATE_TEST});
 process.env.LC_PRIVATE_TEST='sentinel';
 fs.writeFileSync(path.join(dir,'a.cjs'),"exports.inspect=()=>[!!process.env.LC_PRIVATE_TEST,...['fs.write','child','worker','addons','net'].map(x=>process.permission.has(x)),process.permission.has('fs.read',require('path').resolve('..','package.json'))]");
 const [r]=await verifyBehaviorAssertions(dir,'a.cjs',[{functionName:'inspect',args:[],expected:Array(7).fill(false)}]);
 assert.ok(r.passed,JSON.stringify(r));
 assert.equal((await independentlyVerifyTask(dir,{runTests:false,fileExistence:[{path:'a.cjs',expectedContent:'missing'}]})).verified,false);
 assert.equal(runNodeTest(dir).passed,false);
});
test('actual write and child launch are denied in probe',async t=>{
 const root=fs.mkdtempSync(path.join(__dirname,'.deny-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'probe.js'),"exports.run=()=>[()=>require('fs').writeFileSync('probe.txt','x'),()=>require('child_process').spawnSync(process.execPath,['--version'])].map(fn=>{try{fn();return false}catch(e){return e.code==='ERR_ACCESS_DENIED'}})");
 const [r]=await verifyBehaviorAssertions(root,'probe.js',[{functionName:'run',args:[],expected:[true,true]}]);
 assert.equal(r.passed,true,JSON.stringify(r));assert.equal(fs.existsSync(path.join(root,'probe.txt')),false);
});
test('observed dependency index invalidates removed paths',()=>{
 const map=new(require('../src/agent/repo-intelligence').RepositoryMap)();
 map.indexObserved(new Map([['a.js','exports.f=()=>1'],['b.js',"const a=require('./a');"],['c.js',"require('./b');"]]));
 assert.deepEqual(map.analyzeImpact(['a.js']).transitive.sort(),['b.js','c.js']);
 map.indexObserved(new Map([['a.js','exports.f=()=>2']]));
 assert.deepEqual(map.analyzeImpact(['a.js']).transitive,[]);
});
test('contract rejects logged, mutating and asynchronous implementations',async t=>{
 const root=fs.mkdtempSync(path.join(__dirname,'.guard-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const request='Implement distinct(input) in example.js: remove duplicates in first-seen order. Return a synchronous JSON value, do not mutate input or log output.';
 const oracle=require('../src/agent/requirement-oracle');
 const contract=oracle.deriveRequirementContracts(request)[0];
 assert.equal(contract.kind,'stableUnique');
 for(const [code,pass] of [['return [...new Set(a)]',true],['console.log(0);return [...new Set(a)]',false],['const b=[...new Set(a)];a.push(9);return b',false],['return Promise.resolve([...new Set(a)])',false]]){
 const src='exports.distinct=function distinct(a){'+code+'}';
 fs.writeFileSync(path.join(root,'example.js'),src);
 const out=await oracle.runRequirementOracle({root,request,files:{'example.js':src},propertyOptions:{numRuns:1}});
 assert.equal(out.passed,pass,out.criteria[0]?.evidence);
 }
});