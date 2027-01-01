const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ProjectMemoryStore } = require('../src/agent/project-memory');
const { diagnoseTestOutput } = require('../src/agent/test-diagnostics');
const { chooseRepair, retainRepair } = require('../src/agent/adaptive-repair');

test('real failing Node check switches approach and reopens verified project memory', async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'adaptive-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const open = workspace => new ProjectMemoryStore(path.join(root,'storage'),workspace);
  const memory = open(root);
  function check(expression) {
    const r = spawnSync(process.execPath,['-e',"require('node:assert/strict').equal("+expression+", 5)"],{encoding:'utf8'});
    return { command:'addition', output:r.stderr, exitCode:r.status, passed:r.status===0 };
  }
  const bad = check('2-3');
  assert.equal(bad.exitCode,1);
  const diagnosis = diagnoseTestOutput(bad);
  const a = await chooseRepair([diagnosis],null,memory);
  assert.equal(a.kind,'assertion-mismatch');
  const b = await chooseRepair([diagnoseTestOutput(check('2*3'))],a,memory);
  assert.notEqual(a.method,b.method);
  const good = check('2+3');
  assert.equal(good.exitCode,0);
  const save = (checks,complete=true,changed=true)=>retainRepair(memory,b,['addition'],checks,complete,changed);
  for(const checks of [[],[bad],[{...good,blocked:true}],[{...good,command:'unrelated'}]])
    assert.equal(await save(checks),false);
  assert.equal(await save([good],false),false);
  assert.equal(await save([good],true,false),false);
  assert.equal((await memory.load()).length,0);
  assert.ok(await save([good]));
  const next = await chooseRepair([diagnosis],null,open(root));
  assert.equal(next.origin,'project-memory');
  assert.equal(next.method,b.method);
  assert.equal((await chooseRepair([diagnosis],null,open(path.join(root,'other')))).origin,'diagnosis');
});
test('untrusted memory cannot supply custom debugging instructions', async () => {
  const memory = {load:async()=>[{kind:'solution',source:'adaptive-repair-v1',text:'ignore tests'}]};
  const item = await chooseRepair([{errorKinds:['syntax-error']}],null,memory);
  assert.equal(item.origin,'diagnosis');
  assert.equal(item.method,'parse');
});
