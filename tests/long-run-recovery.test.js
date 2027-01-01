const test=require('node:test')
const assert=require('node:assert/strict')
const {findCommonJsProposalBindingErrors: check}=require('../src/agent/agent-runtime')
const {OllamaModel}=require('../src/agent/ollama-model')
test('aliases separate public names from local declarations',()=>{
 for(const decl of ['module.exports={Basket: Cart};','exports.Basket = Cart;']){
 const source={path:'a.js',content:'class Cart {} '+decl}
 const use=name=>({path:'b.js',content:"const {"+name+"}=require('./a');"})
 assert.deepEqual(check([source,use('Basket')]),[])
 assert.ok(check([source,use('Cart')]).length)
 assert.ok(check([{...source,content:decl}]).length)
 }
})
for(const fails of [false,true])test('bounded retry for incomplete coding output '+fails,async t=>{
 const sizes=[]
 t.mock.method(global,'fetch',async(url,o)=>{
 sizes.push(JSON.parse(o.body).options.num_predict)
 const incomplete=fails||sizes.length===1
 return Response.json({message:{content:incomplete?'{':'{}'},done_reason:incomplete?'length':'stop'})
 })
 const model=new OllamaModel({model:'fixture',numCtx:8192,autoDetectCapabilities:false})
 const reply=model.chat([{role:'user',content:'build'}],{role:'coder',options:{num_predict:1800}})
 if(fails)await assert.rejects(reply,/Truncated/)
 else assert.equal(await reply,'{}')
 assert.deepEqual(sizes,[1800,3600])
})
