const test=require('node:test'),assert=require('node:assert/strict');
const {delegationIssue,failureHints,emptyCase}=require('../src/agent/repair-evidence');
const request='Refactor cost.js by extracting the calculation into a separate function called net(x). The existing total(x) function must work identically (call the extracted function).';
const check=body=>delegationIssue(request,new Map([['cost.js','function net(x){return x*2} function total(x){'+body+'}']]));
test('extract helper must be called for the returned value',()=>{
 assert.ok(check('return x*2; // net(x)\n'));
 assert.ok(check('net(x);return x*2'));
 assert.ok(check('return x; return net(x)'));
 assert.equal(check('return net(x)'),null);
 assert.equal(check('const y=net(x);return y;'),null);
 assert.equal(delegationIssue('Do not change cost.js',new Map()),null);
});
test('keep multiple assertion comparisons intact',()=>{
 const h=failureHints([{output:"actual: '-xy-',\nexpected: 'xy',\noperator: 'strictEqual'\nactual: 'A.B',\nexpected: 'AB',"}]);
 assert.match(h,/-xy-/);assert.match(h,/A\.B/);assert.match(h,/AB/);
});
test('empty input proof requires matching assertion and executed title',()=>{
 const desc='The last function in sample.js does not crash when given an empty array.';
 const src="test('empty array',()=>assert.equal(last([]),undefined))";
 const check=(content,passed=true)=>emptyCase(desc,[{tool:'read_file',result:{path:'sample.test.js',content}}],[{passed,output:'✔ empty array (0.08ms)'}]);
 assert.ok(check(src));assert.equal(check(src,false),null);
 for(const changed of [src.replace('last','other'),src.replace('[]','[1]'),src.replace('empty','different'),'//'+src])assert.equal(check(changed),null);
});

test('accept returned let binding but not reassignment',()=>{
 assert.equal(check('let price=net(x); return price;'),null);
 assert.ok(check('let price=net(x); price=0; return price;'));
});
test('new public helper test must exercise both public functions',()=>{
 const files=new Map([['cost.js','function net(x){return x*2} function total(x){return net(x)} module.exports={net,total}'],['cost.test.js','assert.equal(total(3),6); // net(3)']]);
 const req=request+' Add cost.test.js with tests.';
 assert.ok(delegationIssue(req,files));
 files.set('cost.test.js','assert.equal(total(3),6);assert.equal(net(3),6);');
 assert.equal(delegationIssue(req,files),null);
});
test('cross-file validation handles inline and bracket exports and ignores comments',()=>{
 const {findCommonJsProposalBindingErrors:validate}=require('../src/agent/agent-runtime');
 const errors=content=>validate([{path:'a.js',content},{path:'b.js',content:"const { sum } = require('./a');"}]);
 for(const src of ["exports.sum = (x,y)=>x+y;", "module.exports['sum'] = (x,y)=>x+y;", "module.exports={sum(x,y){return x+y}};"])assert.deepEqual(errors(src),[]);
 assert.ok(errors('// module.exports = { sum }').length);
 assert.ok(errors('module.exports = {sum: absent}').length);
});

test('combined comparison needs a real positive example for requested case and space handling',()=>{
 const {combinedExampleIssue:issue}=require('../src/agent/repair-evidence');
 const req='Implement match(a, b) in compare.js. Return true for case-insensitive matches ignoring whitespace. Add compare.test.js with tests.';
 const check=src=>issue(req,new Map([['compare.test.js',src]]));
 assert.equal(check("assert.strictEqual(match('fix','F I X'), true)"),null);
 for(const line of ["// assert.strictEqual(match('fix','F I X'), true)","assert.equal(match('fix','FIX'),true)","assert.equal(match('fix','F I X'),false)"])assert.ok(check(line));
 assert.equal(issue('Implement match(a, b) in compare.js.',new Map()),null);
});

test('diagnostic paths are never opened and ambiguous basenames are excluded',()=>{
 const {failureContext}=require('../src/agent/repair-evidence');
 const checks=[{output:'test at C:\\fixture\\calc.test.js:2:4\nat /private/other.test.js:1:1'}];
 const files=new Map([['tests/calc.test.js','start\nassert.equal(x,3)']]);
 assert.match(failureContext(checks,files),/assert.equal/);
 files.set('other/calc.test.js','wrong');
 assert.equal(failureContext(checks,files),'');
 assert.equal(failureContext(checks,new Map()),'');
});

test('no-logging check refuses unknown calls, aliases, output streams and broken syntax',()=>{
 const {simpleNoLogging:check}=require('../src/agent/repair-evidence');
 assert.equal(check('function bigger(a,b){return Math.max(a,b)} module.exports={bigger}'),true);
 for(const body of ['console.log(1)','const c=console;c.warn(2)','process.stdout.write("x")','custom()','new Reporter()','if('])assert.equal(check('function f(){'+body+'}'),false);
});
