const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
const {AgentRuntime}=require('../src/agent/agent-runtime');
const {AgentEngine}=require('../src/agent/agent-engine');
const {TASKS,createMockAdapter}=require('../scripts/benchmark-suite');

test('repair runtime retries a broken patch and reuses the verified strategy after restart',async t=>{
  // A nested node --test inherits the parent runner marker and may skip its tests.
  // This test file runs in its own Node test process. Restore the marker on exit.
  const marker = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (marker !== undefined) process.env.NODE_TEST_CONTEXT = marker; });
  const base=fs.mkdtempSync(path.join(__dirname,'../.repair-check-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const root=path.join(base,'workspace');
  fs.mkdirSync(root);
  const task=TASKS.find(x=>x.id==='bugfix-clamp-range');
  const broken=expr=>[{path:'range.js',content:task.fixture['range.js'].replace('Math.max(value, min)',expr)}];
  const origins=[];
  for(const round of [1,2]){
    for(const [name,data] of Object.entries(task.fixture))fs.writeFileSync(path.join(root,name),data);
    const attempts=[broken('value'),...(round===1?[broken('min')]:[]),task.mock.changes];
    const adapter=createMockAdapter(attempts);
    adapter.analyzeObjective=createMockAdapter(task.mock.changes).analyzeObjective;
    const hints=[],respond=adapter.respond;
    adapter.respond=async input=>{
      const hint=JSON.parse(input.messages[0].content).repairEvidence?.debuggingApproach;
      if(hint)hints.push(hint);
      return respond(input);
    };
    const runtime=new AgentRuntime({root,modelAdapter:adapter,autonomous:true,
      taskDirectory:path.join(base,'tasks'),memoryDirectory:path.join(base,'memory'),
      proposalEngine:new AgentEngine({recoveryDirectory:path.join(base,'recovery')})});
    const events=[];
    const result=await runtime.run(task.request,{onEvent:e=>{if(e.type==='repair_strategy')events.push(e)}});
    assert.equal(result.status,'completed',result.error || result.summary);
    assert.deepEqual(events.map(e=>e.method),round===1?['contract','isolate']:['isolate']);
    assert.ok(task.verify(root).passed);
    assert.equal(fs.readFileSync(path.join(root,'range.test.js'),'utf8'),task.fixture['range.test.js']);
    assert.deepEqual(hints,events.map(e=>e.guidance));
    origins.push(...events.map(e=>e.origin));
  }
  assert.deepEqual(origins,['diagnosis','alternate','project-memory']);
});