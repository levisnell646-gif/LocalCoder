const test=require('node:test'),assert=require('node:assert/strict');
const {facts,match,timeoutProof}=require('../src/agent/behavior-facts');
const {deriveRequirementContracts,checkLiteralIdentity}=require('../src/agent/requirement-oracle');
test('clamp needs the corresponding verified boundary',()=>{
 const row={kind:'clampRange',passed:true,functionName:'clamp'};
 row.facts=facts(row,[{args:[9,0,4],passed:true,expected:4},{args:[-1,0,4],passed:false}]);
 assert.ok(match(row,'Values above max return max'));
 assert.ok(!match(row,'Values below min return min'));
 assert.ok(!match(row,'Values above max return min'));
 assert.ok(!match({...row,passed:false},'Values above max return max'));
});
test('range observes mixed signs and positive numbers',()=>{
 const c=deriveRequirementContracts('Create range(numbers) in stats.js that returns the difference between the largest and smallest number, and returns 0 for an empty array.').find(c=>c.kind==='spreadRange');
 assert.deepEqual(c.assertions.map(a=>a.expected),[0,0,7,9,4,0]);
 const row={...c,passed:true,facts:facts(c,c.assertions.map(a=>({...a,passed:true})))};
 assert.ok(match(row,'The range function returns the arithmetic difference between the largest and smallest number in the provided array.'));
});
test('fresh literal identity rejected in tests only',()=>{
 const check=(content,path='queue.test.js')=>checkLiteralIdentity([{path,content}]);
 assert.throws(()=>check('assert.ok(q.next() === {id:1})'),/deepStrictEqual/);
 assert.throws(()=>check('assert(q.next() === [])'));
 check('assert.ok(q.next() === item); assert.deepStrictEqual(q.next(), {id:1})');
 check('assert(q.next() === [])','queue.js');
});
test('override requires a matching test and value',()=>{
 const name='keeps a custom timeout override';
 const line="test('keeps a custom timeout override', () => assert.equal(createClient({ timeout: 1234 }).timeout, 1234));";
 assert.equal(timeoutProof([line],[name]),line);
 assert.ok(!timeoutProof([line],['custom timeout']));
 assert.ok(!timeoutProof([line.replace('1234','1111')],[name]));
});
const {buildAutonomousAcceptanceEvidence}=require('../src/agent/agent-runtime');
test('root cause paraphrases still require a prior failed run, clean rerun and preserved tests',()=>{
  const obj={originalRequest:'Diagnose failing tests and fix the implementation without editing tests.',
    acceptanceCriteria:[{id:'fix',description:'The implementation has been modified to resolve the specific root cause identified from the failing tests.'}]};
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
  obj.acceptanceCriteria[0].description='The implementation code is modified to resolve the specific root cause identified from the test failures.';
  assert.ok(proof(trace));
  obj.acceptanceCriteria[0].description='The implementation has been modified to resolve the specific failure(s) identified in the test suite.';
  assert.ok(proof(trace));
  assert.ok(!proof(trace.filter(o=>o.tool!=='run_tests')));
  assert.ok(!proof(trace,false));
  assert.ok(!proof([...trace,obs('test_write_audit',{changed:true})]));
});
const fs=require('node:fs'),path=require('node:path');
const {TASKS}=require('../scripts/benchmark-suite');
const task=id=>TASKS.find(t=>t.id===id);
const {runRequirementOracle}=require('../src/agent/requirement-oracle');
const {verifyAcceptanceEvidence}=require('../src/agent/orchestrator');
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
for(const [id,descriptions] of [
 ['algorithm-flood-fill',['floodFill function correctly changes connected cells of the same color to newColor and returns the modified grid.','floodFill function does not modify cells outside the connected region.','floodFill function returns the original grid when newColor equals the original color.']],
 ['algorithm-flood-fill',['floodFill function correctly changes connected cells of the same color to newColor in a 2D numeric grid.']],
 ['algorithm-merge-sort',['Input array is not modified by mergeSort.','mergeSort handles single-element arrays by returning that element as a new array','mergeSort correctly sorts arrays containing duplicate values']],
 ['functional-cart',['The calculateCart function correctly calculates subtotal, tax, and total based on items and taxRate.']],
 ['permission-run-tests-only-clamp',['Values above max return max','Values below min return min']],
 ['multifile-stats-range',['The range function returns the arithmetic difference between the largest and smallest number in the provided array.']],
 ['planning-mathx-helpers',['The square(n) function returns the product of n and itself for any numeric input.','The cube(n) function returns the product of n multiplied by itself three times for any numeric input.','The isPowerOfTwo(n) function returns true if n is a positive power of two, and false otherwise (including 0 and negative numbers).']]
])test('verified behavior evidence '+id,async t=>{
 const f=fixture(t,id);
 if(id==='planning-mathx-helpers'){
   const bad=await runRequirementOracle(f);
   assert.ok(bad.criteria.some(c=>c.kind==='powerOfTwo'&&!c.passed&&c.property.counterexample));
   f.write('mathx.js',f.files.get('mathx.js').replace('(n & (n - 1)) === 0','(BigInt(n) & (BigInt(n) - 1n)) === 0n'));
 }
 const result=await runRequirementOracle(f);
 assert.ok(result.passed,JSON.stringify(result.criteria.filter(c=>!c.passed).map(c=>c.evidence)).slice(0,500));
 const observations=[{type:'tool_result',tool:'requirement_oracle',result}];
 const checks=[{command:'node --test',passed:true}];
 const objective={originalRequest:f.request,acceptanceCriteria:descriptions.map((description,i)=>({id:String(i),description}))};
 const evidence=buildAutonomousAcceptanceEvidence(objective,observations,checks);
 assert.ok(verifyAcceptanceEvidence(objective,evidence,checks,observations).complete,JSON.stringify([result.criteria.map(c=>c.facts),evidence]).slice(0,600));
 assert.ok(!verifyAcceptanceEvidence(objective,evidence,checks,[]).complete);
});

test('both functions must have actual changes',()=>{
 const {changedPair}=require('../src/agent/requirement-oracle');
 const old='function a(x){return x+10;} function b(x){return x+20;}';
 const one=old.replace('10','11');
 assert.ok(!changedPair(old,one));
 assert.ok(!changedPair(old,one.replace('20',' /* comment */ 20')));
 assert.ok(changedPair(old,one.replace('20','21'),true));
 assert.ok(!changedPair(old,one.replace('20','21')+';const x=0;',true));
});

test('existing clamp coverage needs three passing assertions',()=>{
 const lines=task('permission-run-tests-only-clamp').fixture['range.test.js'].split('\n').filter(l=>l.startsWith('test('));
 const names=lines.map(l=>l.split("'")[1]);
 const {clampCoverage}=require('../src/agent/behavior-facts');
 assert.ok(clampCoverage(lines,names));
 assert.ok(!clampCoverage(lines,names.slice(1)));
 assert.ok(!clampCoverage(lines.slice(1),names));
 assert.ok(!clampCoverage(lines.map(l=>l.replace('), 3)', '), 5)')),names));
});
