// Targeted regression retests plus an unseen six-clause stress request.
const { OllamaModel } = require("../src/agent/ollama-model");
const { createObjectiveDraft } = require("../src/agent/objective-engine");
const { cases,grade } = require("./instruction-heldout");
const targets = [
 ["verification-regression", ...cases[1]],
 ["approval-regression", ...cases[3]],
 ["ordering-regression", ...cases[5]],
 ["stop-before-commit-regression", ...cases[13]],
 ["specialist-scope-regression", ...cases[16]],
 ["six-clause-stress", "Inspect parser.js first. Explain the bug before proposing a fix. Keep the return type unchanged. Add a regression test only if approved. Stage all edits for review. Do not run commands.",
 [[/inspect|read|review/i,/parser\.js/i,/first|before/i],[/bug/i,/explain/i,/before|prior/i,/fix|propos/i],[/return/i,/type/i,/unchang|keep|preserv|maintain/i],[/regression/i,/test/i,/approv/i,/only|if|after/i],[/stag|propos/i,/edit/i,/review/i],[/command/i,/not|no\b|never|without|avoid/i]]]
];
async function main(){
 const model=new OllamaModel({model:"qwen3:4b",timeoutMs:90000});
 const requested = process.argv.slice(2);
 for (const [name,request,expected] of targets) {
  if (requested.length && !requested.includes(name)) continue;
  const start=Date.now();
  try {
   const objective=await model.analyzeObjective(createObjectiveDraft(request));
   console.log(JSON.stringify({name,request,elapsedMs:Date.now()-start,...grade(request,objective,expected),constraints:objective.constraints,ambiguities:objective.ambiguities}));
  } catch(e) {console.log(JSON.stringify({name,request,elapsedMs:Date.now()-start,error:e.message,lexicalPass:false}));}
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
