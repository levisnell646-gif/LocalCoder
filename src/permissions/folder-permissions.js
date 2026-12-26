const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { validateRelativePath, assertParentInside } = require("../agent/agent-engine");
const MAX_AUTHORIZED_FOLDERS = 20;
const EXTERNAL_PREFIX = "@external";

function canonicalKey(value) {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}
function pathsOverlap(a,b) {
  const left=canonicalKey(a), right=canonicalKey(b);
  const lr=path.relative(left,right), rl=path.relative(right,left);
  const inside=value=>value===""||(!value.startsWith("..")&&!path.isAbsolute(value));
  return inside(lr)||inside(rl);
}
function assertWorkspaceDoesNotOverlapGrants(workspaceRoot, authorizedRoots=[]) {
  for(const grant of authorizedRoots) {
    if(grant&&typeof grant.path==="string"&&pathsOverlap(workspaceRoot,grant.path)) {
      throw new Error("The selected workspace overlaps an already authorized folder. Revoke that folder grant before opening this workspace.");
    }
  }
  return true;
}
async function resolveCanonicalPath(value) {
  if(typeof value!=="string"||!value.trim()) throw new Error("A valid folder path is required.");
  let cursor=path.resolve(value);
  const missing=[];
  while(true) {
    try {
      const real=await fs.realpath(cursor);
      return path.resolve(real,...missing.reverse());
    } catch(error) {
      if(!["ENOENT","ENOTDIR"].includes(error.code)) throw error;
      const parent=path.dirname(cursor);
      if(parent===cursor) throw error;
      missing.push(path.basename(cursor));
      cursor=parent;
    }
  }
}
async function resolveAtRoot(root,relativePath,allowMissing=false) {
  const realRoot=await fs.realpath(root);
  const safe=!relativePath||relativePath==="."?"":validateRelativePath(relativePath);
  const absolute=safe?path.resolve(realRoot,safe):realRoot;
  const relative=path.relative(realRoot,absolute);
  if(relative.startsWith("..")||path.isAbsolute(relative)) throw new Error("Path escapes its authorized folder.");
  if(allowMissing) {
    if(safe) await assertParentInside(realRoot,absolute);
    return {root:realRoot,absolute,relativePath:safe};
  }
  const realTarget=await fs.realpath(absolute);
  const realRelative=path.relative(realRoot,realTarget);
  if(realRelative.startsWith("..")||path.isAbsolute(realRelative)) throw new Error("Symlinks outside the authorized folder are not allowed.");
  return {root:realRoot,absolute:realTarget,relativePath:safe};
}
async function resolveAccessiblePath(workspaceRoot,requestedPath,authorizedRoots=[],allowMissing=false) {
  if(typeof requestedPath!=="string"||!requestedPath.trim()||requestedPath.includes("\0")) throw new Error("A relative workspace path is required.");
  const normalized=requestedPath.replace(/\\/g,"/");
  if(normalized===EXTERNAL_PREFIX||normalized.startsWith(EXTERNAL_PREFIX+"/")) {
    const parts=normalized.split("/");
    const id=parts[1];
    if(!id||id==="."||id==="..") throw new Error("An authorized folder ID is required.");
    const grant=authorizedRoots.find(item=>item&&item.id===id);
    if(!grant||typeof grant.path!=="string") throw new Error("That external folder is not currently authorized. Re-authorize it in Folder Access.");
    const target=await resolveAtRoot(grant.path,parts.slice(2).join("/")||".",allowMissing);
    if(allowMissing&&!target.relativePath) throw new Error("An authorized folder root is not a file. Specify a file path beneath it.");
    return {...target,grantId:id,displayPath:EXTERNAL_PREFIX+"/"+id+(target.relativePath?"/"+target.relativePath.split(path.sep).join("/"):"")};
  }
  const target=await resolveAtRoot(workspaceRoot,normalized||".",allowMissing);
  return {...target,grantId:null,displayPath:target.relativePath?target.relativePath.split(path.sep).join("/"):"."};
}
async function listAccessibleRoots(workspaceRoot,authorizedRoots=[]) {
  const roots=[{id:null,path:await fs.realpath(workspaceRoot),prefix:""}];
  for(const grant of authorizedRoots) {
    if(!grant||typeof grant.id!=="string"||typeof grant.path!=="string") continue;
    try {
      const real=await fs.realpath(grant.path), stat=await fs.stat(real);
      if(stat.isDirectory()) roots.push({id:grant.id,path:real,prefix:EXTERNAL_PREFIX+"/"+grant.id});
    } catch {}
  }
  return roots;
}
class FolderPermissionStore {
  constructor(filePath, { protectedRoots = [] } = {}) {
    if(typeof filePath!=="string"||!filePath) throw new Error("A folder-permission storage path is required.");
    this.filePath=path.resolve(filePath);
    this.protectedRoots=Array.isArray(protectedRoots)?protectedRoots.map(value=>path.resolve(value)):[];
    this.writeQueue=Promise.resolve();
  }
  async readState() {
    try {
      const state=JSON.parse(await fs.readFile(this.filePath,"utf8"));
      if(!state||state.version!==1||!Array.isArray(state.folders)) return {version:1,folders:[]};
      return {version:1,folders:state.folders.filter(item=>item&&typeof item.id==="string"&&typeof item.path==="string"&&typeof item.name==="string"&&typeof item.addedAt==="string").slice(0,MAX_AUTHORIZED_FOLDERS)};
    } catch(error) {
      if(error.code==="ENOENT") return {version:1,folders:[]};
      throw new Error("Could not read saved folder permissions: "+error.message);
    }
  }
  async writeState(state) {
    await fs.mkdir(path.dirname(this.filePath),{recursive:true});
    const temporary=this.filePath+"."+crypto.randomUUID()+".tmp";
    try {
      await fs.writeFile(temporary,JSON.stringify(state,null,2),{encoding:"utf8",flag:"wx",mode:0o600});
      await fs.rename(temporary,this.filePath);
    } finally { await fs.rm(temporary,{force:true}).catch(()=>{}); }
  }
  async list() {
    const state=await this.readState(), valid=[];
    const protectedRoots=[];
    for(const value of this.protectedRoots) protectedRoots.push(await resolveCanonicalPath(value));
    for(const folder of state.folders) {
      try {
        const real=await fs.realpath(folder.path), stat=await fs.stat(real);
        if(!stat.isDirectory()||protectedRoots.some(root=>pathsOverlap(real,root))) continue;
        valid.push({...folder,path:real,name:path.basename(real)||real});
      } catch {}
    }
    return valid;
  }
  async add(selectedPath,workspaceRoot=null) {
    return this.enqueueWrite(async () => {
      if(typeof selectedPath!=="string"||!selectedPath.trim()) throw new Error("Choose a folder to authorize.");
      const real=await fs.realpath(selectedPath), stat=await fs.stat(real);
      if(!stat.isDirectory()) throw new Error("Only directories can be authorized.");
      for(const protectedRoot of this.protectedRoots) {
        const protectedReal=await resolveCanonicalPath(protectedRoot);
        if(pathsOverlap(real,protectedReal)) throw new Error("This folder overlaps LocalCoder private application data and cannot be authorized.");
      }
      if(workspaceRoot) {
        const workspace=await fs.realpath(workspaceRoot);
        if(pathsOverlap(real,workspace)) throw new Error("This folder overlaps the selected workspace. The workspace already has access, so choose a separate folder.");
      }
      const current=await this.list();
      if(current.some(item=>pathsOverlap(item.path,real))) throw new Error("This folder overlaps an already authorized folder. Revoke the existing grant first to avoid ambiguous access.");
      if(current.length>=MAX_AUTHORIZED_FOLDERS) throw new Error("You can authorize up to "+MAX_AUTHORIZED_FOLDERS+" additional folders.");
      const next={version:1,folders:[...current.map(({id,path:folderPath,name,addedAt})=>({id,path:folderPath,name,addedAt})),{id:crypto.randomUUID(),path:real,name:path.basename(real)||real,addedAt:new Date().toISOString()}]};
      await this.writeState(next);
      return this.list();
    });
  }
  async revoke(id) {
    return this.enqueueWrite(async () => {
      if(typeof id!=="string"||!id) throw new Error("A folder permission ID is required.");
      const state=await this.readState(), folders=state.folders.filter(item=>item.id!==id);
      if(folders.length!==state.folders.length) await this.writeState({version:1,folders});
      return this.list();
    });
  }
  enqueueWrite(operation) {
    const next=this.writeQueue.then(operation); this.writeQueue=next.catch(()=>{}); return next;
  }
}
module.exports={FolderPermissionStore,resolveAccessiblePath,listAccessibleRoots,MAX_AUTHORIZED_FOLDERS,pathsOverlap,resolveCanonicalPath,assertWorkspaceDoesNotOverlapGrants,EXTERNAL_PREFIX};