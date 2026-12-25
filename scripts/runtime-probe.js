"use strict";
const fs=require("node:fs/promises");
const path=require("node:path");
const os=require("node:os");
const {AgentRuntime}=require("../src/agent/agent-runtime");
const {OllamaModel}=require("../src/agent/ollama-model");
const {AgentEngine}=require("../src/agent/agent-engine");
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"lc-runtime-probe-"));
 const work=path.join(root,"workspace");await fs.mkdir(work);
 const model=process.env.LOCALCODER_MODEL||"qwen3:4b";
 const adapter=new OllamaModel({model,timeoutMs:45000});
 const runtime=new AgentRuntime({root:work,model,modelAdapter:adapter,taskDirectory:path.join(root,"tasks"),proposalEngine:new AgentEngine({recoveryDirectory:path.join(root,"recovery")}),allowTests:false,allowNetwork:false});
 const start=Date.now(),events=[];let report;
 const timer=setTimeout(()=>runtime.cancel(runtime.activeTaskId),85000);
 try{
  const result=await runtime.run("Create a new file hello.txt containing exactly hello. Stage for review only; do not run commands or edit existing files.",{onEvent:event=>{
   if(["objective_analysis","task_started","iteration","tool_start","tool_complete","tool_error","task_cancelled"].includes(event.type)){const entry={type:event.type,tool:event.tool,iteration:event.iteration,error:event.error};events.push(entry);console.log(JSON.stringify(entry));}
  }});
  const changes=result.proposal?.changes||[];
  const exists=await fs.access(path.join(work,"hello.txt")).then(()=>true,()=>false);
  const passed=result.status==="awaiting_approval"&&changes.length===1&&changes[0].path==="hello.txt"&&changes[0].content==="hello"&&!!result.reviewProposal?.token&&!exists;
  report={model,status:passed?"passed":"not passed",runtimeStatus:result.status,changes,originalWorkspaceUnchanged:!exists,reviewProposal:!!result.reviewProposal?.token,errors:result.task?.errors,events};
 }catch(error){report={model,status:"failed",error:error.message,events};}
 finally{clearTimeout(timer);await fs.rm(root,{recursive:true,force:true});}
 report.elapsedMs=Date.now()-start;await fs.writeFile("runtime-probe-results.json",JSON.stringify(report,null,2)+"\n");console.log(JSON.stringify(report));
})().catch(e=>{console.error(e);process.exitCode=1;});
