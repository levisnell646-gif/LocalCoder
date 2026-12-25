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
  assert.equal(calls,2);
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
