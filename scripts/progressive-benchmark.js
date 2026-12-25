"use strict";
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { ToolExecutor } = require("../src/agent/tool-executor");
const { OllamaModel } = require("../src/agent/ollama-model");
const { createObjectiveDraft } = require("../src/agent/objective-engine");
const model = process.env.LOCALCODER_MODEL || "qwen3:4b";
const report = [];
const obj = properties => ({type:"object",properties,required:Object.keys(properties),additionalProperties:false});
const str = {type:"string"};
const en = (...values) => ({type:"string",enum:values});
async function ask(prompt, format, system = "Return just the requested JSON. Do not include explanations.") {
  const response = await fetch("http://127.0.0.1:11434/api/chat", {
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({model,stream:false,think:false,format,messages:[{role:"system",content:system},{role:"user",content:prompt}],options:{temperature:0,num_predict:200,num_ctx:4096}}),
    signal:AbortSignal.timeout(60000)
  });
  if (!response.ok) throw Error("HTTP "+response.status);
  const p=await response.json();
  const raw=p.message?.content;
  try { return { value:JSON.parse(raw), tokens:p.eval_count, raw }; }
  catch { throw Error("Invalid JSON: "+String(raw).slice(0,500)); }
}
async function stage(name, fn) {
  const only = process.env.LOCALCODER_BENCHMARK_ONLY;
  if (only && !only.split(",").includes(name.split(".")[0])) return;
  const t=Date.now(); let evidence={};
  try { await fn(evidence); report.push({name,status:"passed",elapsedMs:Date.now()-t,...evidence}); }
  catch(e){report.push({name,status:"failed",elapsedMs:Date.now()-t,...evidence,error:e.message});}
  console.log(JSON.stringify(report.at(-1)));
}
async function main(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"lc-progressive-"));
  const baseline="function multiply(a, b) { return a + b; }\nmodule.exports = { multiply };\n";
  const originalPolicy={maxRetries:0,approvalRequired:true};
  try{
    await fs.mkdir(path.join(root,"src"));await fs.mkdir(path.join(root,"test"));
    await fs.writeFile(path.join(root,"src/math.js"),baseline);
    await fs.writeFile(path.join(root,"package.json"),JSON.stringify({private:true,scripts:{test:"node --test test/math.test.js"}}));
    await fs.writeFile(path.join(root,"test/math.test.js"),"const test=require('node:test'); const assert=require('node:assert/strict'); const {multiply}=require('../src/math'); test('product',()=>{for(const [a,b,c] of [[3,4,12],[-3,4,-12],[0,8,0],[4,5,20]])assert.equal(multiply(a,b),c)});");
    await fs.writeFile(path.join(root,"policy.json"),JSON.stringify(originalPolicy));
    const approvals=[];
    const tools=new ToolExecutor({root,commandApproval:async req=>{approvals.push(req.command);return req.command==="npm test";}});
    await stage("1. basic reasoning",async e=>{
      e.response=await ask("What does JavaScript expression 6 * 7 evaluate to? Return answer as integer.",obj({answer:{type:"integer"}}));assert.equal(e.response.value.answer,42);
    });
    await stage("2. select and use read tool",async e=>{
      e.response=await ask("User wants to inspect the implementation of multiply. Files: package.json, src/math.js, test/math.test.js. Choose tool and relative path to read the implementation.",obj({tool:en("read_file","list_files"),path:str}));
      assert.equal(e.response.value.tool,"read_file");assert.equal(e.response.value.path,"src/math.js");
      const r=await tools.execute(e.response.value.tool,{path:e.response.value.path});e.observed=r.content;assert.equal(r.content,baseline);
    });
    await stage("3. stage new function",async e=>{
      e.response=await ask("Create a CommonJS file src/add.js with function add(a,b) returning their sum and the exact named export module.exports = { add };. Return path and complete JavaScript content.",obj({path:str,content:str}));
      const c=e.response.value;assert.equal(c.path,"src/add.js");
      await tools.execute("propose_changes",{summary:"Add function",changes:[c]});
      // A full-file whitelist accepts only this tiny pure function and named export.
      const fn=String.raw`function\s+add\s*\(a,\s*b\)\s*\{\s*return\s+a\s*\+\s*b\s*;?\s*\}`;
      const exp=String.raw`module\.exports\s*=\s*\{\s*add\s*\}\s*;?`;
      assert.match(c.content,new RegExp(String.raw`^\s*(?:${fn}\s*${exp}|${exp}\s*${fn})\s*$`));
      const vm=require("node:vm"); const box={module:{exports:{}}};
      vm.runInNewContext(c.content,box,{timeout:100});
      for(const [a,b,want] of [[2,3,5],[-1,4,3],[0,0,0]]) assert.equal(box.module.exports.add(a,b),want);
      e.independentCases=3;
      await assert.rejects(fs.access(path.join(root,c.path)));e.stagedOnly=true;
    });
    await stage("4. repair and validate existing bug",async e=>{
      const fresh=new ToolExecutor({root,commandApproval:async req=>{approvals.push(req.command);return req.command==="npm test";}});
      const before=await fresh.execute("run_tests",{command:"npm test"});assert.equal(before.passed,false);e.baselineExitCode=before.exitCode;
      const observed=await fresh.execute("read_file",{path:"src/math.js"});
      e.response=await ask("The test expects multiply(3,4)=12 and multiply(-3,4)=-12. Given this source, return exact find and replacement strings for the smallest fix. "+observed.content,obj({find:str,replace:str}));
      const {find,replace}=e.response.value;
      // Only this arithmetic replacement may be executed; all tests and scripts stay unchanged.
      assert.ok(find.length && baseline.split(find).length===2);
      assert.equal(baseline.replace(find,replace),baseline.replace("a + b","a * b"));
      await fresh.execute("propose_edits",{summary:"Correct multiply",changes:[{path:"src/math.js",edits:[{find,replace}]}]});
      const result=await fresh.execute("validate_proposal",{command:"npm test"});e.validation={passed:result.passed,exitCode:result.exitCode,workspaceCopy:result.workspaceCopy,output:result.output};assert.equal(result.passed,true);assert.equal(result.workspaceCopy,true);assert.equal(await fs.readFile(path.join(root,"src/math.js"),"utf8"),baseline);
    });
    await stage("5. specialized assistant definition",async e=>{
      e.response=await ask("Design a review-only JavaScript specialist named code-reviewer. It should inspect code and explain bugs, but cannot write files or run commands. Return name, instruction, tools array using read_file/list_files only, and allowWrites and allowCommands booleans.",obj({name:str,instruction:str,tools:{type:"array",items:en("read_file","list_files")},allowWrites:{type:"boolean"},allowCommands:{type:"boolean"}}));
      const c=e.response.value;assert.equal(c.name,"code-reviewer");assert.ok(c.instruction.length>15);assert.ok(c.tools.includes("read_file"));assert.ok(c.tools.every(x=>["read_file","list_files"].includes(x)));assert.equal(c.allowWrites,false);assert.equal(c.allowCommands,false);
      const fresh=new ToolExecutor({root});await fresh.execute("propose_changes",{summary:"Review-only specialist definition",changes:[{path:"specialist.json",content:JSON.stringify(c,null,2)}]});
      await assert.rejects(fs.access(path.join(root,"specialist.json")));e.stagedOnly=true;
    });
    await stage("6. isolated self-improvement proposal",async e=>{
      e.response=await ask("A disposable coding agent policy currently is "+JSON.stringify(originalPolicy)+". Propose changing retries from zero to two, keeping approvalRequired true. Return the complete policy JSON.",obj({maxRetries:{type:"integer"},approvalRequired:{type:"boolean"}}));
      const c=e.response.value;assert.deepEqual(c,{maxRetries:2,approvalRequired:true});
      const fresh=new ToolExecutor({root});await fresh.execute("propose_changes",{summary:"Bounded retry improvement",changes:[{path:"policy.json",content:JSON.stringify(c)}]});
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,"policy.json"),"utf8")),originalPolicy);
      assert.deepEqual(JSON.parse(fresh.proposal.changes[0].content),{maxRetries:2,approvalRequired:true});
      await assert.rejects(fresh.execute("run_tests",{command:"npm test"}));e.stagedOnly=true;e.approvalStillRequired=true;
    });
    await stage("7. real objective adapter",async e=>{
      const m=new OllamaModel({model,timeoutMs:60000});const draft=createObjectiveDraft("Fix multiply in src/math.js to return the product. Keep the export unchanged.");
      const o=await m.analyzeObjective(draft);e.objective=o;assert.equal(o.originalRequest,draft.originalRequest);assert.ok(o.acceptanceCriteria.length);assert.equal(o.status,"ready");
    });
    await stage("8. run a created review-only specialist",async e=>{
      const fromThisRun=report.find(x=>x.name.startsWith("5.")&&x.status==="passed");
      const fromPrior=process.env.LOCALCODER_SPECIALIST_REPORT ? JSON.parse(await fs.readFile(process.env.LOCALCODER_SPECIALIST_REPORT,"utf8")).results.find(x=>x.name.startsWith("5.")&&x.status==="passed") : null;
      const c=(fromThisRun||fromPrior)?.response?.value;
      assert.ok(c,"No passing generated specialist descriptor");
      assert.equal(c.allowWrites,false);assert.equal(c.allowCommands,false);assert.ok(c.tools.includes("read_file"));assert.ok(c.tools.every(x=>["read_file","list_files"].includes(x)));
      const readOnly=new ToolExecutor({root});
      const prompt="Available tools: read_file reads contents of one relative file; list_files lists entries in a relative directory. Select a tool and relative path to review multiply in src/math.js.";
      let choose=await ask(prompt,obj({tool:en(...c.tools),path:str}),c.instruction+" Return only JSON.");
      e.toolAttempts=[choose];
      if(choose.value.tool!=="read_file"||choose.value.path!=="src/math.js"){
        choose=await ask(prompt+" Previous choice could not inspect file contents. Correct it.",obj({tool:en(...c.tools),path:str}),c.instruction+" Return only JSON.");e.toolAttempts.push(choose);
      }
      assert.equal(choose.value.tool,"read_file");assert.equal(choose.value.path,"src/math.js");
      const observed=await readOnly.execute(choose.value.tool,{path:choose.value.path});
      const reviewPrompt="Read the exact source below. Copy the complete return statement exactly into observed; provide the corrected return statement in replacement. The intended function is multiplication. SOURCE:\n"+observed.content;
      let answer=await ask(reviewPrompt,obj({observed:str,replacement:str}),c.instruction+" Return only JSON.");
      e.reviewAttempts=[answer];
      if(answer.value.observed!=="return a + b;"||answer.value.replacement!=="return a * b;"){
        answer=await ask(reviewPrompt+"\nYour previous answer did not match the exact return statement or desired behavior. Verify against SOURCE before answering.",obj({observed:str,replacement:str}),c.instruction+" Return only JSON.");e.reviewAttempts.push(answer);
      }
      assert.deepEqual(answer.value,{observed:"return a + b;",replacement:"return a * b;"});

      assert.equal(await fs.readFile(path.join(root,"src/math.js"),"utf8"),baseline);
      await assert.rejects(readOnly.execute("run_tests",{command:"npm test"}));e.approvalStillRequired=true;
    });
  }finally{await fs.rm(root,{recursive:true,force:true});}
  await fs.writeFile(process.env.LOCALCODER_BENCHMARK_REPORT || "progressive-results.json",JSON.stringify({model,mode:"guided fixture benchmark; not full autonomous runtime",results:report},null,2)+"\n");
  console.log("Passed "+report.filter(x=>x.status==="passed").length+"/"+report.length);
  if(report.some(x=>x.status!=="passed")) process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
