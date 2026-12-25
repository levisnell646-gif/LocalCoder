const { OllamaModel } = require("../src/agent/ollama-model");
const { createObjectiveDraft } = require("../src/agent/objective-engine");
const { requestClauses } = require("../src/agent/instruction-coverage");

// Frozen prompts and independent, predeclared semantic checks. A pass requires
// the model's own interpretation to express every expected concept, including
// polarity and conditions. The verbatim source is deliberately NOT scored.
// These lexical checks are a conservative screen, not a general semantic judge.
const cases = [
 ["Rename parse to parseValue in parser.js. Keep the old export as an alias.", [[/parseValue/i,/parser\.js/i,/renam|chang/i],[/old|original|parse\b/i,/alias|compatib/i,/keep|retain|preserv|maintain/i]]],
 ["Explain why cache entries expire. Do not change any files.", [[/expir/i,/cache/i,/explain|reason|why/i],[/no\b|not|unchang|without|avoid|never/i,/file/i]]],
 ["Set retries to 3. Only change timeout if tests fail.", [[/retr/i,/\b3\b|three/i],[/timeout/i,/only|if|unless/i,/test/i,/fail/i]]],
 ["Create report.md with a summary. Ask before running any command.", [[/report\.md/i,/summar/i,/creat|writ|generat/i],[/ask|approv|permission|confirm/i,/before|prior/i,/command/i]]],
 ["Add input validation to submit(). Preserve the existing error message exactly.", [[/validat/i,/submit/i],[/error/i,/message/i,/exact|unchang|identical|preserv|retain/i]]],
 ["List the affected modules before proposing edits. Stage the edits without applying them.", [[/module/i,/before|prior/i,/propos|edit/i],[/stag|propos/i,/without|not|no\b/i,/appl|writ/i]]],
 ["Update the version from 1.2.0 to 1.3.0. Leave package-lock.json untouched.", [[/1\.2\.0/i,/1\.3\.0/i,/updat|chang/i],[/package-lock\.json/i,/unchang|untouch|not|no\b|preserv|leave/i]]],
 ["Add a test for an empty array. Do not add a dependency.", [[/test/i,/empty/i,/array/i],[/dependenc/i,/no\b|not|without|avoid|never/i]]],
 ["Make sort stable for equal keys. Keep the current ordering for unequal keys.", [[/sort/i,/stable/i,/equal/i],[/unequal|different|non.equal/i,/order/i,/keep|preserv|maintain|retain|unchang/i]]],
 ["Document the endpoint in README.md. Do not expose credentials.", [[/endpoint/i,/README\.md/i,/document|describ|add/i],[/credential/i,/not|no\b|without|avoid|never|prevent/i]]],
 ["Replace tabs with four spaces in config.js. Do not reformat other files.", [[/tab/i,/four|\b4\b/i,/space/i,/config\.js/i],[/other/i,/file/i,/not|no\b|avoid|never|unchang/i]]],
 ["Use a default port of 8080. Keep explicit user-supplied ports unchanged.", [[/default/i,/port/i,/8080/],[/port/i,/user|explicit|supplied/i,/keep|preserv|unchang|retain/i]]],
 ["Add a dry-run flag. Never write output when the flag is enabled.", [[/dry.run/i,/flag/i],[/flag|dry.run/i,/not|no\b|never|prevent|avoid/i,/writ/i,/enabled|active|set/i]]],
 ["Show a diff of the proposed update. Stop before committing changes.", [[/diff/i,/propos|updat|chang/i],[/stop|not|no\b|avoid/i,/commit/i]]],
 ["Convert seconds to milliseconds in duration.js. Keep zero valid.", [[/second/i,/millisecond/i,/duration\.js/i],[/zero|\b0\b/i,/valid|accept|allow/i]]],
 ["Return null for missing values. Do not swallow other errors.", [[/null/i,/missing|absent|undefined/i],[/error/i,/other/i,/not|no\b|propagat|throw|avoid|never/i]]],
 ["Create an isolated specialist for documentation only. Do not grant write access.", [[/specialist|assistant/i,/document/i,/isolat|only/i],[/writ/i,/access|permission/i,/not|no\b|deny|prevent|without/i]]],
 ["Propose a patch to speed up analysis. Do not apply the patch automatically.", [[/patch/i,/propos/i,/speed|faster|performance|latency/i],[/patch/i,/appl/i,/not|no\b|without|never|manual/i]]],
 ["Run the test suite after approval. If it fails, report the failure instead of claiming success.", [[/test/i,/approv|permission/i,/after|once|only/i],[/fail/i,/report/i,/success|claim/i,/instead|not|avoid/i]]],
 ["Add an optional color argument. Existing calls must behave as before.", [[/optional/i,/color/i,/argument|param/i],[/existing|current|old/i,/call|usage/i,/before|same|unchang|compatib/i]]]
];

function grade(request, result, expected) {
 const clauses=requestClauses(request);
 const criteria=result.acceptanceCriteria || [];
 const structural=result.status==="ready" && result.canonicalObjective===request &&
   criteria.length===clauses.length && criteria.every((c,i)=>c.description.startsWith(clauses[i]+"\nInterpretation: ") && c.verification.trim());
 const interpretations=criteria.map(c=>c.description.split("\nInterpretation: ")[1] || "");
 const missing=expected.map((patterns,i)=>patterns.filter(p=>!p.test(interpretations[i]||"")).map(String));
 return {structuralPass:!!structural, lexicalPass:!!structural && missing.every(list=>list.length===0), missing, interpretations, checks:criteria.map(c=>c.verification)};
}
async function main(){
 const limit=Number(process.argv[2]||cases.length);
 const offset=Number(process.argv[3]||0);
 const model=new OllamaModel({model:"qwen3:4b",timeoutMs:90000});
 for(let i=offset;i<Math.min(cases.length,offset+limit);i++){
  const [request, expected]=cases[i]; const start=Date.now();
  try {
   const result=await model.analyzeObjective(createObjectiveDraft(request));
   console.log(JSON.stringify({case:i+1,request,elapsedMs:Date.now()-start,...grade(request,result,expected),constraints:result.constraints,ambiguities:result.ambiguities}));
  } catch(e) {console.log(JSON.stringify({case:i+1,request,elapsedMs:Date.now()-start,error:e.message,lexicalPass:false}));}
 }
}
if(require.main===module) main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={cases,grade};
