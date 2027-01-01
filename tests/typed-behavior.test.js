const test=require('node:test'), assert=require('node:assert/strict');
const {verifyBehaviorAssertions}=require('../src/agent/independent-verifier');
const {deriveRequirementContracts:contracts}=require('../src/agent/requirement-oracle');
test('runtime evidence preserves result types and structured equality',async()=>{
 const pairs=[['0',0],['false',false],['[1]',[1]],['null',null],[0,0],[false,false],[[1],[1]],[null,null],[{a:1,b:2},{b:2,a:1}]];
 const results=await verifyBehaviorAssertions(__dirname,'identity-fixture.cjs',pairs.map(([value,expected])=>({name:'identity',functionName:'identity',args:[value],expected})));
 assert.deepEqual(results.map(r=>r.passed),[false,false,false,false,true,true,true,true,true]);
});
test('single letter and input identifiers accepted in signatures',()=>{
 for(const args of ['a, b','input, other'])assert.equal(contracts('Implement compare('+args+'). Return true for anagrams, false otherwise.')[0]?.kind,'anagram');
});
test('four-way fill checks isolated, connected, diagonal and identical colors',()=>{
 const [c]=contracts('Implement paint(grid, row, col, color). Change all 4-directionally connected cells with the same original color. Return the modified grid.');
 assert.equal(c.kind,'fill4');
 assert.ok(c.assertions.length>=3);
 assert.deepEqual(c.assertions[0].expected,[[2,2,0],[0,2,0],[1,0,1]]);
 assert.equal(contracts('Implement paint(grid,row,col,color). Fill diagonal neighbors.').length,0);
});