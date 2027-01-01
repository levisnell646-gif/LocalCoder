'use strict';
// Supplemental diagnostic only. Never substitute this fixture for a baseline result.
const {TASKS,runTask}=require('./benchmark-suite');
const original=TASKS.find(t=>t.id==='comprehension-word-count');
const fixture={...original.fixture};
fixture['output.test.js']=[
 "const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');",
 "test('preserves input and returns only its word count',()=>{",
 "const source=fs.readFileSync('input.txt','utf8');",
 "assert.equal(source,"+JSON.stringify(original.fixture['input.txt'])+");",
 "const expected=String((source.match(/\\S+/g)||[]).length);",
 "const actual=fs.readFileSync('output.txt','utf8');",
 "assert.ok([expected,expected+'\\n',expected+'\\r\\n'].includes(actual));",
 "});"].join('\n');
const task={...original,id:'supplemental-word-count',fixture};
runTask(task,{mode:'mock',model:'mock',timeoutMs:30000}).then(t=>{
 console.log(JSON.stringify({mode:'supplemental mock',passed:t.passed,verification:t.stages[0].verification,testRunPassed:t.stages[0].testRunPassed,testsUnchanged:t.stages[0].testsUnchanged}));
 if(!t.passed)process.exitCode=1;
});