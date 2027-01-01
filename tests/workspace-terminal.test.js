const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const terminal=require('../scripts/workspace-terminal.cjs')
const signal=new AbortController().signal
async function setup(t){
 const root=await fs.mkdtemp(path.join(__dirname,'..','.terminal-check-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 await fs.mkdir(path.join(root,'projects'))
 return root
}
test('Level 2 blocks unsafe automatic destinations and arbitrary commands',async t=>{
 const root=await setup(t)
 for(const f of ['../escape.js','projects/../src/main.js','projects/.env','projects/password.txt','projects/package.json','projects/node_modules/a.js','projects/test.js','src/main.js','projects/foo.js:alt','projects/CON.txt','projects/abc.cmd','projects/test-foo.js']){
   assert.equal(terminal.automatic(f),false,f)
 }
 for(const command of ['check ../file.js','check projects/demo.js & whoami','powershell','node -e test','npm install','check projects/.env'])
   await assert.rejects(terminal.run(root,command,signal))
})
test('Level 2 creates, appends and edits with recovery and preserves review outside projects',async t=>{
 const root=await setup(t),file='projects/notes.txt'
 const editor=require('../scripts/web-edits.cjs')(root,async(f,b,i)=>i.replace(/^write /,""))
 const send=(action,instruction,other={})=>terminal.draft(editor,{file,action,instruction:action==="append"?instruction:"write "+instruction,autoSave:true,...other},signal)
 assert.ok((await send('create','one')).snapshot)
 assert.ok((await send('append','two')).snapshot)
 assert.equal(await fs.readFile(path.join(root,file),'utf8'),'one\ntwo')
 assert.ok((await send('edit','three')).snapshot)
 assert.ok((await send('edit','four',{autoSave:false})).ticket)
 assert.equal(await fs.readFile(path.join(root,file),'utf8'),'three')
 assert.ok((await send('create','manual',{file:'note.txt'})).ticket)
 await assert.rejects(fs.stat(path.join(root,'note.txt')))
 await assert.rejects(send('append','bad',{file:'src/main.js'}))
})
test('Level 2 checks syntax without execution and refuses linked files',async t=>{
 const root=await setup(t),p=path.join(root,'projects/demo.js')
 await fs.writeFile(p,'throw Error("never execute")')
 assert.match(await terminal.run(root,'check projects/demo.js',signal),/passed/)
 await fs.writeFile(p,'const =')
 assert.match(await terminal.run(root,'check projects/demo.js',signal),/error/)
 await fs.link(p,path.join(root,'link.js'))
 await assert.rejects(terminal.run(root,'check projects/demo.js',signal))
 await assert.rejects(terminal.run(root,'status',AbortSignal.abort()))
})
