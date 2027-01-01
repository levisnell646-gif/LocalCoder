const test = require("node:test");
const assert = require("node:assert/strict");
const { compactConversation, collectEvidence, compactToolResult } = require("../src/agent/context-manager");
const { OllamaModel } = require("../src/agent/ollama-model");
const { createObjectiveDraft } = require("../src/agent/objective-engine");
const request = "Build a complete, functional task management web application inside projects/task-manager/. Requirements: - Professional dark-themed interface. - Create, edit, delete and complete tasks. - Task priorities, deadlines and categories. - Search, sorting and filtering. - Persistent data storage. - Separate HTML, CSS and JavaScript files. - Responsive layout. - Functional automated tests. Plan the architecture before writing code. Implement the application, execute the tests, investigate failures and repair them independently. If an approach fails, try an alternative approach. Verify every requirement before claiming completion. Do not modify LocalCoder's own source code, weaken tests or bypass permissions. Provide a final report describing what you built, actual test results, problems encountered and anything that remains unfinished.";
test("browser checklist survives blocked calls in long conversations", () => {
  const messages = [{ role:"user", content:request }];
  for (let i=0;i<5;i++) {
    messages.push({role:"assistant",content:JSON.stringify({type:"tool_call",tool:"propose_changes",
      arguments:{changes:[{path:"projects/task-manager/index.html",content:"x".repeat(9000)}]}})});
    messages.push({role:"user",content:JSON.stringify({toolResult:{error:"Rejected edit"},instruction:"Fix syntax"})});
  }
  assert.ok(compactConversation(messages).compacted);
  assert.equal(collectEvidence(messages).at(-1).result.error,"Rejected edit");
  assert.match(compactToolResult("read_file",undefined).error,/Missing/);
  assert.equal(compactToolResult("read_file",{error:"denied"}).error,"denied");
  assert.ok(collectEvidence([{role:"user",content:JSON.stringify({toolResult:{reused:true}})}])[0].result.blocked);
});
test("invalid planner checklist recovers literal requirements and keeps verification pending",async()=>{
  const model=new OllamaModel({model:"qwen3.5:4b"});
  model.chat=async()=>JSON.stringify({canonicalObjective:request,acceptanceCriteria:[]});
  const obj=await model.analyzeObjective(createObjectiveDraft(request),{});
  assert.equal(obj.originalRequest,request);
  assert.ok(obj.constraints.some(c=>c.includes("Do not modify")));
  assert.ok(obj.acceptanceCriteria.every(c=>c.status==="pending"));
  assert.ok(obj.acceptanceCriteria.some(c=>c.description.includes("Persistent data")));
  await assert.rejects(model.analyzeObjective(createObjectiveDraft("Explain this project"),{}),/invalid/);
});