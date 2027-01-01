'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const root = fs.realpathSync(path.resolve(__dirname, '..'));
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const allowed = /^(src|scripts|tests|projects)(\/|$)/;
const docs = new Set(['AGENTS.md','README.md','ROADMAP.md','PROGRESS.md','ARCHITECTURE.md','BENCHMARKS.md','KNOWN-ISSUES.md','package.json']);
const safeExt = /\.(?:[cm]?js|jsx|tsx?|json|md|html|css|py|txt)$/i;
const secret = /(?:^|\/)(?:\.|node_modules(?:\/|$)|.*(?:secret|credential|password|token|private[-_]?key|backup|\.bak)(?:[./_-]|$))/i;
function validate(rel, mode='file') {
  if(typeof rel!=='string'||!rel||rel.includes('\\')||rel.includes(':')||rel.startsWith('/')||rel.split('/').some(s=>!s||s==='.'||s==='..'||/[. ]$/.test(s))) throw Error('Use a safe project-relative slash-separated path');
  if ((secret.test(rel) || !allowed.test(rel)) && !docs.has(rel)) throw Error('Outside source/document allowlist');
  if(mode==='file' && !safeExt.test(rel)) throw Error('Unsupported file extension');
  let p=root;
  for(const s of rel.split('/')) {
    p=path.join(p,s);
    if(fs.lstatSync(p).isSymbolicLink()) throw Error('Links are not allowed');
  }
  const real=fs.realpathSync(p), back=path.relative(root,real);
  if(back.startsWith('..')||path.isAbsolute(back)) throw Error('Outside project');
  const stat=fs.statSync(real);
  if(mode==='file'&&(!stat.isFile()||stat.size>1024*1024)) throw Error('Not a small text file');
  if(mode==='dir'&&!stat.isDirectory()) throw Error('Not a directory');
  return real;
}
function bounded(n, min,max,def) {
  if(n===undefined) return def;
  if(!/^\d+$/.test(String(n))||Number(n)<min||Number(n)>max) throw Error('Invalid numeric argument');
  return Number(n);
}
function lines(raw,start,count) {
  const all=raw.split(/\r?\n/); let used=0, selected=[];
  for(let i=start-1;i<all.length&&selected.length<count;i++) {
    const row={line:i+1,text:all[i]};
    const cost=JSON.stringify(row).length;
    if(used+cost>6500) break;
    selected.push(row); used+=cost;
  }
  return {totalLines:all.length,lines:selected,nextLine:start+selected.length<=all.length?start+selected.length:null,blockedByLongLine:selected.length===0&&start<=all.length};
}
function read(rel,start,count,knownHash) {
  const raw=fs.readFileSync(validate(rel),'utf8'), sha256=hash(raw);
  return {path:rel,sha256,sourceBytes:Buffer.byteLength(raw),...(knownHash===sha256?{unchanged:true}:lines(raw,bounded(start,1,1000000,1),bounded(count,1,200,60)))};
}
function search(query, scope='src', limit='25') {
  if(typeof query!=='string'||query.length<2||query.length>200||/[\r\n]/.test(query)) throw Error('Use a literal query of 2–200 characters');
  validate(scope,'dir'); const max=bounded(limit,1,50,25);
  const hits=[];let scanned=0,skipped=0,matches=0,limited=false,used=0;
  function walk(dir) {
    for(const ent of fs.readdirSync(validate(dir,'dir'),{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
      const rel=dir+'/'+ent.name;
      if(secret.test(rel)||ent.isSymbolicLink()) {skipped++;continue;}
      if(ent.isDirectory()){walk(rel);continue;}
      if(!ent.isFile()||!safeExt.test(rel))continue;
      let raw;try{raw=fs.readFileSync(validate(rel),'utf8');}catch{skipped++;continue;}
      scanned++;
      raw.split(/\r?\n/).forEach((line,i)=>{
        const at=line.toLowerCase().indexOf(query.toLowerCase());
        if(at<0)return;
        matches++;
        const hit={path:rel,line:i+1,text:line.slice(Math.max(0,at-80),at+query.length+100),excerpt:line.length>query.length+180||at>80};
        const cost=JSON.stringify(hit).length;
        if(hits.length<max&&used+cost<=6500){hits.push(hit);used+=cost;}else limited=true;
      });
    }
  }
  walk(scope);
  return {query,scope,scanned,skipped,matches,limited,hits};
}
function logDir() {
  const p=path.join(root,'.chatgpt-optimizer-logs');
  try{fs.mkdirSync(p);}catch(e){if(e.code!=='EEXIST')throw e;}
  if(fs.lstatSync(p).isSymbolicLink()||!fs.statSync(p).isDirectory()||path.relative(root,fs.realpathSync(p))!=='.chatgpt-optimizer-logs')throw Error('Unsafe log directory');
  return p;
}
function summarize(raw,exitCode,signal,error) {
  const all=raw.split(/\r?\n/);
  const counts={};const failures=[];
  for(const line of all){
    const m=/^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);if(m)counts[m[1]]=Number(m[2]);
    if(/^\s*not ok\b/.test(line)&&failures.length<15)failures.push(line.slice(0,260));
  }
  const complete=['tests','pass','fail','cancelled','skipped','todo'].every(k=>Number.isInteger(counts[k]))&&counts.tests===counts.pass+counts.fail+counts.cancelled+counts.skipped+counts.todo;
  return {status:error||signal?'incomplete':exitCode!==0?'failed':complete&&counts.tests>0&&counts.fail===0&&counts.cancelled===0?(counts.skipped||counts.todo?'passed_with_skips':'passed'):'unverified',exitCode,signal,error,counts,complete,failures,...(!complete||exitCode!==0?{tail:all.slice(-12).join('\n').slice(-1800)}:{}),sourceBytes:Buffer.byteLength(raw)};
}
function test(target='all'){
  const args=['--test','--test-reporter=tap'];
  if(target!=='all'){
    if(!target.startsWith('tests/')||! /\.(?:[cm]?js)$/.test(target))throw Error('Choose a test file under tests/');
    validate(target);
    args.push(target);
  }
  const id=crypto.randomUUID()+'.tap',log=path.join(logDir(),id);
  const fd=fs.openSync(log,'wx');let run;
  try{run=spawnSync(process.execPath,args,{cwd:root,stdio:['ignore',fd,fd],timeout:100000,windowsHide:true});}finally{fs.closeSync(fd);}
  const raw=fs.readFileSync(log,'utf8');
  return {target,log:id,...summarize(raw,run.status,run.signal,run.error?.message??null),sha256:hash(raw)};
}
function logRead(id,start,count){
  if(!/^[0-9a-f-]{36}\.tap$/.test(id))throw Error('Invalid log ID');
  const p=path.join(logDir(),id);
  if(fs.lstatSync(p).isSymbolicLink()||!fs.statSync(p).isFile())throw Error('Invalid log file');
  const raw=fs.readFileSync(p,'utf8');
  return {log:id,sha256:hash(raw),...lines(raw,bounded(start,1,1000000,1),bounded(count,1,200,60))};
}
function selftest(){
  const assert=require('node:assert/strict');
  const sample='# tests 2\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\nnot ok 2 - failed test\n';
  assert.equal(summarize(sample,1,null,null).status,'failed');
  assert.equal(summarize(sample,0,null,null).status,'unverified');
  assert.equal(summarize('',0,null,null).status,'unverified');
  assert.equal(summarize(sample,0,'SIGTERM',null).status,'incomplete');
  assert.equal(summarize(sample.replace('# pass 1','# pass 2').replace('# fail 1','# fail 0'),0,null,null).status,'passed');
  assert.throws(()=>validate('../package.json'));assert.throws(()=>validate('src/.env'));assert.throws(()=>validate('src\\file.js'));
  assert.equal(lines('a\nb\nc',2,1).lines[0].text,'b');assert.equal(lines('x'.repeat(8000),1,1).blockedByLongLine,true);
  return {status:'passed',assertions:10};
}
try{
  const [cmd,...args]=process.argv.slice(2);
  const functions={read,search,test,log:logRead,selftest};
  if(!Object.hasOwn(functions,cmd))throw Error('Commands: read, search, test, log, selftest');
  const result=functions[cmd](...args);
  console.log(JSON.stringify(result));
  if(cmd==='test'&&result.status!=='passed')process.exitCode=1;
}catch(e){console.log(JSON.stringify({status:'error',error:e.message}));process.exitCode=1;}
