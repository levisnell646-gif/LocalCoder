const test = require('node:test');
const assert = require('node:assert/strict');
const { AgentOrchestrator, HARD_MAX_ITERATIONS } = require('../src/agent/orchestrator');
const objective = {originalRequest:'Read a.js and b.js and explain both files. Do not modify files.',
  canonicalObjective:'Explain both files', requirements:[], constraints:[], exclusions:[],
  acceptanceCriteria:['a.js','b.js'].map((file,i)=>({id:'AC-'+i,description:'Explain '+file, verification:'Inspect '+file}))};
test('resume an exhausted checkpoint with the next file and bounded lifetime', async () => {
  const reads = [];
  function agent() {
    const executor = {async execute(tool,args) {
      reads.push(args.path);
      const result = {path:args.path,content:'// fixture'};
      this.taskState.recordObservation({type:'tool_result', tool, result});
      return result;
    }};
    const model = {async respond({messages}) {
      const hint = JSON.parse(messages.at(-1).content).taskHandoff;
      return {type:'tool_call',tool:'read_file',arguments:{path:hint.nextFiles[0]}};
    }};
    return new AgentOrchestrator({executor,model,maxIterations:1});
  }
  const first = await agent().run(objective);
  assert.deepEqual(reads,['a.js'],JSON.stringify(first.task.errors));
  const saved = JSON.parse(JSON.stringify(first.task));
  const second = await agent().run(objective,{resumeSnapshot:saved});
  assert.deepEqual(reads,['a.js','b.js'],JSON.stringify(second.task.errors));
  assert.equal(second.task.iteration,2);
  assert.equal(second.status,'partially_completed');
  assert.ok(!second.task.conversation.some(m=>m.content.includes('taskHandoff')));
  saved.iteration = HARD_MAX_ITERATIONS;
  const capped = await agent().run(objective,{resumeSnapshot:saved});
  assert.equal(capped.task.iteration,HARD_MAX_ITERATIONS);
  assert.equal(reads.length,2);
});
