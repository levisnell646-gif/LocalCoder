const test=require('node:test')
const assert=require('node:assert/strict')
const {completeWebProject,projectFolder,linkedFiles}=require('../src/agent/web-project')
const html='<link rel="stylesheet" href="styles.css"><div id="box"></div><script src="app.js"></script>'
const request='Create projects/sample using separate HTML, CSS and JavaScript files with automated tests.'
function fixture(){
 const result={task:{},proposal:{changes:[{path:'projects/sample/index.html',content:html}]}}
 const executor={resolvePath:async path=>({absolute:require('path').resolve('tests/nonexistent-fixture-23981',path)}),async execute(tool,args){assert.equal(tool,'propose_changes');this.proposal=args}}
 const files=['body{color:red}',"document.getElementById('missing').focus()", "document.getElementById('box').focus()", "const test=require('node:test'),assert=require('node:assert');test('sample',()=>assert.ok(1))"]
 const calls=[]
 const model={async chat(messages){calls.push(JSON.parse(messages[1].content));return JSON.stringify({content:files.shift()})}}
 return {result,executor,model,calls,objective:{originalRequest:request}}
}
test('HTML-only proposals continue through CSS, corrected JS, and tests before review',async()=>{
 const f=fixture()
 const out=await completeWebProject(f)
 assert.equal(out.proposal.changes.length,4)
 assert.match(f.calls[2].correction,/missing/)
 assert.deepEqual(f.calls[3].context.map(([name])=>name),['app.js'])
 assert.deepEqual(out.task.webProgress.pending,[])
 assert.equal(out.status,'partially_completed')
})
test('failed file generation cannot release a partial proposal',async()=>{
 const f=fixture()
 f.model.chat=async()=>JSON.stringify({content:'invalid'})
 const out=await completeWebProject(f)
 assert.equal(out.proposal,null)
 assert.equal(out.task.webProgress.pending.length,3)
})
test('single file work, path escapes and cancellation stay protected',async()=>{
 assert.equal(projectFolder('Create projects/a single-file HTML CSS JavaScript'),null)
 assert.throws(()=>linkedFiles(html.replace('app.js','../app.js')))
 await assert.rejects(completeWebProject({...fixture(),signal:AbortSignal.abort()}),/abort/i)
})

test('reject test suites with browser globals or no Node runner',()=>{
 const {validatePart}=require('../src/agent/web-project')
 assert.throws(()=>validatePart('app.test.js',"describe('x',()=>it('y',()=>assert.ok(1)))"))
 assert.throws(()=>validatePart('app.test.js',"const test=require('node:test');test('x',()=>assert.ok(localStorage.getItem('x')))"))
})

test('new object identities cannot silently replace the tested fixture',()=>{
 const {validatePart}=require('../src/agent/web-project')
 assert.throws(()=>validatePart('x.test.js',"const test=require('node:test');test('x',()=>{const id=createItem().id; save([createItem()]); assert.ok(id)})"),/different object/)
})
