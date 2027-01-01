const test=require('node:test');
const assert=require('node:assert/strict');
const {analyze,createIndex}=require('../src/agent/source-analysis');
const {findMissingRequestedExports:missing}=require('../src/agent/agent-runtime');
const req='Create x.js exporting run(x).';
for(const code of ['// module.exports = { run }','const s="exports.run = f";','module.exports={ other: run }','exports.run=f; module.exports={};','module.exports={};exports.run=f;','module.exports = { run: ; }']) {
  test('reject '+code,()=>assert.equal(missing(req,{'x.js':code}).length,1));
}
for(const code of ['module.exports={ run: f }','module.exports["run"]=f','exports.run=f','module.exports={run(){return 3}}']){
  test('accept '+code,()=>assert.deepEqual(missing(req,{'x.js':code}),[]));
}
test('type only is not executable',()=>assert.deepEqual(analyze('x.ts','export type A=number; export function f(x:A){return x}').exports,['f']));
test('cyclic graph, callers, invalidation and removal',()=>{
 const index=createIndex(),files=new Map([['a.ts',"import {b} from './b'; export function a(){return b()}"],['b.ts',"import './a'; export function b(){}"],['c.js',"require('./a')"]]);
 const i=index(files);
 assert.equal(i.cycles.length,1);
 assert.equal(i.lookup('b').length,2);
 assert.deepEqual(i.affected('b.ts').sort(),['a.ts','b.ts','c.js']);
 assert.equal(index(files).reused,3);
 files.set('b.ts','export function y(){}');
 const j=index(files);assert.equal(j.reused,2);assert.equal(j.cycles.length,0);
 files.delete('b.ts');assert.equal(index(files).entries.has('b.ts'),false);
});
