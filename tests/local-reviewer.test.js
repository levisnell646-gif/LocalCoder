const test=require('node:test')
const assert=require('node:assert/strict')
const {reviewProposal,importWarnings}=require('../scripts/local-reviewer.cjs')
const changes=[{path:'a.js',content:'class A {} module.exports=A;'},{path:'b.js',content:"const {A}=require('./a')"}]
test('direct vs named import mismatch',()=>{
 assert.equal(importWarnings(changes).length,1)
 assert.equal(importWarnings([{path:'a.js',content:'module.exports={A}'},changes[1]]).length,0)
})
for(const [reviewer,model,port] of [['neutrino','neutrino-2',8000],['ornith','Ornith-1.5-35B',8080]]){
 test(reviewer+' local review protocol',async()=>{
 const result=await reviewProposal({reviewer,changes,request:'Check imports',send:async(url,o)=>{
 assert.ok(url.startsWith('http://127.0.0.1:'+port+'/v1/'))
 assert.equal(o.redirect,'error')
 if(url.endsWith('/models'))return Response.json({data:[{id:model}]})
 assert.equal(JSON.parse(o.body).model,model)
 return Response.json({choices:[{message:{content:'Checked'}}]})
 }})
 assert.match(result.text,/destructures/)
 })
}
test('no prompt to wrong model',async()=>{
 await assert.rejects(reviewProposal({reviewer:'ornith',changes,request:'test',send:async()=>Response.json({data:[{id:'unknown'}]})}),/advertised/)
})
