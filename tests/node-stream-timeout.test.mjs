import test from 'node:test'
import assert from 'node:assert/strict'
import {PassThrough,Readable} from 'node:stream'
import {EventEmitter} from 'node:events'
import https from 'node:https'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {createStreamProxy} from '../src/lx/stream-proxy.mjs'
import {openPublic} from '../src/lx/stream-http.mjs'

const url='https://cdn.example.org/test.mp3'
const request=options=>new Request('http://localhost/rest/stream',options)
const audio=()=>Object.assign(new PassThrough(),{statusCode:200,headers:{'content-type':'audio/mpeg'}})

test('one startup budget covers redirects and the first audio block',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const body=audio()
 const signals=[]
 const {proxyOnce}=createStreamProxy({open:async(_,options)=>{
  signals.push(options.signal)
  if(signals.length===1){
   await new Promise(resolve=>setTimeout(resolve,60))
   return Object.assign(Readable.from([]),{statusCode:302,headers:{location:'https://edge.example.org/media'}})
  }
  return body
 }})
 const pending=proxyOnce(request(),url,{timeoutMs:100}).catch(error=>error)
 t.mock.timers.tick(60)
 await nextTurn()
 assert.equal(signals.length,2)
 t.mock.timers.tick(39)
 assert.equal(signals[1].aborted,false)
 t.mock.timers.tick(1)
 assert.equal(signals[1].aborted,true)
 assert.equal((await pending).name,'TimeoutError')
 assert.ok(body.destroyed)
})

test('audio remains open past startup, cancellation stays connected and metadata keeps its timeout',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 // Drive the transport clock without an actual TLS connection.
 t.mock.method(AbortSignal,'timeout',ms=>{
  const ctl=new AbortController()
  setTimeout(()=>ctl.abort(new DOMException('timeout','TimeoutError')),ms)
  return ctl.signal
 })
 const signals=[]
 const body=audio()
 body.write('ID3')
 t.mock.method(https,'request',(_,options,respond)=>{
  signals.push(options.signal)
  return Object.assign(new EventEmitter(),{end(){respond(body)}})
 })
 const ctl=new AbortController()
 const {proxyOnce}=createStreamProxy({})
 const target='https://8.8.8.8/media'
 const res=await proxyOnce(request({signal:ctl.signal}),target,{timeoutMs:100})
 const reader=res.body.getReader()
 assert.equal(Buffer.from((await reader.read()).value).toString(),'ID3')
 t.mock.timers.tick(60000)
 assert.equal(signals[0].aborted,false)
 body.write('data')
 assert.equal(Buffer.from((await reader.read()).value).toString(),'data')
 ctl.abort()
 assert.equal(signals[0].aborted,true)
 await reader.cancel()
 await openPublic(target,{timeoutMs:100})
 t.mock.timers.tick(100)
 assert.equal(signals[1].aborted,true)
})

test('an expired budget or cancelled request does not start another connection',async()=>{
 let calls=0
 const {proxyOnce}=createStreamProxy({open:async()=>{calls++;throw Error('unexpected open')}})
 await assert.rejects(proxyOnce(request(),url,{timeoutMs:0}),{name:'TimeoutError'})
 await assert.rejects(proxyOnce(request({signal:AbortSignal.abort()}),url),{name:'AbortError'})
 assert.equal(calls,0)
})

test('a stalled connection distinguishes startup timeout from client cancellation',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const {proxyOnce}=createStreamProxy({open:(_,opts)=>new Promise((_,reject)=>{
  opts.signal.addEventListener('abort',()=>reject(Error('socket closed')),{once:true})
 })})
 const pending=proxyOnce(request(),url).catch(error=>error)
 t.mock.timers.tick(8000)
 await nextTurn()
 const result=await Promise.race([pending,Promise.resolve(null)])
 assert.equal(result?.name,'TimeoutError')
 const ctl=new AbortController()
 const cancelled=proxyOnce(request({signal:ctl.signal}),url)
 ctl.abort()
 await assert.rejects(cancelled,{name:'AbortError'})
})

test('empty upstream chunks do not release the startup deadline or count as playable audio',async()=>{
 const {proxyOnce}=createStreamProxy({open:async()=>Object.assign(Readable.from([Buffer.alloc(0)]),
  {statusCode:200,headers:{'content-type':'audio/mpeg'}})})
 assert.deepEqual(await proxyOnce(request(),url),{retryable:true,status:502})
})
