const {test} = require('node:test')
const assert = require('node:assert/strict')
const {cleanTestEnvelope: clean} = require('../src/agent/tool-executor')
test('only strip invalid trailing model delimiters on complete JS test drafts',()=>{
  const code = "test('case', () => { assert.equal(42, 42); });"
  const broken = code + "'}}]}}}{"
  assert.equal(clean('x.test.js',broken),code+'\n')
  assert.equal(clean('x.js',broken),broken)
  assert.equal(clean('x.test.js',code),code)
  assert.equal(clean('x.test.js','if ('+broken),'if ('+broken)
  assert.equal(clean('x.test.js',broken+'more'),broken+'more')
  assert.equal(clean('x.test.js','// '+broken),'// '+broken)
})
