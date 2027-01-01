// Only run when the user requests an isolated check. No project path is sent.
function checks(instruction){
 const has=re=>re.test(instruction)
 if(has(/\bcalculator\b/i)&&!has(/\b(?:tip|mortgage|BMI|loan|tax|age|grade|interest|custom)\b/i))
  return {kind:'arithmetic',keyboard:has(/keyboard/i),history:has(/history/i),decimal:has(/decimal/i),errors:has(/error|division by zero/i)}
 if(has(/increment/i)&&has(/decrement/i))return {kind:'counter',zero:has(/start(?:s|ing)? (?:at |from )?(?:0|zero)\b/i),output:has(/output element|<output>/i)}
 if(has(/toggle/i)&&has(/paragraph/i))return {kind:'toggle',visible:has(/visible paragraph|initially visible/i)}
 return {kind:'startup'}
}
function guidance(plan){
 if(plan.kind==='toggle')return 'Use a real paragraph and one button with a click listener that inverts paragraph.hidden. '+(plan.visible?'Start with the paragraph visible.':'')
 if(plan.kind==='counter')return 'Use one numeric state and increment and decrement buttons. '+(plan.output?'Render the number in a literal <output> element. ':'')+(plan.zero?'Start at zero.':'')
 if(plan.kind==='arithmetic')return 'Use a single output with id display. Each digit appends to the current operand. Each operator stores the first operand and starts a new one. Equals computes using the stored operator and the second operand. Preserve previous results when clearing inputs. Use explicit button types and attach handlers after markup is ready.'
 return ''
}
function exercise(plan){
 const buttons=[...document.querySelectorAll('button,[role=button],input[type=button]')]
 const label=b=>(b.innerText||b.value||b.getAttribute('aria-label')||'').trim()
 const value=e=>String(e?.value??e?.innerText??'').trim()
 const click=re=>{
  const b=buttons.find(b=>re.test(label(b)))
  if(!b)throw Error('Missing clickable control '+re.source)
  b.click()
 }
 if(plan.kind==='toggle'){
  const p=document.querySelector('p')
  if(!p)throw Error('Missing paragraph')
  const visible=()=>p.getClientRects().length>0&&getComputedStyle(p).visibility!=='hidden'
  const initial=visible()
  if(plan.visible&&!initial)throw Error('Paragraph must initially be visible')
  for(const expected of [!initial,initial]){
   click(/toggle|show|hide/i)
   if(visible()!==expected)throw Error('Toggle must change paragraph visibility on each click')
  }
 }
 if(plan.kind==='counter'){
  const read=()=>Number(value(document.querySelector('output,#count,#counter,.count,[aria-live]')))
  const start=read()
  if(plan.output&&!document.querySelector('output'))throw Error('Use the requested output element')
  if(plan.zero&&start!==0)throw Error('Counter must start at zero')
  click(/increment|increase|^\+$/i)
  if(read()!==start+1)throw Error('Increment should raise displayed count by one. Use an output element.')
  click(/decrement|decrease|^[-−]$/i)
  if(read()!==start)throw Error('Decrement should restore original count after increment')
 }
 if(plan.kind!=='arithmetic')return
 const display=()=>value(document.querySelector('output,#display,.display,#result,input[readonly],[role=output]'))
 const expect=(want,action)=>{
  if(display()!==want)throw Error(action+' expected '+want+', got '+JSON.stringify(display().slice(0,50)))
 }
 for(const key of [/^8$/, /^\+$/, /^9$/, /^=$/])click(key)
 expect('17','Button addition 8+9')
 if(!plan.keyboard)return
 const keys=(s,want)=>{
  for(const key of ['Escape',...s,'Enter'])document.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
  expect(want,'Keyboard Escape then '+s+' Enter')
 }
 keys('23-4','19')
 if(plan.decimal)keys('0.1+0.2','0.3')
 if(plan.history&&!Array.from(document.querySelectorAll('[id*=history i],[class*=history i],aside,#log')).some(e=>value(e).includes('19')))
  throw Error('Keep completed results in a visible history list when clearing input')
 if(plan.errors){keys('1/0','Error');keys('3+4','7')}
}
if(process.type==='browser'&&process.argv.includes('--localcoder-probe')){
 const {app,BrowserWindow}=require('electron')
 app.disableHardwareAcceleration()
 app.enableSandbox()
 const finish=msg=>{console.log('PROBE_RESULT '+JSON.stringify(msg));app.exit(0)}
 const message=new Promise(resolve=>process.once('message',resolve))
 process.send('ready')
 app.whenReady().then(async()=>{
  const {html,plan}=await message
  const win=new BrowserWindow({show:false,webPreferences:{partition:'probe-'+process.pid,nodeIntegration:false,sandbox:true,contextIsolation:true,webRTCIPHandlingPolicy:'disable_non_proxied_udp'}})
  const wc=win.webContents
  const policy=(plan.kind==='terminal'?"worker-src blob:; ":"")+"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
  const url='data:text/html;charset=utf-8;base64,'+Buffer.from('<meta http-equiv="Content-Security-Policy" content="'+policy+'">'+html).toString('base64')
  wc.session.setPermissionRequestHandler((_,__,cb)=>cb(false))
  wc.session.setPermissionCheckHandler(()=>false)
  wc.session.on('will-download',e=>e.preventDefault())
  wc.setWindowOpenHandler(()=>({action:'deny'}))
  wc.on('will-navigate',e=>e.preventDefault())
  wc.session.webRequest.onBeforeRequest((r,cb)=>cb({cancel:r.url!==url}))
  let error=''
  wc.on('console-message',(event,level,message)=>{if(event.level==='error'||level===3||level==='error')error=String(event.message||message).slice(0,160)})
  await win.loadURL(url)
  if(plan.kind==='terminal')return finish(await require('./terminal-probe.cjs').run(wc,plan.source,plan.steps))
  if(plan.kind==='examples'){
   for(const [i,c] of plan.cases.entries()){
    const code='(async()=>{const module={exports:{}},exports=module.exports;\n'+plan.source+'\n;return await module.exports['+JSON.stringify(c.name)+'](...'+JSON.stringify(c.args)+')})()'
    let got
    try{got=await wc.executeJavaScriptInIsolatedWorld(1100+i,[{code}])}
    catch{return finish('Example '+(i+1)+' threw. Provide a named CommonJS export '+c.name+' without Node APIs.')}
    if(!require('node:util').isDeepStrictEqual(got,c.expected))return finish('Example '+JSON.stringify(c)+' returned '+String(JSON.stringify(got)).slice(0,180))
   }
   return finish(error)
  }
  const failure=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:'(()=>{try{('+exercise.toString()+')('+JSON.stringify(plan)+');return ""}catch(e){return e.message}})()'}])
  finish([failure,error].filter(Boolean).join(" · "))
 }).catch(e=>{console.log(String(e));app.exit(2)})
}else{
 module.exports={checks,guidance,verify(html,plan,signal){
  signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
   const child=require('node:child_process').spawn(require('electron'),[__filename.replace(/^.{4}(?=[A-Z]:)/,''),'--localcoder-probe'],{stdio:['ignore','pipe','ignore','ipc'],signal,timeout:12000,windowsHide:true})
   let out=''
   child.stdout.on('data',part=>{out=(out+part).slice(-2048)})
   child.on('error',reject)
   
   child.on('close',code=>{
    const line=out.split(/\r?\n/).find(x=>x.startsWith('PROBE_RESULT '))
    if(code!==0||!line)return reject(Error('Isolated browser check unavailable or timed out '+code+out.slice(-160)))
    try{resolve(JSON.parse(line.slice(13)))}catch(e){reject(e)}
   })
   child.once('message',ready=>{if(ready==='ready')child.send({html,plan},err=>{if(err)reject(err)})})
  })
 }}
}
