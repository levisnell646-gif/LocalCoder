'use strict'
module.exports=async function readChat(response,progress){
 const decoder=new TextDecoder('utf-8',{fatal:true})
 let buffer='',content='',final,bytes=0,parts=0
 function accept(line){
  if(!line.trim())return
  if(final)throw Error('Unexpected data after completion')
  const item=JSON.parse(line)
  if(item.error)throw Error(String(item.error))
  const part=item.message?.content??''
  if(typeof part!=='string')throw Error('Invalid chat content')
  content+=part
  progress(++parts,content.length)
  if(item.done===true)final=item
 }
 for await(const chunk of response.body){
  bytes+=chunk.length
  if(bytes>8388608)throw Error('Chat stream too large')
  const lines=(buffer+decoder.decode(chunk,{stream:true})).split('\n')
  buffer=lines.pop()
  for(const line of lines)accept(line)
 }
 accept(buffer+decoder.decode())
 if(!final)throw Error('Incomplete Ollama stream')
 return {...final,message:{content}}
}
