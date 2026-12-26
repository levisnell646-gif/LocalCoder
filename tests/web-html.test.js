const test=require('node:test')
const assert=require('node:assert/strict')
const editor=require('../scripts/web-edits.cjs')
test('generated self-contained pages reject external code and duplicate element identifiers',()=>{
 const valid='<!doctype html><html><head></head><body><button id="go">Go</button><script>document.querySelector("#go").onclick=()=>{}</script></body></html>'
 assert.doesNotThrow(()=>editor.validateGeneratedPage(valid,'Create a button.'))
 assert.throws(()=>editor.validateGeneratedPage(valid.replace('</body>','<button id="go">Again</button></body>'),'Create a button.'),/Duplicate HTML id/)
 assert.throws(()=>editor.validateGeneratedPage(valid.replace('</head>','<script src="https://example.invalid/app.js"></script></head>'),'Create a button.'),/self-contained/)
})
test('HTML drafts reject planning prose and incomplete markup before saving',async()=>{
 const edit=editor(__dirname,async()=> 'We will build a calculator.')
 const file='draft-validation-example.html'
 await assert.rejects(edit({action:'create',file,instruction:'build'}),/complete HTML/)
 const {ticket}=await edit({action:'create',file})
 await assert.rejects(edit({action:'save',ticket,content:'<html><body>unfinished'}),/complete HTML/)
})
