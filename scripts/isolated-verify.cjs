'use strict';
const { fork } = require('node:child_process');

// A fixture may leave a request in flight or emit an uncaught error after
// verify() resolves. Wait for a clean child exit before accepting a result.
function isolatedVerify(group, id, index, workspace, timeout = 15000) {
  return new Promise(resolve => {
    const path=require('node:path');
    const base=require('node:fs').realpathSync.native(path.resolve(__dirname,'..'));
    const args=require('../src/agent/restricted-suite').restrictions(workspace);
    for(const sub of ['scripts','src','node_modules'])args.push('--allow-fs-read='+path.resolve(base,sub)+path.sep+'*');
    args.push('--allow-fs-read='+path.resolve(base,'package.json'));
    const fixture=require('../src/agent/restricted-suite').fixturePermissions(group==='baseline'?id:null);
    // The trusted heldout harness never loads candidate code here. Its probes use --permission and an empty environment.
    if(group==='heldout')args.push('--allow-child-process');
    args.push(...fixture.args);
    const child = fork(__filename, [group, id, String(index), workspace], {
      silent: true, windowsHide: true, execArgv: args, cwd: workspace, env:{...fixture.env,SystemRoot:process.env.SystemRoot||"",WINDIR:process.env.WINDIR||""}
    });
    let result, diagnostic = '', expired = false;
    child.stdout.resume();
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(0, 2400); });
    child.on('message', message => { result = message; });
    child.on('error', error => { diagnostic = error.message; });
    const timer = setTimeout(() => { expired = true; child.kill(); }, timeout);
    child.on('close', (code, signal) => {
      clearTimeout(timer);fixture.cleanup();
      if (!expired && code === 0 && typeof result?.passed === 'boolean' && Array.isArray(result.details)) {
        resolve(result);
      } else {
        const reason = expired ? 'timeout' : 'exit ' + (signal || code);
        resolve({ passed: false, details: [id + ' verifier ' + reason + ' ' + diagnostic.trim()] });
      }
    });
  });
}
async function main() {
  const [group, id, index, workspace] = process.argv.slice(2);
  const suite = group === 'baseline' ? require('./benchmark-suite') : require('./heldout-eval.cjs');
  const task = suite.TASKS.find(item => item.id === id);
  const stage = (task.stages || [task])[Number(index)];
  process.send(await stage.verify(workspace));
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { isolatedVerify };
