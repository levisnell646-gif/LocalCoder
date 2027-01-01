const test=require('node:test'),assert=require('node:assert/strict');
const {draftPair}=require('../src/agent/module-pair');
const request='Implement scale(a,b) in scale.js. Add scale.test.js with tests for positive and negative inputs.';
const executor={autonomous:true,isToolAvailable:()=>true,resolvePath:async()=>{throw Object.assign(Error(),{code:'ENOENT'})},execute:async n=>n==='read_project_config'?[{path:'package.json',content:JSON.stringify({scripts:{test:'node --test'}})}]:{content:'module.exports = {};'}};
const model={generateModulePair:async()=>({implementation:'exports.scale=(a,b)=>a*b',tests:"require('node:test')",path:'../other.js'})};
test('bounded module draft fixes both paths from request',async()=>{
 const d=await draftPair(request,executor,model);
 assert.equal(d.tool,'propose_changes');
 assert.deepEqual(d.arguments.changes.map(c=>c.path),['scale.js','scale.test.js']);
});
test('preserves existing code and tests, permissions and manual review',async()=>{
 for(const extra of [{autonomous:false},{resolvePath:async()=>true},{isToolAvailable:()=>false},{execute:async n=>n==='read_file'?{content:'exports.old=1'}:executor.execute(n)}])assert.equal(await draftPair(request,{...executor,...extra},model),undefined);
 for(const suffix of [' Read only.',' Do not modify files.',' Do not run tests.'])assert.equal(await draftPair(request+suffix,executor,model),undefined);
});
test('incomplete generation falls back without staging',async()=>{
 assert.equal(await draftPair(request,executor,{generateModulePair:async()=>({implementation:'exports.scale=1'})}),undefined);
});
