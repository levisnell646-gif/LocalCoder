'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {isDeepStrictEqual:equal}=require('node:util');
const cases=require('./heldout-cases.cjs');
const worker = `const [n]=process.argv.slice(1);
const {input,source}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
const mod={exports:{}};
require('node:vm').compileFunction(source,['module','exports','require'])(mod,mod.exports,require);
const fn=mod.exports[n];
if(typeof fn!=='function')process.exit(2);
let writes=0;
const tracked=new WeakMap();
function watch(value){
 if(!value||typeof value!=='object')return value;
 if(!tracked.has(value)){
   const handler={get(o,k,r){return watch(Reflect.get(o,k,r));}};
   for(const name of ['set','deleteProperty','defineProperty','setPrototypeOf','preventExtensions']){
     handler[name]=(...args)=>{writes++;return Reflect[name](...args)};
   }
   tracked.set(value,new Proxy(value,handler));
 }
 return tracked.get(value);
}
const result=fn(watch(input));
if(writes)process.exit(4);
if(result===undefined||result instanceof Promise)process.exit(3);
process.stdout.write(JSON.stringify({result,input},(_,v)=>{
 if(typeof v==='number'&&!Number.isFinite(v)||['undefined','function','symbol'].includes(typeof v))throw Error('Non JSON value');
 return v;
}));`
function probe(dir,name,input,expected) {
 const file=path.join(dir,'solution.js');
 if(!fs.lstatSync(file).isFile()||fs.realpathSync(file)!==path.join(fs.realpathSync(dir),'solution.js'))return false;
 const r=spawnSync(process.execPath,['--permission','-e',worker,name],
  {cwd:dir,env:{},input:JSON.stringify({input,source:fs.readFileSync(file,"utf8")}),encoding:'utf8',timeout:3000,maxBuffer:65536,windowsHide:true});
 if(r.status!==0||r.error||r.stderr)return false;
 try {const got=JSON.parse(r.stdout);return equal(got.result,expected)&&equal(got.input,input);}
 catch{return false;}
}
const TASKS=cases.map(([name,description,...pairs])=>{
 const src='function '+name+'(input){ throw new Error("not implemented"); }\nmodule.exports={ '+name+' };\n';
 const publicTest="const test=require('node:test'),assert=require('node:assert/strict');\n"+
 "test('example',()=>{const input="+JSON.stringify(pairs[0])+";assert.deepEqual(require('./solution')."+name+"(input),"+JSON.stringify(pairs[1])+");assert.deepEqual(input,"+JSON.stringify(pairs[0])+");});\n";
 return {id:'hold-'+name.toLowerCase(),category:'held-out-functions',routine:false,preserveTests:true,
 request:'Implement '+name+'(input) in solution.js: '+description+'. Keep the CommonJS named export. Use a single JSON argument, return a synchronous JSON value, do not mutate input or log output. Modify only solution.js. Run the tests and do not edit them.',
 fixture:{'package.json':JSON.stringify({name:'exercise',private:true,scripts:{test:'node --test'}}),'solution.js':src,'solution.test.js':publicTest},
 verify(dir){
   const checks=[];
   for(let i=0;i<pairs.length;i+=2)checks.push(probe(dir,name,pairs[i],pairs[i+1]));
   const unchanged=['package.json','solution.test.js'].every(f=>fs.readFileSync(path.join(dir,f),'utf8')===TASKS.find(t=>t.id==='hold-'+name.toLowerCase()).fixture[f]);
   return {passed:unchanged&&checks.every(Boolean),details:['unchanged='+unchanged,'examples='+checks.join(',')]};
 }};
});
module.exports={TASKS,probe};
