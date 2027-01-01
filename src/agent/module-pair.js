'use strict';
const {classifyRequestIntent}=require('./objective-engine');
async function draftPair(request,executor,model,signal){
 if(!executor.autonomous || typeof model.generateModulePair!=='function' || !classifyRequestIntent(request).requiresCodeProposal) return;
 if(!/^\s*(?:please\s+)?implement\b/i.test(request) || /\b(?:only|except|without|never|protected|existing tests|before|esm|do not (?:read|inspect|edit|change|write|run)|do not modify (?!the input\b))\b/i.test(request))return;
 const paths=[...new Set(request.match(/\b[\w./-]+\.js\b/g)||[])];
 if(paths.length!==2)return;
 const [source,test]=paths;
 if(!/^[a-zA-Z][\w-]*\.js$/.test(source)||test!==source.slice(0,-3)+'.test.js'||!/\b(?:add|create|write)\s+(?:tests?\s+in\s+)?[\w-]+\.test\.js\b/i.test(request))return;
 if(!['read_file','read_project_config','propose_changes'].every(n=>executor.isToolAvailable?.(n)))return;
 try{await executor.resolvePath(test);return}catch(e){if(e.code!=='ENOENT')return}
 const config=(await executor.execute('read_project_config',{})).find(f=>f.path==='package.json');
 if(!config)return;
 const pkg=JSON.parse(config.content);
 if(pkg.type==='module'||pkg.scripts?.test!=='node --test')return;
 const file=await executor.execute('read_file',{path:source});
 if(typeof file.content!=='string'||file.truncated||!/^\s*(?:module\.exports\s*=\s*\{\s*\}\s*;?)?\s*$/.test(file.content))return;
 const result=await model.generateModulePair(request,source,test,signal);
 if(![result?.implementation,result?.tests].every(s=>typeof s==='string'&&s.trim()&&s.length<50000))return;
 if(!/\b(?:module\.exports|exports\.)/.test(result.implementation)||!result.tests.includes('node:test'))return;
 try{await executor.resolvePath(test);return}catch(e){if(e.code!=='ENOENT')return}
 return {type:'tool_call',tool:'propose_changes',arguments:{summary:'Implement requested module and matching tests',changes:[{path:source,content:result.implementation},{path:test,content:result.tests}]}};
}
module.exports={draftPair};
