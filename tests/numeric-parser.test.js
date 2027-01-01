const test=require('node:test'),assert=require('node:assert/strict');
const {numericAssertions:parse}=require('../src/agent/source-analysis');
test('parses decimal, negative, message and multiline assert operands',()=>{
 const a=parse("assert.equal(\n get(1,2).v,\n -3.5, 'expected'); assert.strictEqual(x,0)");
 assert.deepEqual(a.map(o=>o.observed),[-3.5,0]);
 assert.equal(a[0].subject,parse('assert.equal(get(1, 2).v, 42)')[0].subject);
});
test('comments strings syntax errors constants and messages are not numeric evidence',()=>{
 for(const code of ['// assert.equal(x, 4)','"assert.equal(x,4)"','assert.equal(4,4)','assert.equal(x,y,4)','assert.equal(x,4); {'])assert.deepEqual(parse(code),[]);
});