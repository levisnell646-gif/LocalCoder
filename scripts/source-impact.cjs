'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createIndex}=require('../src/agent/source-analysis');
const files=new Map(),skipped=[];
function walk(dir){
 for(const item of fs.readdirSync(path.join(__dirname,'..',dir),{withFileTypes:true})){
  const f=dir+'/'+item.name;
  if(item.name.startsWith('.')||item.isSymbolicLink()||item.name==='node_modules')continue;
  if(item.isDirectory()){walk(f);continue;}
  if(!item.isFile()||!/\.[cm]?[jt]sx?$/.test(f))continue;
  const p=path.join(__dirname,'..',f);
  if(fs.statSync(p).size>1000000){skipped.push(f);continue;}
  files.set(f,fs.readFileSync(p,'utf8'));
 }
}
for(const dir of ['src','tests','scripts'])walk(dir);
const index=createIndex()(files);
const query=process.argv[2];
const hits=!query?[]:files.has(query)?index.affected(query):index.lookup(query);
const errors=[...index.entries].filter(([,v])=>v.errors.length).map(([k])=>k);
console.log(JSON.stringify({files:files.size,skipped,errors,cycles:index.cycles.length,examples:index.cycles.slice(0,2),total:hits.length,hits:hits.slice(0,15)}));