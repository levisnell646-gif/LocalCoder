const { OllamaModel } = require("../src/agent/ollama-model");
const { createObjectiveDraft } = require("../src/agent/objective-engine");
const { requestClauses } = require("../src/agent/instruction-coverage");
const cases = [
  {request:"Fix multiplication in src/math.js. Keep the named export unchanged. Do not edit tests.", expected:[/multipli|product/i,/export/i,/test/i]},
  {request:"Add a read-only review report. Include the exact source line. Do not write project files.",expected:[/report|review/i,/line|source/i,/writ|file/i]},
  {request:"Explain the failing test before proposing a fix. Only stage the fix for review. Do not run commands without approval.",expected:[/test|explain/i,/stage|review|proposal/i,/command|approval/i]}
];
(async()=> {
 const index=Number(process.argv[2]||0), c=cases[index];
 if(!c) throw new Error("Unknown case");
 const start=Date.now();
 try{
  const model=new OllamaModel({model:"qwen3:4b",timeoutMs:90000});
  const result=await model.analyzeObjective(createObjectiveDraft(c.request));
  const clauses=requestClauses(c.request);
  const coverage=result.acceptanceCriteria.every((v,i)=>v.description.startsWith(clauses[i]+"\n"));
  const checks=result.acceptanceCriteria.map((v,i)=>c.expected[i].test(v.description.split("\nInterpretation: ")[1]||"") && c.expected[i].test(v.verification));
  console.log(JSON.stringify({index,elapsedMs:Date.now()-start,structuralPass:coverage&&result.status==="ready"&&result.acceptanceCriteria.length===clauses.length,keywordChecks:checks,objective:result}));
 }catch(e){console.log(JSON.stringify({index,elapsedMs:Date.now()-start,error:e.message}));process.exitCode=1;}
})();
