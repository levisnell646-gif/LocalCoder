const test=require("node:test");
const assert=require("node:assert/strict");
const {createLane,createPair}=require("../src/agent/local-pair");
test("local pair serializes roles and unloads only on switches",async()=>{
  const log=[];
  const perform=async name=>{log.push(name);await new Promise(r=>setImmediate(r));log.push("end")};
  const pair=createPair(createLane(async name=>log.push("release "+name)),name=>({
    respond:()=>perform(name),analyzeObjective:()=>perform(name)
  }));
  await Promise.all([pair.analyzeObjective({}),pair.respond({}),pair.respond({}),
    pair.forRole("debugger").respond({}),pair.forRole("reviewer").respond({})]);
  const p="qwen3.5:4b", c="qwen2.5-coder:7b";
  assert.deepEqual(log,[p,"end","release "+p,c,"end",c,"end","release "+c,p,"end",p,"end"]);
});
test("local pair falls back once and honors cancellation",async()=>{
  let calls=0;
  const pair=createPair(createLane(async()=>{}),name=>({respond:async()=>{
    calls++;
    if(name.includes("coder"))throw Error("Ollama request failed: 404");
    return name;
  }}));
  assert.equal(await pair.respond({}),"qwen3.5:4b");
  await pair.respond({});
  await assert.rejects(pair.respond({signal:AbortSignal.abort()}),{name:"AbortError"});
  assert.equal(calls,3);
});
