const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {spawn}=require('node:child_process')
const {performance}=require('node:perf_hooks')
const editor=require('./web-edits.cjs')
const root=path.resolve(__dirname,'..')
const request='Build a fully functional calculator with a professional dark theme, rounded buttons, keyboard support, calculation history, decimal support, and error handling. Include all HTML, CSS and JavaScript in this single file. Do not use eval().'

function runElectron(appPath,timeoutMs=120000){
 return new Promise((resolve,reject)=>{
  const child=spawn(path.join(root,'node_modules','electron','dist','electron.exe'),[appPath,'--disable-gpu','--user-data-dir='+path.join(appPath,'.profile')],{cwd:appPath,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,ELECTRON_ENABLE_LOGGING:'1'}})
  let output='',settled=false
  const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else resolve(result)}
  const collect=part=>{output=(output+part.toString()).slice(-12000)}
  child.stdout.on('data',collect);child.stderr.on('data',collect)
  const timer=setTimeout(()=>{child.kill();finish(new Error('Isolated Electron interaction checks timed out.\n'+output))},timeoutMs)
  child.on('error',error=>finish(error))
  child.on('exit',code=>code===0?finish(null,output):finish(new Error('Isolated Electron checks failed with exit '+code+'.\n'+output)))
 })
}

async function main(){
 const fixture=await fs.mkdtemp(path.join(root,'projects','.practice-web-calculator-'))
 const started=performance.now(),progress=[]
 try{
  const edit=editor(fixture)
  const draft=await edit({action:'create',file:'calculator.html',instruction:request,verifyPage:true},new AbortController().signal,entry=>{progress.push({...entry,atMs:Math.round(performance.now()-started)});console.log(entry.stage,entry.tokens,entry.error||"")})
  const saved=await edit({action:'save',ticket:draft.ticket,content:draft.content})
  assert.ok(saved.snapshot,'workspace write must use the existing recovery snapshot path')
  assert.equal(await fs.readFile(path.join(fixture,'calculator.html'),'utf8'),draft.content,'saved output must read back exactly')
  console.log(JSON.stringify({event:'draft-created-and-read-back',model:'qwen3:4b',bytes:Buffer.byteLength(draft.content),generation:progress.at(-1)||null,recoverySnapshot:saved.snapshot}))
  await fs.mkdir(path.join(fixture,'app'))
  await fs.writeFile(path.join(fixture,'app','package.json'),JSON.stringify({name:'localcoder-calculator-check',version:'1.0.0',main:'main.cjs'}))
  await fs.writeFile(path.join(fixture,'app','main.cjs'),String.raw`const {app,BrowserWindow}=require('electron');const path=require('node:path');app.disableHardwareAcceleration();app.whenReady().then(async()=>{
const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,partition:'localcoder-calc-'+process.pid}}),errors=[];win.webContents.on('console-message',(_e,level,message)=>{if(level>=2)errors.push(message)});win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());win.webContents.session.webRequest.onBeforeRequest((r,done)=>done({cancel:!r.url.startsWith('file:')}));await win.loadFile(path.join(__dirname,'..','calculator.html'));const run=source=>win.webContents.executeJavaScript(source);const display=()=>run('(()=>{const e=document.querySelector("output,[role=output],#display,.display,input[readonly]");return e?("value" in e?e.value:e.textContent).trim():""})()');const keys=async sequence=>run('for(const key of '+JSON.stringify(sequence)+')document.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true}))');const calc=async(sequence,want)=>{await keys(['Escape',...sequence,'Enter']);const got=await display();if(got!==want)throw Error('keyboard '+sequence.join('')+' expected '+want+' got '+got)};
const clickResult=await run('(()=>{try{for(const key of ["7","+","6","="]){const button=[...document.querySelectorAll("button,[role=button],input[type=button]")].find(b=>(b.innerText||b.value||"").trim()===key);if(!button)throw Error("Missing button "+key);button.click()}return null}catch(e){return e.message}})()');
if(clickResult)throw Error(clickResult);
if(await display()!=='13')throw Error('Clicking 7+6= expected 13 got '+await display());
await calc(['1','2','+','3'],'15');await calc(['0','.','1','+','0','.','2'],'0.3');const history=await run('(()=>{const h=document.querySelector("[id*=history i],[class*=history i],#log,aside");return h?.innerText||document.body.innerText})()');if(!history.includes('15'))throw Error('calculation history did not retain the result 15. Selected: '+history.slice(0,200)+' Page: '+await run('document.body.innerText.slice(0,400)'));await calc(['1','/','0'],'Error');const errorText=await run('document.body.innerText.toLowerCase()');if(!/error|divide|zero|invalid/.test(errorText))throw Error('division by zero did not expose a visible error');await calc(['2','+','2'],'4');const style=await run('(()=>{const bg=e=>{const c=getComputedStyle(e).backgroundColor,m=c.match(/\d+/g);return m&&m.length>=3?m.slice(0,3).reduce((a,n)=>a+Number(n),0):765};const els=[document.body,...document.querySelectorAll("main,section,article,button")];return {dark:Math.min(...els.map(bg))<360,rounded:els.some(e=>parseFloat(getComputedStyle(e).borderRadius)>=8),buttons:document.querySelectorAll("button,[role=button]").length}})()');if(!style.dark||!style.rounded||style.buttons<10)throw Error('dark rounded calculator keypad incomplete: '+JSON.stringify(style));if(errors.length)throw Error('browser JavaScript errors: '+errors.join('; '));console.log('BROWSER_CHECK_PASS '+JSON.stringify({arithmetic:'12+3=15',decimals:'0.1+0.2=0.3',history:true,divisionByZero:'visible error',errorRecovery:'2+2=4',clicks:true,keyboard:true,theme:style}));app.exit(0)
}).catch(e=>{console.error('BROWSER_CHECK_FAIL '+e.stack);app.exit(1)})`)
  const browserOutput=await runElectron(path.join(fixture,'app'))
  assert.match(browserOutput,/BROWSER_CHECK_PASS/)
  let gpu='unavailable'
  try{gpu=require('node:child_process').execFileSync('nvidia-smi',['--query-gpu=memory.used,memory.total,utilization.gpu','--format=csv,noheader'],{encoding:'utf8',timeout:5000}).trim()}catch{}
  let ollama=[]
  try{ollama=(await fetch('http://127.0.0.1:11434/api/ps',{signal:AbortSignal.timeout(3000)}).then(r=>r.json())).models||[]}catch{}
  console.log(JSON.stringify({benchmark:'single-file calculator',model:'qwen3:4b',result:'PASS',durationMs:Math.round(performance.now()-started),generation:progress.at(-1)||null,progress,gpu,ollama:ollama.map(({name,size_vram,context_length})=>({name,size_vram,context_length})),browserOutput:browserOutput.trim().split(/\r?\n/).at(-1)}))
 }catch(error){error.progress=progress.at(-1)||null;throw error}
 finally{await fs.rm(fixture,{recursive:true,force:true})}
}
main().catch(error=>{console.error(JSON.stringify({benchmark:'single-file calculator',result:'FAIL',error:error.message,progress:error.progress}));process.exitCode=1})
