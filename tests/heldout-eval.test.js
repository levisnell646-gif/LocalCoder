const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {TASKS,probe}=require('../scripts/heldout-eval.cjs');
test('100 unique task ids and public/hidden split',()=>{
 assert.equal(new Set([...TASKS,...require('../scripts/benchmark-suite').TASKS].map(t=>t.id)).size,100);
 for(const row of require('../scripts/heldout-cases.cjs')){assert.ok(row.length>=8);assert.equal(row.length%2,0);}
});
test('hidden checks distinguish correct, constant, mutation and missing export',t=>{
 const dir=fs.mkdtempSync(path.join(__dirname,'../.probe-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const task=TASKS[0];
 for(const [k,v] of Object.entries(task.fixture))fs.writeFileSync(path.join(dir,k),v);
 function run(src){fs.writeFileSync(path.join(dir,'solution.js'),src);return task.verify(dir);}
 const correct='exports.unique=a=>[...new Set(a)]';
 assert.deepEqual(run(correct).passed,true);
 for(const s of ['exports.unique=a=>{a.push(4);a.pop();return [...new Set(a)]}','exports.unique=a=>{console.error("noise");return [...new Set(a)]}','exports.unique=a=>[1,2]','exports.unique=a=>[...new Set(a.splice(0))]','module.exports=a=>a','exports.unique=a=>null'])assert.equal(run(s).passed,false);
 fs.appendFileSync(path.join(dir,'solution.test.js'),' ');
 assert.equal(run(correct).passed,false);
});