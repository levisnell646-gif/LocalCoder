const browse=require('./project-browser.cjs')

// Select bounded excerpts through the same read-only policy used for /read.
module.exports=async function lookup(question){
 const q=question.slice(0,1800)
 const explicit=/^\/inspect\b/i.test(q)
 const paths=q.match(/[\w./-]+\.(?:[cm]?js|tsx?|py|md|json|html|css)\b/gi)||[]
 const symbols=q.match(/\b[a-zA-Z]\w*[a-z][A-Z]\w+\b/g)||[]
 if(!paths.length && /\b(architecture|request|workflow|pipeline|execution flow|agent flow)\b/i.test(q)
   && /\b(trace|explain|investigate|how|describe|inspect|follow|map)\b/i.test(q)
   && !/\b(only|do not read|do not inspect|don't read|don't inspect|without reading|ignore|exclude|except|avoid|skip)\b/i.test(q)
   && (/\b(LocalCoder|agent|workspace|codebase|project|coding|repository|source files)\b/i.test(q)||explicit))return traceSources()
 if(!explicit&&!paths.length&&!symbols.length)return null
 if(!explicit&&/\b(?:only|do not read|don't read|do not inspect|don't inspect|without reading)\b/i.test(q))return null
 if(!explicit&&!/\b(explain|where|what|which|why|how|find|describe|does|check|inspect|trace|review|analyze)\b/i.test(q))return null
 const {names}=await browse('files')
 const files=paths.map(p=>names.find(n=>n===p)||names.find(n=>n.endsWith('/'+p)))
 if(files.some(f=>!f))return {missing:true}
 const keys=symbols.length?symbols:explicit&&!paths.length?(q.slice(8).match(/[a-zA-Z0-9_-]{4,}/g)||[]).filter(w=>!/^(what|where|does|project|this|that|which|explain|find|code|files|about|from|used|with|function)$/i.test(w)).sort((a,b)=>b.length-a.length):[]
 const hits=[]
 for(const key of [...new Set(keys)].slice(0,3)){
   const results=await browse('search',key)
   for(const {ref,snippet} of results.hits){
     const [file,line]=ref.split(':')
     if(files.length&&!files.includes(file))continue
     const score=(['function ','class ','const '].some(prefix=>snippet.includes(prefix+key))?12:0)+(file.startsWith('src/')?5:0)+(/\b(function|class|const|async)\s/.test(snippet)?3:0)+(/\b(await|return)\s/.test(snippet)?2:0)-(/exports/.test(snippet)?3:0)
     hits.push({file,line:Number(line),score})
   }
 }
 hits.sort((a,b)=>b.score-a.score)
 const pages=[]
 for(const {file,line} of [...hits,...files.map(file=>({file,line:1}))]){
   if(pages.length>=3)break
   if(pages.some(p=>p.file===file&&line>=p.start&&line<=p.end))continue
   const start=Math.max(1,line-4)
   const result=await browse('read',file+':'+start)
   const lines=result.text.split('\n').slice(1,pages.length?18:51)
   const end=start+lines.length-1
   pages.push({file,start,end,ref:file+':'+start+'-'+end,text:lines.join('\n')})
 }
 return pages.length?{pages}:{missing:true}
}

// Collect implementation lines by responsibility, independent of directory order.
async function traceSources(){
 const routes={
  'scripts/local-chat.cjs':/form\.onsubmit|fetch\('\/chat'|await runFixedCommand|require\('\.\/project-lookup|await fetch\('http:|await post\('\/run'/,
  'src/renderer.js':/chat-form.*submit|await runAgent\(|await window.localcoder.runAgent|async function runAgent/,
  'src/preload.js':/invoke\("agent:run"/,
  'src/main.js':/handle\("agent:run"|new AgentRuntime|runtime.run\(payload/,
  'src/agent/agent-runtime.js':/async run\(request|model\.analyzeObjective|new AgentOrchestrator|await orchestrator.run|options.autonomous|await this.finishAutonomous|proposalEngine.apply\(|execute\("run_tests"|repairAttempts >=|repairOrchestrator.run|const verification = verifyAcceptanceEvidence/,
  'src/agent/orchestrator.js':/task.plan = .*createInitialPlan|tools: availableTools|executor.execute\(decision|function verifyAcceptanceEvidence|verifyAcceptanceEvidence\(objective, evidence, task/,
  'src/agent/planner.js':/function createInitialPlan/,
  'src/agent/tool-executor.js':/async execute\(|function runFixedCommand/
 }
 const pages=[]
 for(const [file,pattern] of Object.entries(routes)){
   let ref=file
   const lines=[]
   for(let i=0;i<30&&ref&&lines.length<16;i++){
     const page=await browse('read',ref)
     for(const line of page.text.split('\n').slice(1)){
       if(pattern.test(line))lines.push(line.slice(0,190))
     }
     ref=page.next
   }
   if(lines.length)pages.push({ref:file+':'+lines.map(l=>l.split(' ')[0]).join(','),text:lines.join('\n')})
 }
 return pages.length?{trace:true,pages}:{missing:true}
}
