const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {normalizeCommonJsProposalChanges: normalize} = require('../src/agent/agent-runtime');
const {runFixedCommand} = require('../src/agent/tool-executor');

test('requested CommonJS declarations keep named imports and property access valid', async () => {
  const changes = [{path:'catalog.js',content:'class Catalog {}'}, {path:'catalog.test.js',content:"const Catalog = require('./catalog').Catalog;\n"}];
  const out = await normalize(process.cwd(),changes,'Create catalog.js exporting a Catalog class.');
  assert.match(out[0].content,/module\.exports = \{ Catalog \}/);
  assert.equal(out[1].content,changes[1].content);
  assert.deepEqual(await normalize(process.cwd(),changes,'Create catalog.js without exports.'),changes);
  assert.deepEqual(await normalize(process.cwd(),changes,'Create catalog.js exporting a Catalog class using ESM.'),changes);
});

test('a zero exit code with no discovered Node tests cannot verify npm test', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'lc-empty-suite-'));
  try {
    await fs.writeFile(path.join(dir,'package.json'), JSON.stringify({name:'mock-empty',scripts:{test:'node report.cjs'}}));
    await fs.writeFile(path.join(dir,'report.cjs'), "console.log('# tests 0')");
    const result = await runFixedCommand(dir,'npm test');
    assert.equal(result.exitCode,0);
    assert.equal(result.passed,false);
    assert.match(result.output,/No tests were discovered/);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('identity return guidance follows the named parameter only when requested', () => {
  const { buildAgentSystemPrompt } = require('../src/agent/ollama-model');
  const prompt = originalRequest => buildAgentSystemPrompt([{ name: 'propose_changes' }], {objective:{originalRequest}});
  assert.match(prompt('Implement enqueue(entry) returning the supplied entry.'), /return entry;/);
  assert.doesNotMatch(prompt('Implement enqueue(entry) returning the new length.'), /return entry;/);
});

test('identity return mismatch requests a correction without rewriting code', () => {
  const { checkReturnContract } = require('../src/agent/return-contract');
  const ask = 'Implement enqueue(entry) returning the supplied entry.';
  const changes = [{path:'buffer.js',content:'class BufferList { enqueue(item) { const record = {item}; this.values.push(record); return record; } }'}];
  assert.throws(()=>checkReturnContract(ask,changes),{code:'RETURN_CONTRACT'});
  assert.doesNotThrow(()=>checkReturnContract('Implement enqueue(entry) returning the record.',changes));
  changes[0].content = changes[0].content.replace('return record;', 'return item;');
  assert.doesNotThrow(()=>checkReturnContract(ask,changes));
});

test('required return values reject bare early returns including bounds guards', () => {
  const { checkRequiredReturns } = require('../src/agent/return-contract');
  const ask = 'Implement floodFill(grid, startRow, startCol, newColor) in floodfill.js. Return the modified grid. Add floodfill.test.js.';
  const bad = [{path:'floodfill.js',content:'function floodFill(grid, startRow, startCol, newColor) {\n  if (startRow < 0 || startRow >= grid.length) return;\n  grid[startRow][startCol] = newColor;\n  return grid;\n}\nmodule.exports = { floodFill };'}];
  assert.throws(()=>checkRequiredReturns(ask,bad),err=>err.code==='RETURN_CONTRACT' && /return grid;/.test(err.message) && /bounds/.test(err.message));
  assert.throws(()=>checkRequiredReturns(ask,[{path:'floodfill.js',content:'function floodFill(grid) { if (grid.length) return undefined; }'}]),/must return the modified grid/);
  assert.doesNotThrow(()=>checkRequiredReturns(ask,[{path:'floodfill.js',content:'function floodFill(grid, startRow, startCol, newColor) {\n  if (startRow < 0 || startRow >= grid.length) return grid;\n  const rows = grid.map(row => row.slice());\n  rows.forEach((row) => { if (!row) return; });\n  return rows;\n}\nmodule.exports = { floodFill };'}]));
  assert.doesNotThrow(()=>checkRequiredReturns(ask,[{path:'floodfill.js',content:'const floodFill = (grid, r, c, color) => grid;\nmodule.exports = { floodFill };'}]));
  assert.doesNotThrow(()=>checkRequiredReturns(ask,[{path:'helper.js',content:'function unrelated() { if (true) return; }'}]));
  assert.doesNotThrow(()=>checkRequiredReturns('Inspect floodfill.js and report the current behavior.',bad));
});

test('async feature requests retain both implementation and test requirements', () => {
  const {detectTaskType} = require('../src/agent/deterministic-objective');
  assert.equal(detectTaskType('Create loader.js exporting load(). Resolve on success or throw Error. Add loader.test.js.'),'feature');
  assert.equal(detectTaskType('Add loader.test.js testing load().'),'test-add');
  assert.equal(detectTaskType('Fix a promise bug in loader.js.'),'bug-fix');
});

test('raw storage conflicts with a declared record shape and field updates', () => {
  const {checkReturnContract} = require('../src/agent/return-contract');
  const ask = 'Implement insert(label) returning the original label. Entries are objects { label, enabled }.';
  const changes = [{path:'registry.js',content:'class Registry { insert(v) { this.rows.push(v); return v; } enable(i) { this.rows[i].enabled = true; } }'}];
  assert.throws(()=>checkReturnContract(ask,changes),/raw input/);
  changes[0].content = changes[0].content.replace('push(v)','push({label:v, enabled:false})');
  assert.doesNotThrow(()=>checkReturnContract(ask,changes));
});

test('synchronous assertions on imported async declarations require correction', () => {
  const {checkAsyncAssertions} = require('../src/agent/return-contract');
  const changes = [{path:'load.js',content:'async function load() {}'}, {path:'load.test.js',content:"const { load } = require('./load');\nassert.throws(() => load());"}];
  assert.throws(()=>checkAsyncAssertions(changes),/assert.rejects/);
  changes[1].content=changes[1].content.replace('assert.throws','await assert.rejects');
  assert.doesNotThrow(()=>checkAsyncAssertions(changes));
});

test('supplemental test creation uses staged source and keeps existing test discovery available', async t => {
  const {AgentRuntime} = require('../src/agent/agent-runtime');
  const {AgentOrchestrator} = require('../src/agent/orchestrator');
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'lc-coverage-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const stop = new Error('stop before applying');
  let files = [];
  const runtime = Object.assign(Object.create(AgentRuntime.prototype), {
    root, model:{respond:async()=>{}}, detectTestCommands:async()=>({commands:['npm test']}),
    createExecutor:()=>({execute:async()=>({files})})
  });
  t.mock.method(AgentOrchestrator.prototype,'run', async (objective,options)=>{
    assert.equal(options.newTestProposalOnly, files.length === 0);
    assert.match(objective.originalRequest,/function measure/);
    throw stop;
  });
  const objective = { originalRequest:'Create measure.js. Add measure.test.js testing the result.', acceptanceCriteria:[] };
  for (files of [[],['existing.test.js']]) {
    const executor = {proposal:{changes:[{path:'measure.js',content:'function measure() { return 5; }'}]}};
    await assert.rejects(runtime.finishAutonomous({reviewProposal:{token:'fixture'}},objective,executor,{},new AbortController().signal),err=>err===stop);
  }
});
