const {app,BrowserWindow}=require('electron')
const assert=require('node:assert/strict')
app.disableHardwareAcceleration()
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,partition:'calc-test'}})
 win.webContents.session.webRequest.onBeforeRequest((req,done)=>done({cancel:!req.url.startsWith('file:')}))
 await win.loadFile(require('node:path').resolve(__dirname,'../projects/calculator.html'))
 const run=script=>win.webContents.executeJavaScript(script)
 for(const [keys,want] of [['12+3=','15'],['2*8=','16'],['4-9=','-5'],['1/0=','Error'],['0.1+0.2=','0.3'],['9/3=','3']]){
  const got=await run('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));for(const key of '+JSON.stringify(keys)+')document.dispatchEvent(new KeyboardEvent("keydown",{key:key==="="?"Enter":key}));document.querySelector("output").textContent')
  assert.equal(got,want)
 }
 assert.equal(await run('document.querySelectorAll("#log button").length'),5)
 assert.equal(await run('document.querySelector("#log button:last-child").click();document.querySelector("output").textContent'),'15')
 assert.equal(await run('document.querySelector("#clear").click();document.querySelector("#log").children.length'),0)
 assert.equal(await run('for(const key of ["AC","8","×","7","="])Array.from(document.querySelectorAll("#pad button")).find(b=>b.textContent===key).click();document.querySelector("output").textContent'),'56')
 console.log('PASS keyboard, arithmetic, error, decimals, history, clicks')
 app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})