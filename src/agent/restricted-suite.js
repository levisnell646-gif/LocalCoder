'use strict';
const path=require('node:path');
const fs=require('node:fs');
function restrictions(root){
 const real=fs.realpathSync.native(root);
 if(!['--permission','--allow-net'].every(x=>process.allowedNodeEnvironmentFlags.has(x)) || real===path.parse(real).root || real.includes('*')) throw Error('Restricted verification requires Node with network permissions and a dedicated workspace');
 return ['--permission','--no-allow-net','--disable-proto=throw','--max-old-space-size=128','--allow-fs-read='+real+path.sep+'*'];
}
function fixturePermissions(id){
 const args=[],env={};
 if(id==='api-local-fixture-client')args.push('--allow-net');
 let tmp;
 if(id==='storage-json-store'){
   tmp=fs.realpathSync.native(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lc-test-store-')));
   env.TMP=env.TEMP=env.TMPDIR=tmp;
   args.push('--allow-fs-read='+tmp+path.sep+'*','--allow-fs-write='+tmp+path.sep+'*');
 }
 return {args,env,cleanup(){if(tmp)fs.rmSync(tmp,{recursive:true,force:true})}};
}
function suite(root,timeout,id){
 const fixture=fixturePermissions(id);
 try{
 const child=require('node:child_process').spawnSync(process.execPath,[...restrictions(root),...fixture.args,'--test','--test-isolation=none','--test-reporter=tap'],{cwd:root,encoding:'utf8',timeout,windowsHide:true,maxBuffer:1024*1024,env:{...fixture.env,SystemRoot:process.env.SystemRoot||'',WINDIR:process.env.WINDIR||''}});
 const output=[child.stdout,child.stderr,child.error?.message].join('\n');
 const count=k=>Number(output.match(new RegExp('^# '+k+' (\\d+)\\s*$','m'))?.[1]);
 const passed=!child.error&&!child.signal&&child.status===0&&count('pass')>0&&count('fail')===0&&count('cancelled')===0&&count('tests')===count('pass');
 return {passed,code:child.status,timedOut:child.error?.code==='ETIMEDOUT',output};
} finally{fixture.cleanup()}
}
module.exports={restrictions,suite,fixturePermissions};