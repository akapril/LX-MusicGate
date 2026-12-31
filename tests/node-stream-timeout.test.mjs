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

const entity={'content-type':'audio/mpeg',etag:'"fixture"'}
function media(statusCode,headers,body,{fail=false}={}){
 const upstream=Readable.from((async function*(){
  yield Buffer.from(body)
  if(fail)throw Error('connection closed')
 })())
 return Object.assign(upstream,{statusCode,headers:{...entity,...headers}})
}

test('Node proxy checks byte intervals and If-Range before serving a seek',async()=>{
 const partial={'content-range':'bytes 5-7/8','content-length':'3'}
 let opened=[]
 const {proxyOnce}=createStreamProxy({open:async(_,opts)=>{
  opened.push(opts.headers)
  return media(206,partial,'fgh')
 }})
 for(const range of ['bytes=3-1','bytes=0-1,3-4','bytes=-0','bytes=-','bytes=9999999999999999999-']){
  assert.equal((await proxyOnce(request({headers:{range}}),url)).status,416)
 }
 assert.equal(opened.length,0)
 for(const range of ['bytes=-3','bytes=5-','Bytes=5-999']){
  const res=await proxyOnce(request({headers:{range,'if-range':'"fixture"',cookie:'no'}}),url)
  assert.equal(res.status,206)
  assert.equal(await res.text(),'fgh')
  assert.equal(opened.at(-1)['if-range'],'"fixture"')
  assert.equal(opened.at(-1).cookie,undefined)
 }
 const seek=request({headers:{range:'bytes=5-7'}})
 for(const headers of [{'content-range':'bytes 4-6/8'},{'content-length':'9'},{'content-range':'bytes 5-7/7'},{'content-range':undefined},{etag:'"different"'}]){
  const {proxyOnce}=createStreamProxy({open:async()=>media(206,{...partial,...headers},'fgh')})
  assert.equal((await proxyOnce(request({headers:{range:'bytes=5-7','if-range':'"fixture"'}}),url)).status,502)
 }
 const {proxyOnce:full}=createStreamProxy({open:async()=>media(200,{},'whole')})
 const ignored=await full(seek,url)
 assert.equal(ignored.status,200)
 assert.notEqual(ignored.headers.get('accept-ranges'),'bytes')
})

test('a truncated Node response resumes once from the next byte of the same entity',async()=>{
 for(const [status,range,content,offset,fail] of [[200,null,{},3,true],[206,'bytes=2-9',{'content-range':'bytes 2-9/16'},5,false]]){
  const calls=[]
  const {proxyOnce}=createStreamProxy({open:async(target,opts)=>{
   calls.push([target,opts.headers])
   if(calls.length===1)return media(status,{...content,'content-length':'8'},'abc',{fail})
   return media(206,{'content-range':'bytes '+offset+'-'+(offset+4)+'/'+(range?16:8)},'defgh')
  }})
  const res=await proxyOnce(request({headers:range?{range}:{}}),url)
  assert.equal(res.status,status)
  assert.equal(await res.text(),'abcdefgh')
  assert.equal(calls.length,2)
  assert.equal(calls[1][0],url)
  assert.equal(calls[1][1].range,'bytes='+offset+'-'+(offset+4))
  assert.equal(calls[1][1]['if-range'],'"fixture"')
 }
})

test('retry stays on the original resolved URL and never follows a new redirect',async()=>{
 const calls=[]
 const final='https://edge.example.org/media'
 const {proxyOnce}=createStreamProxy({open:async(target,options)=>{
  calls.push(target)
  if(calls.length===1)return media(302,{location:final},'')
  if(calls.length===2)return media(200,{'content-length':'8'},'abc')
  if(calls.length===3)return media(302,{location:'https://other.example.org/wrong'},'')
  return media(206,{'content-range':'bytes 3-7/8'},'wrong')
 }})
 const res=await proxyOnce(request(),url)
 await assert.rejects(res.text())
 assert.deepEqual(calls,[url,final,final])
})

test('valid If-Range dates are forwarded but weak or invalid validators request a full object',async()=>{
 const date='Sat, 12 Sep 2026 15:00:00 GMT'
 const calls=[]
 const {proxyOnce}=createStreamProxy({open:async(_,options)=>{
  calls.push(options.headers)
  return options.headers.range
   ?media(206,{'content-range':'bytes 1-2/5','last-modified':date},'bc')
   :media(200,{},'abcde')
 }})
 for(const validator of [date,'W/"fixture"','bad']){
  const res=await proxyOnce(request({headers:{range:'bytes=1-2','if-range':validator}}),url)
  assert.equal(await res.text(),validator===date?'bc':'abcde')
  assert.equal(calls.at(-1)['if-range'],validator===date?date:undefined)
 }
})

test('Node proxy never splices unrelated bytes or tries a second reconnect',async()=>{
 const partial={'content-range':'bytes 3-7/8'}
 for(const [code,headers,body] of [[200,{},'whole'],[206,{...partial,etag:'"other"'},'wrong'],
  [206,{'content-range':'bytes 0-4/8'},'wrong'],[206,{'content-range':'bytes 3-7/9'},'wrong'],
  [206,partial,'df'],[206,{...partial,'content-type':'text/html'},'error'],[206,partial,'toolong']]){
  let calls=0
  const {proxyOnce}=createStreamProxy({open:async()=>++calls===1
   ?media(200,{'content-length':'8'},'abc'):media(code,headers,body)})
  const res=await proxyOnce(request(),url)
  await assert.rejects(res.text())
  assert.equal(calls,2)
 }
 for(const etag of [undefined,'W/"fixture"']){
  let calls=0
  const {proxyOnce}=createStreamProxy({open:async()=>{calls++;return media(200,{etag,'content-length':'8'},'abc')}})
  const res=await proxyOnce(request(),url)
  await assert.rejects(res.text())
  assert.equal(calls,1)
 }
})

test('a player skipping a track cancels an in-progress Node reconnect',async()=>{
 let retry
 const {proxyOnce}=createStreamProxy({open:async(_,opts)=>{
  if(!opts.headers.range)return media(200,{'content-length':'8'},'abc')
  retry=opts.signal
  return new Promise(()=>{})
 }})
 const reader=(await proxyOnce(request(),url)).body.getReader()
 assert.equal(Buffer.from((await reader.read()).value).toString(),'abc')
 await nextTurn()
 assert.equal(retry?.aborted,false)
 await reader.cancel()
 assert.equal(retry.aborted,true)
})
