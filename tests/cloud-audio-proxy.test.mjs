import assert from 'node:assert/strict'
import test from 'node:test'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {openAudio} from '../src/cloud/audio-proxy.js'

const url='https://cdn.example.org/file.flac'
const request=options=>new Request('https://music.example.org/rest/stream.view',options)
const bytes=text=>new TextEncoder().encode(text)
const audio={'content-type':'audio/x-flac'}

test('Cloud forwards only Range and its own user agent and relays partial audio on demand',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 let pulls=0,forwarded
 const upstream=new ReadableStream({
  pull(c){
   if(++pulls===1)c.enqueue(bytes('fLaC'))
   else{c.enqueue(bytes('data'));c.close()}
  }
 },{highWaterMark:0})
 const req=request({method:'POST',headers:{Range:'bytes=0-7',Authorization:'secret',Cookie:'private'}})
 const response=await openAudio(req,url,{fetchImpl:async(target,init)=>{
  assert.equal(target,url)
  forwarded=init
  return new Response(upstream,{status:206,headers:{...audio,'content-range':'bytes 0-7/99','content-length':'8'}})
 }})
 assert.equal(forwarded.method,'GET')
 assert.equal(forwarded.redirect,'follow')
 assert.deepEqual(Object.fromEntries(forwarded.headers),{range:'bytes=0-7','user-agent':'Mozilla/5.0'})
 assert.equal(response.status,206)
 assert.equal(response.headers.get('content-range'),'bytes 0-7/99')
 assert.equal(response.headers.get('content-type'),'audio/x-flac')
 assert.equal(response.headers.get('content-length'),'8')
 assert.equal(pulls,1)
 t.mock.timers.tick(60000)
 assert.equal(forwarded.signal.aborted,false)
 assert.equal(await response.text(),'fLaCdata')
})

test('Cloud accepts a bodyless HEAD and discards upstream error bodies while preserving status and headers',async()=>{
 const head=await openAudio(request({method:'HEAD'}),url,{fetchImpl:async(_,init)=>{
  assert.equal(init.method,'HEAD')
  return new Response(null,{headers:audio})
 }})
 assert.equal(head.status,200)
 assert.equal(head.body,null)
 for(const status of [403,410,416,429,503]){
  let cancelled=false
  const body=new ReadableStream({cancel(){cancelled=true}})
  const res=await openAudio(request(),url,{fetchImpl:async()=>new Response(body,
   {status,headers:{'content-range':'bytes */77','retry-after':'60','content-type':'text/html'}})})
  assert.equal(res.status,status)
  assert.equal(res.body,null)
  assert.equal(res.headers.get('content-range'),'bytes */77')
  assert.equal(res.headers.get('retry-after'),'60')
  assert.equal(cancelled,true)
 }
})

test('Cloud rejects empty or disguised HTML and JSON before announcing audio',async()=>{
 for(const [type,body] of [['audio/mpeg',null],['audio/mpeg',''],['text/html','error'],
  ['application/json','{}'],['audio/flac','  <!doctype html>'],['application/octet-stream','{"error":"expired"}']]){
  const res=await openAudio(request(),url,{fetchImpl:async()=>new Response(body,{status:206,headers:{'content-type':type}})})
  assert.equal(res.status,502)
  assert.equal(res.body,null)
 }
 for(const type of ['audio/x-aac','application/octet-stream','binary/octet-stream','video/mp4','audio/mpeg']){
  const res=await openAudio(request(),url,{fetchImpl:async()=>new Response(bytes('ID3'),{headers:{'content-type':type}})})
  assert.equal(await res.text(),'ID3')
 }
})

test('Cloud startup timeout spans headers and empty chunks until the first real audio bytes',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 let signal,cancelled=false
 const pending=openAudio(request(),url,{timeoutMs:100,fetchImpl:async(_,init)=>{
  signal=init.signal
  await new Promise(resolve=>setTimeout(resolve,60))
  const body=new ReadableStream({start(c){c.enqueue(new Uint8Array())},cancel(){cancelled=true}})
  return new Response(body,{headers:audio})
 }})
 t.mock.timers.tick(60)
 await nextTurn()
 t.mock.timers.tick(39)
 assert.equal(signal.aborted,false)
 t.mock.timers.tick(1)
 assert.equal(signal.aborted,true)
 await assert.rejects(pending,{name:'TimeoutError'})
 assert.equal(cancelled,true)
})

test('Cloud aborts stalled fetches and distinguishes timeout from cancellation',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 let calls=0
 const fetchImpl=()=>{calls++;return new Promise(()=>{})}
 await assert.rejects(openAudio(request({signal:AbortSignal.abort()}),url,{fetchImpl}),{name:'AbortError'})
 await assert.rejects(openAudio(request(),url,{timeoutMs:0,fetchImpl}),{name:'TimeoutError'})
 assert.equal(calls,0)
 const slow=openAudio(request(),url,{fetchImpl})
 t.mock.timers.tick(8000)
 await assert.rejects(slow,{name:'TimeoutError'})
 const ctl=new AbortController()
 const pending=openAudio(request({signal:ctl.signal}),url,{fetchImpl})
 ctl.abort()
 await assert.rejects(pending,{name:'AbortError'})
})

test('Cloud propagates both client abort and downstream cancellation after startup',async()=>{
 for(const clientAbort of [true,false]){
  const ctl=new AbortController()
  let cancelled=false
  const body=new ReadableStream({start(c){c.enqueue(bytes('ID3'))},cancel(){cancelled=true}})
  const res=await openAudio(request({signal:ctl.signal}),url,{fetchImpl:async()=>new Response(body,{headers:audio})})
  const reader=res.body.getReader()
  assert.deepEqual((await reader.read()).value,bytes('ID3'))
  const pending=reader.read()
  if(clientAbort){
   ctl.abort()
   await assert.rejects(pending,{name:'AbortError'})
  }else{
   await reader.cancel()
   assert.equal((await pending).done,true)
  }
  assert.equal(cancelled,true)
 }
})
