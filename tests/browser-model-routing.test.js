const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const server = require('../scripts/local-chat.cjs')

test('browser honors Qwen 3.5 for chat and unapproved drafts and rejects unknown models', async t => {
  const calls = []
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat')
    const body = JSON.parse(options.body)
    calls.push([body.model, body.think])
    const content = body.format ? JSON.stringify({source_chunk:'module.exports = 42;',complete:true}) : 'OK'
    return Response.json({message:{content},done:true,done_reason:'stop'})
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const host = '127.0.0.1:' + (Number(process.env.LOCALCODER_PORT) || 3178)
  function post(path, body, model='qwen3.5:4b') {
    return new Promise((resolve,reject) => {
      const req = http.request({hostname:'127.0.0.1',port:server.address().port,path,method:'POST',
        headers:{host,origin:'http://'+host,'content-type':'application/json','x-localcoder-model':model}},
        res => {
          let text = ''
          res.on('data',chunk => { text += chunk })
          res.on('end',() => resolve([res.statusCode,text]))
        })
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
  }
  const chat = [{role:'user',content:'Reply with OK.'}]
  assert.deepEqual(await post('/chat',chat),[200,'OK'])
  const [status, body] = await post('/draft',{action:'create',file:'projects/probe-'+Date.now()+'.cjs',instruction:'Export 42.',autoSave:false})
  assert.equal(status,200,body)
  assert.equal(JSON.parse(body).content.trim(),'module.exports = 42;')
  assert.equal((await post('/chat',chat,'unknown'))[0],400)
  assert.equal((await post('/draft',{},'unknown'))[0],400)
  assert.deepEqual(calls,[['qwen3.5:4b',false],['qwen3.5:4b',false]])
})
