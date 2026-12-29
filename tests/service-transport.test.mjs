import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import dns from 'node:dns/promises'
import https from 'node:https'
import {serviceTransport} from '../src/library/service-transport.mjs'

const root='https://music.example.org/library/'
const account={root,token:'only.for_mock-tests~+/=='}
const track={id:'demo_1-x',format:'mp3',size:8}
const failure={message:'SERVICE_UNAVAILABLE'}
function reply(status,type,value,extra={}){
 const data=Buffer.from(value)
 return Object.assign(Readable.from([data]),{statusCode:status,headers:{
  'content-length':String(data.length),'content-type':type,...extra}})
}
const req=(range,method='GET',signal)=>new Request('https://client.example.org/?ignore=1',{
 method,headers:{Authorization:'Basic ignore',Cookie:'ignore',Referer:'ignore','X-Client':'ignore',...(range?{Range:range}:{})},signal
})

test('service validates endpoint and token and cannot escape the supplied path prefix',async()=>{
 const svc=serviceTransport({...account,root:'HTTPS://MUSIC.EXAMPLE.ORG:443/library'})
 assert.equal(svc.root,root)
 assert.equal(JSON.stringify(svc),JSON.stringify({root}))
 for(const bad of [null,17,'http://music.example.org',root+'?x',root+'#x',root+'%2F',root+'%5C',
  root+'../',root+'./',root+'%2e%2e/',root+'%252e/',root+'%00',root+'\\','https://music.example.org:8443',
  'https://@music.example.org','https://name:pw@music.example.org',root+'v1/tracks',root+'v1/tracks/'])
  assert.throws(()=>serviceTransport({...account,root:bad}),failure)
 for(const token of [null,{},'','x'.repeat(4097),'Bearer x','123 4','x\r\ny','x=1','==','令牌'])
  assert.throws(()=>serviceTransport({root,token}),failure)
 const svc2=serviceTransport(account,async()=>{throw Error('not reachable')})
 for(const bad of [{id:'https://other.example.org/'},{id:'a/b'},{id:'..'},{id:'x'.repeat(101)},
  {id:'%2f'},{id:1},{format:'__proto__'},{format:'json'},{size:-5},{size:'8'}])
  await assert.rejects(svc2.stream(req(),{...track,...bad}),failure)
 await assert.rejects(svc2.stream(req(null,'POST'),track),failure)
})

test('default transport blocks reserved addresses and mixed DNS replies without a network request',async t=>{
 const dnsMock=t.mock.method(dns,'lookup',async()=>[{address:'8.8.8.8',family:4},{address:'127.0.0.1',family:4}])
 const tls=t.mock.method(https,'request',()=>assert.fail('unexpected HTTPS'))
 for(const host of ['localhost','127.0.0.1','[::1]','169.254.169.254','192.168.1.1','music.example.org']){
  const svc=serviceTransport({...account,root:'https://'+host})
  await assert.rejects(svc.catalog(),failure)
  await assert.rejects(svc.stream(req(),track),failure)
 }
 assert.equal(dnsMock.mock.callCount(),2)
 assert.equal(tls.mock.callCount(),0)
})

test('catalog is bounded UTF-8 JSON fetched only from the authenticated collection',async()=>{
 const raw={tracks:[{...track,title:'曲名'}]}
 const json=JSON.stringify(raw)
 const svc=serviceTransport(account,async(url,opts)=>{
  assert.equal(url,root+'v1/tracks')
  assert.equal(opts.timeoutMs,10000)
  assert.equal(opts.method,'GET')
  assert.deepEqual(opts.headers,{Accept:'application/json',Authorization:'Bearer '+account.token})
  assert(!opts.allowMediaRedirect)
  return reply(200,'application/json; charset=utf-8',json)
 })
 assert.deepEqual(await svc.catalog(),raw)
 for(const r of [
  reply(401,'application/json',json),reply(200,'text/plain',json),
  reply(200,'application/json','bad json'),reply(200,'application/json',Buffer.from([34,255,34])),
  reply(200,'application/json',json,{'content-length':'12'}),
  reply(200,'application/json',json,{'content-length':'4194305'}),
  reply(200,'application/json',' '.repeat(4194304)+'{}',{'content-length':undefined}),
  reply(200,'application/json',json,{'content-encoding':'gzip'})
 ]){
  await assert.rejects(serviceTransport(account,async()=>r).catalog(),failure)
  assert.ok(r.destroyed)
 }
})

test('stream exposes only audio metadata, honors HEAD and four single-range forms',async()=>{
 for(const [range,first,last] of [[null,0,7],['bytes=2-4',2,4],['bytes=-3',5,7],['bytes=4-',4,7],['bytes=0-30',0,7]]){
  for(const method of ['GET','HEAD']){
   const data='abcdefgh'.slice(first,last+1)
   const partial='bytes '+first+'-'+last+'/8'
   const upstream=reply(range?206:200,'audio/mpeg; ignored=anything',method==='GET'?data:'',{
    ...(range?{'content-range':partial}:{}),'content-length':String(data.length),
    'set-cookie':'private','x-private':'private','location':root,'content-disposition':'private'})
   const svc=serviceTransport(account,async(url,opts)=>{
    assert.equal(url,root+'v1/tracks/'+track.id+'/stream')
    assert.equal(opts.method,method)
    const {Accept,...headers}=opts.headers
    assert.match(Accept,/audio\/mpeg/)
    assert.deepEqual(headers,{Authorization:'Bearer '+account.token,...(range?{Range:range}:{})})
    assert(!opts.allowMediaRedirect)
    return upstream
   })
   const res=await svc.stream(req(range,method),{...track,url:'https://untrusted.example.org/'})
   assert.equal(res.status,range?206:200)
   assert.equal(res.headers.get('content-range'),range?partial:null)
   assert.equal(res.headers.get('content-type'),'audio/mpeg')
   assert.equal(res.headers.get('content-length'),String(data.length))
   assert.equal(res.headers.get('cache-control'),'private, no-store')
   assert.equal(res.headers.get('accept-ranges'),'bytes')
   assert.doesNotMatch(JSON.stringify([...res.headers]),/set-cookie|content-disposition|x-private|location|https:|Bearer/)
   assert.equal(await res.text(),method==='HEAD'?'':data)
   assert.ok(upstream.destroyed)
  }
 }
})

test('all supported file formats work and mismatched ranges, media types and lengths fail',async()=>{
 for(const [format,type] of Object.entries({mp3:'audio/mpeg',m4a:'audio/mp4',flac:'audio/flac',ogg:'audio/ogg',
  opus:'audio/ogg',wav:'audio/wav',aac:'audio/aac'})){
  const res=await serviceTransport(account,async()=>reply(200,type,'abcdefgh')).stream(req(),{...track,format})
  assert.equal(res.headers.get('content-type'),type)
  assert.equal(await res.text(),'abcdefgh')
 }
 for(const r of [
  reply(200,'audio/mpeg','abcd'),reply(206,'audio/flac','abcd',{'content-range':'bytes 0-3/8'}),
  reply(206,'audio/mpeg','abcd'),reply(206,'audio/mpeg','abcd',{'content-range':'bytes 1-4/8'}),
  reply(206,'audio/mpeg','abcd',{'content-range':'bytes 0-3/7'}),
  reply(206,'audio/mpeg','abc',{'content-range':'bytes 0-3/8'}),
  reply(206,'audio/mpeg','abcd',{'content-range':'bytes 0-3/8','content-encoding':'br'})
 ]){
  await assert.rejects(serviceTransport(account,async()=>r).stream(req('bytes=0-3'),track),failure)
  assert.ok(r.destroyed)
 }
 for(const bytes of ['abc','abcdefghi']){
  const res=await serviceTransport(account,async()=>reply(200,'audio/mpeg',bytes,{'content-length':'8'})).stream(req(),track)
  await assert.rejects(res.arrayBuffer(),failure)
 }
})

test('invalid ranges return local 416 and valid upstream 416 cannot return its error body',async()=>{
 let calls=0
 const svc=serviceTransport(account,async()=>{calls++;return reply(416,'text/html','ignored',{'content-range':'bytes */8'})})
 for(const range of ['bytes=1-2,4-5','bytes=8-','items=0-1','bytes=5-4','bytes=-0','bytes=-','bytes=2-3']){
  const res=await svc.stream(req(range),track)
  assert.equal(res.status,416)
  assert.equal(res.headers.get('content-range'),'bytes */8')
  assert.equal(await res.text(),'')
 }
 assert.equal(calls,1)
})

test('no redirects or raw network errors, including service credentials',async()=>{
 for(const action of [s=>s.catalog(),s=>s.stream(req(),track)]){
  let calls=0
  const redirected=reply(302,'text/html','ignored',{location:'https://other.example.org'})
  await assert.rejects(action(serviceTransport(account,async()=>{calls++;return redirected})),failure)
  assert.equal(calls,1)
  assert.ok(redirected.destroyed)
  await assert.rejects(action(serviceTransport(account,async()=>{throw Error(root+account.token)})),failure)
 }
})

test('stream propagates request cancellation and closing response stops the upstream read',async()=>{
 const controller=new AbortController()
 const svc=serviceTransport(account,async(url,{signal})=>new Promise((resolve,reject)=>{
  signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true})
 }))
 const pending=svc.stream(req(null,'GET',controller.signal),track)
 controller.abort()
 await assert.rejects(pending,failure)
 const r=reply(200,'audio/mpeg','abcdefgh')
 const res=await serviceTransport(account,async()=>r).stream(req(),track)
 await res.body.cancel()
 assert.ok(r.destroyed)
})
