const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {AgentOrchestrator}=require("../src/agent/orchestrator");
const {ToolExecutor}=require("../src/agent/tool-executor");
const {webDraft}=require("../src/agent/web-draft");
const req="Build a complete, functional task management web application inside projects/task-manager/. Requirements: - Professional dark-themed interface. - Create, edit, delete and complete tasks. - Task priorities, deadlines and categories. - Search, sorting and filtering. - Persistent data storage. - Separate HTML, CSS and JavaScript files. - Responsive layout. - Functional automated tests. Plan the architecture before writing code. Implement the application, execute the tests, investigate failures and repair them independently. If an approach fails, try an alternative approach. Verify every requirement before claiming completion. Do not modify LocalCoder's own source code, weaken tests or bypass permissions. Provide a final report describing what you built, actual test results, problems encountered and anything that remains unfinished.";
const dir="projects/task-manager";
test("web draft holds four turns for one checked proposal",async t=>{
  const root=fs.mkdtempSync(path.resolve(".draft-test-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const executor=new ToolExecutor({root});
  const names=["index.html","styles.css","app.js","app.test.js"];
  let i=0;
  const model={async respond(){
    if(i===4)return {type:"final",summary:"Draft only",acceptanceEvidence:[]};
    assert.ok(!executor.proposal);
    return {type:"tool_call",tool:"propose_changes",arguments:{summary:"part",changes:[{path:dir+"/"+names[i++],content:["<script src='app.js'></script>","body{}","module.exports=1","require('node:test')('value',()=>require('node:assert').equal(require('./app'),1))"][i-1]}]}};
  }};
  await new AgentOrchestrator({model,executor,maxIterations:6}).run({originalRequest:req,canonicalObjective:req,acceptanceCriteria:[{id:"a",description:"build",verification:"inspect"}],constraints:[],exclusions:[],requirements:[]});
  assert.deepEqual(executor.proposal.changes.map(c=>c.path.split(path.sep).join("/")),names.map(n=>dir+"/"+n));
  assert.equal(fs.existsSync(path.join(root,"projects")),false);
});
test("web draft rejects scope escapes and tests cannot substitute for application code",()=>{
  const d=webDraft(dir,req);
  assert.throws(()=>d.add({changes:[{path:"other/a.js",content:"abc"}]}));
  assert.equal(d.add({changes:["index.html","a.css","test.js"].map(n=>({path:dir+"/"+n,content:"abc"}))}),null);
  assert.deepEqual(d.missing(),["script"]);
  assert.equal(webDraft(dir,"Create a single HTML page"),null);
});