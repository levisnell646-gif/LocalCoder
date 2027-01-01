const test=require('node:test'), assert=require('node:assert/strict');
const {findMissingRequestedExports:missing}=require('../src/agent/agent-runtime');
const req='The project includes sample.js exporting ready(). Create entry.js exporting load().';
test('existing dependency is context, new entry is required',()=>{
 assert.deepEqual(missing(req,{}),[{path:'entry.js',symbol:'load'}]);
 assert.deepEqual(missing(req,{'entry.js':'exports.load=init'}),[]);
});
test('forwarded exports resolve only from available readbacks',()=>{
 const files={'entry.js':"module.exports=require('./lib')"};
 assert.equal(missing(req,files).length,1);
 files['lib.js']="module.exports=require('./entry')";
 assert.equal(missing(req,files).length,1);
 files['lib.js']='module.exports={load}';
 assert.equal(missing(req,files).length,0);
});
