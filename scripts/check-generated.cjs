const {app,BrowserWindow}=require('electron')
const fs=require('node:fs'),path=require('node:path')
app.disableHardwareAcceleration()
app.whenReady().then(async()=>{
 for(const name of process.argv.slice(2)){
 if(!/^[a-z0-9]+$/.test(name))continue
 const win=new BrowserWindow({show:false,webPreferences:{partition:'isolated-'+name,sandbox:true,nodeIntegration:false,contextIsolation:true,disableDialogs:true}})
 const wc=win.webContents
 wc.session.setPermissionRequestHandler((a,b,done)=>done(false))
 wc.setWindowOpenHandler(()=>({action:'deny'}))
 wc.on('will-navigate',e=>e.preventDefault())
 wc.session.webRequest.onBeforeRequest((r,done)=>done({cancel:!r.url.startsWith('data:')}))
 try{
 const html=fs.readFileSync(path.join(__dirname,'..','.trial-'+name+'.txt'),'utf8')
 await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html))
 const data=await wc.executeJavaScript(`(()=>{
 const click=t=>{const el=[...document.querySelectorAll('button,[role=button]')].find(b=>b.textContent.trim()===t);if(!el)throw Error('Missing '+t);el.click()}
 const out=()=>document.querySelector('output,#count-display,#fahrenheit')?.textContent
 const n='${name}'.replace(/[0-9]+$/,'')
 if(n==='counter')return [out(),...['+','+','-','Reset','-'].map(t=>{click(t);return out()})]
 if(n==='convert')return [0,100,-40].map(x=>{document.querySelector('input').value=x;click('Convert');return out()})
 if(n==='toggle'){const shown=()=>document.body.innerText.includes('Hello');return [shown(),...['Toggle','Toggle'].map(t=>{click(t);return shown()})]}
 const display=()=>document.querySelector('input,output,#display,.display')?.value||document.querySelector('#display,.display')?.innerText||document.body.innerText.slice(0,50)
 const results=[]
 for(const k of ['2','+','3','='])click(k)
 results.push(display())
 for(const k of ['Escape','7','-','2','Enter','Escape','1','/','0','Enter']){
 document.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true}))
 if(k==='Enter')results.push(display())
 }
 return {results,history:document.querySelector('#history,.history')?.innerText?.slice(-180),text:document.body.innerText.slice(-120)}
 })()`)
 console.log(name,JSON.stringify(data))
 }catch(e){console.error(name,e.message);process.exitCode=1}
 win.destroy()
 }
 app.exit(process.exitCode||0)
})
app.on('window-all-closed',()=>{})
