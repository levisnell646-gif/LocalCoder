const fs=require("node:fs"),path=require("node:path"),root=process.cwd();
function one(file,before,after){const p=path.join(root,file),s=fs.readFileSync(p,"utf8"),n=s.split(before).length-1;if(n!==1)throw new Error(file+": expected one anchor, found "+n);fs.writeFileSync(p,s.replace(before,after),"utf8");}
one("src/agent/tool-executor.js",
'function runSpawnedCommand(root, command, program, args, windowsShell = false, timeoutMs = 120000, signal) {',
'function normalizeSpawnCwd(root, platform = process.platform) {\n  const value = String(root);\n  return platform === "win32" && value.startsWith("\\\\\\\\?\\\\") ? value.slice(4) : value;\n}\n\nfunction runSpawnedCommand(root, command, program, args, windowsShell = false, timeoutMs = 120000, signal) {');
one("src/agent/tool-executor.js",
'      cwd: root, windowsHide: true, shell: process.platform === "win32" && windowsShell,',
'      cwd: normalizeSpawnCwd(root), windowsHide: true, shell: process.platform === "win32" && windowsShell,');
one("src/agent/tool-executor.js",
'module.exports = { ToolExecutor, resolveInside, walkFiles, runFixedCommand, runNpmScript, getNpmScriptInfo, NPM_SCRIPT_NAME, terminateProcessTree, validateJavaScriptProposal };',
'module.exports = { ToolExecutor, resolveInside, walkFiles, runFixedCommand, runNpmScript, getNpmScriptInfo, NPM_SCRIPT_NAME, terminateProcessTree, validateJavaScriptProposal, normalizeSpawnCwd };');
console.log("Added Windows CMD-compatible working-directory normalization.");
