'use strict';
const fc=require('fast-check');
function inputs(kind){
 const int=fc.integer({min:-1000,max:1000}), list=fc.array(int,{maxLength:15});
 const word=fc.array(fc.constantFrom('a','b','C',' ','x','A'),{maxLength:16}).map(a=>a.join(''));
 switch(kind){
 case 'powerOfTwo': return fc.oneof(int,fc.integer({min:0,max:45}).map(i=>2**i),fc.tuple(fc.integer({min:32,max:51}),fc.integer({min:0,max:30})).map(([i,j])=>2**i+2**j),int.map(n=>n+0.5)).map(n=>[n]);
 case 'multiply':return int.map(n=>[n]);
 case 'clampRange':return fc.tuple(int,int,int).map(([x,a,b])=>[x,Math.min(a,b),Math.max(a,b)]);
 case 'stableUnique':return fc.array(fc.integer({min:-4,max:4}),{maxLength:20}).map(a=>[a]);
 case 'sortedCopy':return list.map(a=>[a]);
 case 'fibonacci':return fc.integer({min:0,max:20}).map(n=>[n]);
 case 'palindrome':return fc.oneof(word,word.map(s=>s+[...s].reverse().join(''))).map(s=>[s]);
 case 'anagram':return fc.oneof(fc.tuple(word,word),word.map(s=>[s,[...s].reverse().join('')]));
 case 'rotateRight':return fc.tuple(list,int);
 case 'indexSearch':return fc.tuple(fc.uniqueArray(int,{maxLength:15}),int).map(([a,n])=>[a.sort((x,y)=>x-y),n%2&&a.length?a[Math.abs(n)%a.length]:n]);
 case 'fill4':return fc.tuple(fc.array(fc.integer({min:0,max:2}),{minLength:9,maxLength:9}),fc.integer({min:0,max:2}),fc.integer({min:0,max:2})).map(([a,r,c])=>[[a.slice(0,3),a.slice(3,6),a.slice(6)],r,c,3]);
 case 'validationShape':return fc.array(fc.constantFrom('A','b','1'),{maxLength:13}).map(a=>[a.join('')]);
 }
}
async function check(contract,reference,probe,options={}){
 const arb=inputs(contract.kind);
 if(!arb)return {supported:false,checks:[]};
 const cache=new Map(),k=contract.kind;
 async function examine(args){
  const key=JSON.stringify(args);
  if(cache.has(key))return cache.get(key);
  const [a,b]=args;
  let expected;
  if(k==='indexSearch')expected=a.indexOf(b);
  else if(k==='validationShape')expected=a.length>=8&&/[A-Z]/.test(a)&&/[0-9]/.test(a);
  else if(k==='rotateRight'){expected=a.slice();if(a.length)for(let i=0;i<a.length;i++)expected[((i+b)%a.length+a.length)%a.length]=a[i]}
  else {const out=reference(contract,args);if(!out.supported)throw Error('Unsupported property domain');expected=out.expected}
  const item={name:'property:'+contract.functionName+':'+cache.size,functionName:contract.functionName,args,expected,newArray:k==='sortedCopy',sameArray:k==='rotateRight',validationShape:k==='validationShape'};
  const rows=await probe([item]);
  if(rows.length!==1||rows[0]?.name!==item.name||typeof rows[0].passed!=='boolean')throw Error('Invalid property evidence');
  cache.set(key,rows[0]);return rows[0];
 }
 let last;
 const property=fc.asyncProperty(arb,async args=>{
  const variants=[args];
  if(k==='stableUnique')variants.push([args[0].concat(args[0])]);
  if(k==='anagram')variants.push([args[1],args[0]]);
  if(k==='sortedCopy')variants.push([args[0].slice().reverse()]);
  if(k==='rotateRight')variants.push([args[0],args[1]+args[0].length]);
  for(const input of variants){
   const r=await examine(input);
   if(!r.passed){last=r;return false}
  }
  return true;
 });
 const numRuns=options.numRuns??10;
 if(!Number.isInteger(numRuns)||numRuns<1||numRuns>100)throw Error('Invalid property budget');
 let result; await fc.assert(property,{noDefaultPlugins:true,plugins:[()=>({onAllRunsComplete:r=>{result=r}})],seed:options.seed??71423,path:options.path??'',numRuns,interruptAfterTimeLimit:10000,markInterruptAsFailure:true});
 if(result.interrupted||result.errorInstance&& !last||result.failed&&!last)throw Error('Property incomplete: '+String(result.errorInstance||'timeout').slice(0,150));
 return {supported:true,seed:result.seed,path:result.counterexamplePath,runs:result.numRuns,shrinks:result.numShrinks,counterexample:result.failed?last:null,checks:[...cache.values()]};
}
module.exports={check};