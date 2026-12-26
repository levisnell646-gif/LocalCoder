const test = require("node:test");
const assert = require("node:assert/strict");
const { OllamaModel } = require("../src/agent/ollama-model");
const { createObjectiveDraft } = require("../src/agent/objective-engine");
const { requestClauses, checkedClauseAnalysis } = require("../src/agent/instruction-coverage");

const request = "Fix src/math.js to multiply. Keep the export unchanged.\nRun npm test only after approval; Do not edit other files.";
const clauses = requestClauses(request);
const item = (id, overrides = {}) => ({ id, kind: "action", meaning: "Respect this instruction", check: "Inspect relevant before and after evidence", question: "", ...overrides });
const full = () => JSON.stringify({ items: clauses.map((_, index) => item(index + 1)) });

test("clause tracking preserves file names, versions, decimals and punctuation", () => {
  assert.deepEqual(requestClauses("Use src/math.js and v1.2.3 with 3.14. Keep it unchanged;\nDo not run commands."), [
    "Use src/math.js and v1.2.3 with 3.14.", "Keep it unchanged;", "Do not run commands."
  ]);
});
test("complex analysis keeps every original instruction as an independent criterion", () => {
  const result = checkedClauseAnalysis(createObjectiveDraft(request), clauses, full());
  assert.equal(result.canonicalObjective, request);
  assert.deepEqual(result.requirements, clauses);
  assert.equal(result.acceptanceCriteria.length, 4);
  assert.ok(result.constraints.includes("Keep the export unchanged."));
  assert.ok(result.constraints.includes("Do not edit other files."));
  for (const [index, criterion] of result.acceptanceCriteria.entries()) {
    assert.ok(criterion.description.startsWith(clauses[index] + "\n"));
    assert.equal(criterion.status, "pending");
  }
});
test("an omitted, duplicate or invented instruction id cannot become ready", () => {
  for (const items of [[item(1)], [item(1),item(2),item(2),item(4)], [item(1),item(2),item(3),item(9)]]) {
    assert.throws(() => checkedClauseAnalysis(createObjectiveDraft(request), clauses, JSON.stringify({items})), /instruction/i);
  }
});
test("a missing verification method is rejected", () => {
  const items = clauses.map((_, i) => item(i+1));
  items[1].check = "";
  assert.throws(() => checkedClauseAnalysis(createObjectiveDraft(request), clauses, JSON.stringify({items})), /observable check/);
});
test("an unresolved blocking question prevents execution", () => {
  const items = clauses.map((_, i) => item(i+1));
  items[0].question = "Which multiplication behavior?";
  const result = checkedClauseAnalysis(createObjectiveDraft(request), clauses, JSON.stringify({items}));
  assert.equal(result.status, "needs_clarification");
});
test("model retries incomplete coverage once, then returns exact clause criteria", async () => {
  const model = new OllamaModel({model:"qwen3:4b"});
  let calls = 0;
  model.chat = async (messages, options) => {
    calls++;
    assert.equal(options.think,false);
    assert.equal(options.format.properties.items.type,"array");
    assert.equal(JSON.parse(messages[1].content).request, request);
    if(calls === 1) return JSON.stringify({items:[item(1)]});
    assert.ok(JSON.parse(messages[1].content).correction);
    return full();
  };
  const result = await model.analyzeObjective(createObjectiveDraft(request));
  assert.equal(calls,2);
  assert.equal(result.acceptanceCriteria.length,4);
});
test("repeated missing coverage fails closed after two calls", async () => {
  const model = new OllamaModel({model:"qwen3:4b"}); let calls=0;
  model.chat=async()=>{calls++;return '{"items":[]}';};
  await assert.rejects(model.analyzeObjective(createObjectiveDraft(request)), /analysis rejected/);
  assert.equal(calls,4);
});
test("more than thirty clauses are rejected instead of silently truncated", async () => {
  const model = new OllamaModel({model:"qwen3:4b"});
  model.chat=async()=>{throw new Error("unexpected model call");};
  await assert.rejects(model.analyzeObjective(createObjectiveDraft(Array.from({length:31},(_,i)=>"Task "+i+".").join("\n"))),/Too many/);
});
test("cancelled analysis does not retry", async () => {
  const model=new OllamaModel({model:"qwen3:4b"});
  const controller=new AbortController();
  model.chat=async()=>{controller.abort(new Error("Cancelled"));return '{"items":[]}';};
  await assert.rejects(model.analyzeObjective(createObjectiveDraft(request),{signal:controller.signal}),/Cancelled/);
});

test("numbered list markers stay attached to their instruction", () => {
  assert.deepEqual(requestClauses("1. Read src/math.js.\n2. Keep the export unchanged.\n3. Do not edit tests."), [
    "1. Read src/math.js.", "2. Keep the export unchanged.", "3. Do not edit tests."
  ]);
});

test("large requests advance in bounded batches with global ids", async () => {
  const model = new OllamaModel({model:"qwen3:4b"});
  const batches = [];
  model.chat = async (messages, options) => {
    const ids = JSON.parse(messages[1].content).instructions.map(entry => entry.id);
    batches.push(ids);
    assert.equal(options.timeoutMs, 60000);
    assert.ok(options.numPredict <= 352);
    return JSON.stringify({items:ids.map(id=>item(id))});
  };
  const result = await model.analyzeObjective(createObjectiveDraft(Array.from({length:9},(_,i)=>"Task "+i+".").join("\n")));
  assert.deepEqual(batches,[[1,2,3,4],[5,6,7,8],[9]]);
  assert.equal(result.acceptanceCriteria.length,9);
});

test("timeout splits a batch without dropping any instruction", async () => {
  const model = new OllamaModel({model:"qwen3:4b"});
  const batches = [];
  model.chat = async (messages, options) => {
    const ids = JSON.parse(messages[1].content).instructions.map(entry => entry.id);
    batches.push(ids);
    if (ids.length===4) throw new DOMException("Timed out","TimeoutError");
    return JSON.stringify({items:ids.map(id=>item(id))});
  };
  const result = await model.analyzeObjective(createObjectiveDraft(request));
  assert.deepEqual(batches,[[1,2,3,4],[1,2],[3,4]]);
  assert.equal(result.acceptanceCriteria.length,4);
});

test("persistent timeouts fail closed with a bounded number of calls", async () => {
  const model = new OllamaModel({model:"qwen3:4b"});
  let calls=0;
  model.chat = async()=>{calls++;throw new DOMException("Timed out","TimeoutError");};
  await assert.rejects(model.analyzeObjective(createObjectiveDraft(request)),/timed out/i);
  assert.equal(calls,3);
});

test("non-timeout transport failures are not retried", async () => {
  const model = new OllamaModel({model:"qwen3:4b"});
  let calls=0;
  model.chat=async()=>{calls++;throw new Error("Transport denied");};
  await assert.rejects(model.analyzeObjective(createObjectiveDraft(request)),/Transport denied/);
  assert.equal(calls,1);
});

test("cancellation after a valid batch prevents further work", async () => {
  const model = new OllamaModel({model:"qwen3:4b"});
  const controller=new AbortController();
  let calls=0;
  model.chat=async()=>{calls++;controller.abort(new Error("Cancelled"));return full();};
  await assert.rejects(model.analyzeObjective(createObjectiveDraft(request),{signal:controller.signal}),/Cancelled/);
  assert.equal(calls,1);
});

test("Ollama sends token cap and retains the configured timeout ceiling", async () => {
  const model = new OllamaModel({model:"qwen3:4b",timeoutMs:1000});
  const originalFetch = global.fetch;
  try {
    global.fetch = async (url, options) => {
      assert.equal(url,"http://127.0.0.1:11434/api/chat");
      const body=JSON.parse(options.body);
      assert.equal(body.options.num_predict,192);
      assert.equal(body.think,false);
      assert.ok(options.signal instanceof AbortSignal);
      return {ok:true,json:async()=>({message:{content:"{}"}})};
    };
    await model.chat([], {think:false,numPredict:192,timeoutMs:60000});
  } finally {global.fetch=originalFetch;}
});

test("held-out lexical screen does not pass echoed original clauses alone", () => {
  const {cases,grade}=require("../scripts/instruction-heldout");
  const [prompt, expected]=cases[0];
  const output=checkedClauseAnalysis(createObjectiveDraft(prompt),requestClauses(prompt),JSON.stringify({
    items:[item(1),item(2)]
  }));
  const scored=grade(prompt,output,expected);
  assert.equal(scored.structuralPass,true);
  assert.equal(scored.lexicalPass,false);
});

test("approval and conditional restrictions survive incorrect model classification", () => {
  const prompt="Create report.md. Ask before running commands. If tests fail, stop. Leave config.js untouched.";
  const parts=requestClauses(prompt);
  const result=checkedClauseAnalysis(createObjectiveDraft(prompt),parts,JSON.stringify({items:parts.map((_,i)=>item(i+1))}));
  assert.deepEqual(result.constraints,parts.slice(1));
});

test("circular instruction-text checks are rejected rather than accepted as outcome evidence", () => {
  for (const check of ["Instruction text matches request", "Instruction text: 'Fix src/math.js'"]) {
    const items=clauses.map((_,i)=>item(i+1));
    items[0].check=check;
    assert.throws(()=>checkedClauseAnalysis(createObjectiveDraft(request),clauses,JSON.stringify({items})),/observable outcome check/);
  }
});

 test("duplicate batch identifiers recover through individual global ids", async () => {
  const model = new OllamaModel({model:"qwen3:4b"});
  const batches = [];
  model.chat = async messages => {
    const ids = JSON.parse(messages[1].content).instructions.map(entry => entry.id);
    batches.push(ids);
    return JSON.stringify({items:ids.map(id=>item(ids.length>1 ? ids[0] : id))});
  };
  const result = await model.analyzeObjective(createObjectiveDraft(request));
  assert.deepEqual(batches,[[1,2,3,4],[1,2,3,4],[1],[2],[3],[4]]);
  assert.equal(result.acceptanceCriteria.length,4);
  assert.deepEqual(result.requirements,clauses);
});
