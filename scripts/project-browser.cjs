const fs=require('node:fs/promises')
const path=require('node:path')
const root=path.resolve(__dirname,'..')
const allowed=name=>/^[a-z0-9_][a-z0-9_. -]*$/i.test(name)&&!/(secret|credential|password|token|private.key|backup|\.bak|node_modules|\.env|^_)/i.test(name)
async function inspect(rel){
 const base=await fs.realpath(root)
 let cursor=base
 for(const part of rel.split('/')){
   if(!allowed(part)||/[. ]$/.test(part))throw Error('Unavailable path')
   cursor=path.join(cursor,part)
   const stat=await fs.lstat(cursor)
   if(stat.isSymbolicLink()||await fs.realpath(cursor)!==cursor)throw Error('Unavailable link')
 }
 return cursor
}
async function browse(action,arg=''){
 const items=[]
 async function walk(dir='',depth=0){
   const list=await fs.readdir(dir?await inspect(dir):root,{withFileTypes:true})
   for(const entry of list){
     const name=entry.name,rel=dir?dir+'/'+name:name
     if(!allowed(name)||entry.isSymbolicLink()||items.length>=500)continue
     if(entry.isDirectory()&&depth<6&&(dir||['src','scripts','tests','docs','projects'].includes(name)))await walk(rel,depth+1)
     if(entry.isFile()&&(dir?/\.(?:[cm]?js|ts|jsx|tsx|css|html|md|json|txt|py)$/i.test(name):/^(?:package\.json|[\w.-]+\.(?:md|txt|[cm]?js|jsx|tsx?|css|html|py|json))$/i.test(name)))items.push(rel)
   }
 }
 await walk()
 async function read(rel){
   if(!items.includes(rel))throw Error('File unavailable. Choose a path from /files.')
   const file=await fs.open(await inspect(rel),'r')
   try{
     const st=await file.stat()
     if(!st.isFile()||st.nlink!==1||st.size>512000)throw Error('Unsupported file')
     const data=await file.readFile('utf8')
     if(data.includes('\0'))throw Error('Binary file')
     return data.split(/\r?\n/)
   }finally{await file.close()}
 }
 arg=arg.trim().replaceAll('\\','/')
 if(action==='files'){
   const names=items.filter(x=>x.toLowerCase().startsWith(arg.toLowerCase()))
   return {text:names.length+' files · LocalCoder-main',names}
 }
 if(action==='read'){
   const [,name,start]=arg.match(/^(.*?)(?::(\d+))?$/)||[]
   const lines=await read(name),offset=Number(start||1)-1
   if(offset<0||offset>=lines.length)throw Error('Line outside file')
   const page=lines.slice(offset,offset+80).map((l,i)=>(offset+i+1)+'  '+(l.length>500?l.slice(0,500)+'…':l))
   while(page.length>1&&page.join('\n').length>7000)page.pop()
   return {text:name+' · '+lines.length+' lines\n'+page.join('\n'),next:offset+page.length<lines.length?name+':'+(offset+page.length+1):null}
 }
 if(action==='search'&&arg&&arg.length<=100){
   const hits=[]
   for(const name of items){
     let lines
     try{lines=await read(name)}catch{continue}
     for(let i=0;i<lines.length;i++){
       const pos=lines[i].toLowerCase().indexOf(arg.toLowerCase())
       if(pos>=0)hits.push({ref:name+':'+(i+1),snippet:lines[i].slice(Math.max(0,pos-40),pos+100)})
       if(hits.length===25)return {text:'First 25 matches',hits}
     }
   }
   return {text:hits.length+' matches',hits}
 }
 throw Error('Use /files, /read src/main.js:1 or /search renderTree')
}
module.exports=browse
