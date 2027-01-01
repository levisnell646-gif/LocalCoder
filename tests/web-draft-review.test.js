const test=require("node:test"),assert=require("node:assert/strict");
const {webDraft}=require("../src/agent/web-draft");
test("bad assets, duplicate methods and mock tests trigger focused corrections before staging",()=>{
 const d=webDraft("projects/demo","Separate HTML CSS JS files and automated tests");
 const send=parts=>d.add({changes:Object.entries(parts).map(([path,content])=>({path:"projects/demo/"+path,content}))});
 assert.equal(send({"index.html":"<script src='missing.js'></script>","app.js":"class App {\n  save() {}\n  save() {}\n}","a.css":"body{}","app.test.js":"class App {}"}),null);
 assert.match(d.hint().issues.map(i=>i.reason).join(" "),/Missing asset.*Duplicate method.*Import the actual/);
 assert.equal(send({"index.html":"<script src='app.js'></script>"}),null);
 assert.equal(send({"app.js":"module.exports=42"}),null);
 assert.equal(send({"app.test.js":"require('node:test')('value',()=>require('node:assert').equal(require('./app'),42))"}).changes.length,4);
});