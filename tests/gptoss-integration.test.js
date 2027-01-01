const test = require('node:test');
const assert = require('node:assert/strict');
const {OllamaModel} = require('../src/agent/ollama-model');

test('GPT-OSS keeps reasoning separate and receives the structured contract', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(JSON.parse(init.body));
    return Response.json({message:{thinking:'private',content:'{"answer":42}'},done:true});
  });
  const model = new OllamaModel({model:'gpt-oss:20b',numCtx:8192,autoDetectCapabilities:false});
  const messages = [{role:'system',content:'Test'}, {role:'user',content:'sum'}];
  const format = {type:'object',properties:{answer:{type:'integer'}},required:['answer']};
  assert.equal(await model.chat(messages,{think:false,format}), '{"answer":42}');
  assert.equal(calls[0].think,'low');
  assert.match(calls[0].messages[0].content,/answer/);
  assert.equal(messages[0].content,'Test');
  assert.deepEqual(calls[0].format,format);
  await model.chat(messages,{model:'qwen3:4b',think:false,format});
  assert.equal(calls[1].think,false);
  assert.deepEqual(calls[1].messages,messages);
  await model.chat(messages,{format:{oneOf:[format]}});
  assert.equal(calls[2].format,'json');
  assert.match(calls[2].messages[0].content,/answer/);
});

test('browser GPT draft uses chat and returns a pending edit', async t => {
  const path = require('node:path');
  const editor = require('../scripts/web-edits.cjs')(path.resolve(__dirname,'..'));
  let sent;
  t.mock.method(globalThis,'fetch',async (url, init)=>{
    sent = {url,...JSON.parse(init.body)};
    return Response.json({done:true,done_reason:'stop',eval_count:30,message:{content:JSON.stringify({source_chunk:'module.exports = 42;',complete:true})}});
  });
  const draft = await editor({action:'create',file:'projects/gptoss-approval-fixture.cjs',instruction:'Export 42',useGPT:true},new AbortController().signal);
  assert.match(sent.url,/api\/chat$/);
  assert.equal(sent.model,'gpt-oss:20b');
  assert.equal(sent.think,'low');
  assert.equal(sent.messages[1].role,'user');
  assert.match(sent.messages[1].content,/Export 42/);
  assert.ok(draft.ticket);
  assert.equal(draft.content,'module.exports = 42;');
});

test('GPT-OSS normalizes only one allowed tool call and rejects ambiguity', async t => {
  const model = new OllamaModel({model:'gpt-oss:20b',autoDetectCapabilities:false});
  const format = {oneOf:[{properties:{tool:{enum:['read_file']}}}]};
  let calls = [];
  t.mock.method(globalThis,'fetch',async()=>Response.json({message:{content:'',tool_calls:calls}}));
  const args = {path:'demo.js'};
  const expected = {type:'tool_call',tool:'read_file',arguments:args};
  for (const fn of [{name:'read_file',arguments:args},{name:'tool_call',arguments:expected}]) {
    calls = [{function:fn}];
    assert.deepEqual(JSON.parse(await model.chat([],{format})),expected);
  }
  calls.push(calls[0]);
  await assert.rejects(model.chat([],{format}),/unambiguous/);
  calls = [{function:{name:'unavailable',arguments:args}}];
  await assert.rejects(model.chat([],{format}),/unavailable/);
});
