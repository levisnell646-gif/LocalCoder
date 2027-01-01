const test=require('node:test'),assert=require('node:assert/strict');
const {shouldCheckBehavior:check,screenRepairs:screen}=require('../src/agent/test-conflict');
const request=require('../scripts/benchmark-suite').TASKS.find(t=>t.id==='algorithm-flood-fill').request;
test('assertion failures permit diagnostics only when execution remains available',()=>{
 const bad={exitCode:1,output:'ERR_ASSERTION'};
 assert.equal(check([bad],[],true),true);
 assert.equal(check([bad],[],false),false);
 assert.equal(check([bad],[{}],true),false);
 assert.equal(check([bad,{exitCode:1,output:'timeout'}],[],true),false);
 assert.equal(check([],[],false),true);
});
const proposal=expected=>({changes:[{path:'floodfill.test.js',content:"test('isolated',()=>{const g=[[1,2,1]]; const answer=floodFill(g,0,1,3); assert.deepStrictEqual(answer,"+expected+");});"}]});
test('repair screening rejects a contradictory expectation independently of implementation',()=>{
 const good=proposal('[[1,3,1]]'),bad=proposal('[[1,2,1]]');
 const result=screen(request,[bad,good],true);
 assert.deepEqual(result.accepted,[good]);
 assert.equal(result.rejected.length,1);
 assert.equal(screen(request,[good],false).accepted.length,0);
});
test('implementation-only patches remain eligible with protected tests',()=>{
 const c={changes:[{path:'grid.js',content:'module.exports = {};'}]};
 assert.deepEqual(screen(request,[c],false).accepted,[c]);
});
test('diagonal claims and unchecked behavior are rejected',()=>{
 const {match}=require('../src/agent/behavior-facts');
 const row={passed:true,kind:'fill4',functionName:'floodFill',facts:{outside:'proof'}};
 const claim='The floodFill function does not modify cells outside the connected region defined by 4-directional connectivity.';
 assert.equal(match(row,claim),'proof');
 assert.ok(!match(row,claim.replace('4-directional','8-directional')));
 assert.ok(!match({...row,passed:false},claim));
});
test('preflight also checks implementation candidates',()=>{
 const bad={changes:[{path:'floodfill.js',content:'function floodFill(g,r,c,v){const color=g[r][c];return g;}'}]};
 assert.match(screen(request,[bad],true).rejected[0],/before validating/);
});

test('starting cell and unchanged grid claims require independent evidence',()=>{
 const {match}=require('../src/agent/behavior-facts');
 const row={passed:true,kind:'fill4',functionName:'floodFill',facts:{outside:'outside',same:'same'}};
 assert.equal(match(row,'floodFill function does not modify cells outside the connected region of the starting cell.'),'outside');
 assert.equal(match(row,'floodFill function returns the original grid unchanged when newColor equals the original color of the connected region.'),'same');
 assert.ok(!match(row,'floodFill function returns the original grid unchanged when newColor differs from the original color.'));
});

test('straight line let fixtures are checked but reassignment invalidates static values',()=>{
 const p=proposal('[[1,2,1]]');
 const c=p.changes[0];
 c.content=c.content.replace('const g','let g');
 assert.equal(screen(request,[p],true).rejected.length,1);
 c.content=c.content.replace('const answer','g=other(); const answer');
 assert.equal(screen(request,[p],true).rejected.length,0);
});

test('zero is a valid grid color and coordinate',()=>{
 const {deriveRequirementContracts,evaluateContract}=require('../src/agent/requirement-oracle');
 const c=deriveRequirementContracts(request).find(c=>c.kind==='fill4');
 const zero=c.assertions.find(a=>a.args[1]===0&&a.args[2]===0&&a.args[0][0][0]===0);
 assert.deepEqual(zero.expected,[[3,3],[1,3]]);
 assert.deepEqual(evaluateContract(c,zero.args).expected,zero.expected);
});
