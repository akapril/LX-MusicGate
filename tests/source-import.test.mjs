import test from 'node:test'
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import https from 'node:https'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import {importScript,openHttps} from '../src/lx/source-import.mjs'

const host='source.example.org'
const base='https://'+host+'/source.js'
const sample='const { on, send } = globalThis.lx; throw Error("must not run")'
const ipv4={address:'8.8.8.8',family:4}
const ipv6={address:'2606:4700:4700::1111',family:6}
const failed={message:'SOURCE_IMPORT_FAILED'}
const httpsFailed={message:'HTTPS_REQUEST_FAILED'}

function fake(t){
 const env={addresses:[ipv4],status:200,chunks:[Buffer.from(sample)],headers:{'content-type':'text/javascript; charset=UTF-8'}}
 env.resolve=t.mock.method(dns,'lookup',async()=>env.addresses)
 env.request=t.mock.method(https,'request',(url,options,receive)=>{
  const request=new EventEmitter()
  request.end=body=>{
   const result=Readable.from(env.chunks)
   result.headers=env.headers
   result.statusCode=env.status
   env.last={url,options,body,result}
   queueMicrotask(()=>receive(result))
  }
  return request
 })
 return env
}

test('accepts a signed JS path, preserves UTF-8, queries, TLS host and never executes code',async t=>{
 const env=fake(t)
 env.addresses=[ipv6,ipv4]
 const input=base+'?v=4&x=%E6%96%87'
 for(const type of ['text/plain; charset="utf8"','TEXT/JAVASCRIPT','application/javascript','application/x-javascript','text/ecmascript']){
  env.headers['content-type']=type
  const text='// 示例\n'+sample
  const buf=Buffer.from(text)
  env.chunks=[buf.subarray(0,4),buf.subarray(4)]
  assert.equal(await importScript(input),text)
 }
 assert.equal(env.request.mock.callCount(),5)
 assert.deepEqual(env.resolve.mock.calls[0].arguments,[host,{all:true}])
 const {url,options}=env.last
 assert.equal(url.href,input)
 assert.equal(options.agent,false)
 assert.equal(options.autoSelectFamily,false)
 assert(options.rejectUnauthorized)
 assert.equal(options.method,'GET')
 assert.deepEqual(Object.keys(options.headers).sort(),['accept','accept-encoding'])
 assert.equal(options.headers['accept-encoding'],'identity')
 // Emulate DNS rebinding after the initial validation.
 env.addresses=[{address:'127.0.0.1',family:4}]
 options.lookup(host,{},(...args)=>assert.deepEqual(args,[null,ipv4.address,4]))
 options.lookup(host,{all:true},(...args)=>assert.deepEqual(args,[null,[ipv4]]))
 options.lookup('other.example.org',{},err=>assert.ok(err))
 assert.equal(env.resolve.mock.callCount(),5)
})

test('extensionless JS endpoints require explicit text MIME and LX markup',async t=>{
 const env=fake(t)
 const url='https://'+host+'/api/latest?version=2'
 assert.equal(await importScript(url),sample)
 env.headers={'content-type':'text/plain'}
 assert.equal(await importScript(url),sample)
 env.headers={'content-type':'application/octet-stream'}
 await assert.rejects(importScript(url),failed)
 env.headers={}
 await assert.rejects(importScript(url),failed)
 env.headers={'content-type':'application/javascript'}
 env.chunks=[Buffer.from('const unrelated = 123')]
 await assert.rejects(importScript(url),failed)
})

test('invalid input, URL credentials, private literals, mapped IPv6 and reserved space cause no DNS or HTTPS request',async t=>{
 const env=fake(t)
 for(const value of [null,{},['x'],new URL(base),'http://'+host+'/a.js','https://@'+host+'/a.js',
   'https://user:p4ss@'+host+'/a.js','https://'+host+':8080/x.js','file:///tmp/x.js',
   base+'#x',base+'\r\n',base+'?v='+'x'.repeat(4096),'https://'+host+'/x.mp3?q=.js','https://'+host+'/x%2Eflac?format=js',
   ...['localhost','other.localhost','machine.local','intranet','computer.lan','127.1','2130706433',
    '0x7f000001','0177.0.0.1','0.0.0.0','10.1.1.1','100.64.0.1','100.127.255.254','169.254.169.254',
    '172.31.0.1','192.168.0.1','192.0.2.1','198.18.0.1','198.19.255.254','198.51.100.1','203.0.113.9',
    '224.0.0.1','240.0.0.0','255.255.255.255','[::]','[::1]','[::ffff:127.0.0.1]','[::ffff:8.8.8.8]',
    '[64:ff9b::a00:1]','[fd00::1]','[fe80::a]','[ff02::1]','[2001::1]','[2001:db8::1]',
    '[2002::1]','[3fff::1]','[2::1]','[20::1]','[200::1]'].map(h=>'https://'+h+'/test.js')]){
   await assert.rejects(importScript(value),failed)
 }
 assert.equal(env.resolve.mock.callCount(),0)
 assert.equal(env.request.mock.callCount(),0)
})

test('empty, mixed public/private, fake-IP or invalid DNS answers are refused without making requests',async t=>{
 const env=fake(t)
 for(const answers of [[],[ipv4,{address:'198.18.1.5',family:4}],[ipv4,{address:'::1',family:6}],
  [{address:'100.100.100.100',family:4}],[{address:'8.8.8.8',family:6}],[{address:'not-an-ip',family:4}]]){
  env.addresses=answers
  await assert.rejects(importScript(base),failed)
 }
 assert.equal(env.request.mock.callCount(),0)
 env.addresses=[ipv6]
 assert.equal(await importScript(base),sample)
 assert.equal(env.last.options.family,6)
})

test('reject redirects, HTTP errors, unexpected content, invalid UTF-8 and oversized response bodies',async t=>{
 const env=fake(t)
 for(const status of [301,302,303,307,308,204,206,404,500]){
  env.status=status
  await assert.rejects(importScript(base),failed)
  assert(env.last.result.destroyed)
 }
 env.status=200
 for(const headers of [{},{'content-type':'audio/mpeg'},{'content-type':'application/json'},
  {'content-type':'text/html'},{'content-type':'text/plain; charset=gbk'},
  {'content-type':'text/plain','content-encoding':'gzip'},
  {'content-type':'application/javascript','content-length':'262145'}]){
  env.headers=headers
  await assert.rejects(importScript(base),failed)
  assert(env.last.result.destroyed)
  assert.equal(env.last.result.readableDidRead,false)
 }
 env.headers={'content-type':'text/plain'}
 for(const body of [Buffer.of(0xff,0xca),Buffer.from('lx.\0'),Buffer.from('bad'),Buffer.from('<html>lx</html>')]){
  env.chunks=[body]
  await assert.rejects(importScript(base),failed)
 }
 env.chunks=[Buffer.from('lx.'),Buffer.alloc(262144-3,32)]
 assert.equal((await importScript(base)).length,262144)
 env.chunks.push(Buffer.from('x'))
 await assert.rejects(importScript(base),failed)
})

test('WebDAV gets one pinned peer and explicit caller headers, never follows redirects or sends cookies',async t=>{
 const env=fake(t)
 const url=new URL('https://'+host+':443/files/')
 const headers=new Headers({depth:'1',authorization:'Basic dummy','Content-Type':'application/xml'})
 const body='<propfind/>'
 env.status=207
 const res=await openHttps(url,{method:'PROPFIND',headers,body})
 assert.equal(res.statusCode,207)
 assert.equal(env.last.options.headers.authorization,'Basic dummy')
 assert.equal(env.last.body,body)
 res.destroy()
 env.status=302
 await assert.rejects(openHttps(url,{headers}),httpsFailed)
 assert(env.last.result.destroyed)
 for(const key of ['Host','Cookie','Proxy-Authorization','Connection','Transfer-Encoding','Upgrade','Content-Length']){
  await assert.rejects(openHttps(url,{headers:{[key]:'invalid'}}),httpsFailed)
 }
 await assert.rejects(openHttps(url,{method:'DELETE'}),httpsFailed)
 await assert.rejects(openHttps(url,{method:'GET',body}),httpsFailed)
 assert.equal(env.request.mock.callCount(),2)
})

test('abort and failed DNS do not leak error details or issue a late request',async t=>{
 const env=fake(t)
 const controller=new AbortController()
 let finish
 env.addresses=new Promise(resolve=>{finish=resolve})
 const pending=openHttps(base,{signal:controller.signal})
 controller.abort(Error('private error detail'))
 await assert.rejects(pending,httpsFailed)
 finish([ipv4])
 await new Promise(resolve=>setImmediate(resolve))
 env.resolve.mock.mockImplementation(async()=>{throw Error('private DNS message')})
 await assert.rejects(importScript(base),failed)
 assert.equal(env.request.mock.callCount(),0)
})
test('script import retries one socket reset, resolving and checking the host again',async t=>{
 const env=fake(t)
 env.request.mock.mockImplementationOnce(()=>{
  const request=new EventEmitter()
  request.end=()=>queueMicrotask(()=>request.emit('error',Object.assign(Error(),{code:'ECONNRESET'})))
  return request
 })
 assert.equal(await importScript(base),sample)
 assert.equal(env.request.mock.callCount(),2)
 assert.equal(env.resolve.mock.callCount(),2)
})

test('manual media error handling cannot relax redirects for imports, indexes or PROPFIND',async t=>{
 const env=fake(t)
 env.status=302
 env.headers.location='https://objects.example.org/file?signature=offline-only'
 const media={allowMediaRedirect:true,headers:{Authorization:'Basic dummy',Accept:'audio/mpeg'}}
 for(const [path,opts] of [
  ['index.json',media],['source.js',media],['file.mp3',{...media,method:'PROPFIND'}],
  ['file.mp3',{...media,headers:{Accept:'audio/mpeg'}}],['file.mp3',{...media,headers:{Authorization:'Basic dummy',Accept:'application/json'}}],
  ['file.mp3',{...media,allowMediaRedirect:false}]
 ]){
  await assert.rejects(openHttps('https://'+host+'/'+path,opts),httpsFailed)
  assert(env.last.result.destroyed)
 }
 await assert.rejects(importScript(base),failed)
 assert.equal(env.request.mock.callCount(),7)
})

test('integrated WebDAV media path checks both hosts, pins DNS, strips credentials and rejects rebinding to private targets',async t=>{
 const {connectedLibrary}=await import('../src/library/connected-library.mjs')
 const env=fake(t)
 const library='https://files.example.org/music/'
 const object='https://objects.example.org/file?signature=offline-only'
 const dav=connectedLibrary({root:library,username:'unit',password:'{{SECRET_rs2ucnem}}'})
 const id=await dav.forSong(null).approveUrl(library+'track.mp3')
 const client=new Request('https://player.example.org/stream',{headers:{Range:'bytes=0-3'}})
 env.status=302
 env.headers={location:object,'set-cookie':'private'}
 env.resolve.mock.mockImplementation(name=>name==='files.example.org'?[ipv4]:[ipv6,{address:'10.0.0.1',family:4}])
 assert.equal(await dav.stream(client,id),null)
 assert.equal(env.request.mock.callCount(),1)
 assert.equal(env.resolve.mock.callCount(),2)
 env.resolve.mock.mockImplementation(name=>name==='files.example.org'?[ipv4]:[ipv6])
 // A second redirect with otherwise valid addresses is not followed.
 assert.equal(await dav.stream(client,id),null)
 assert.equal(env.request.mock.callCount(),3)
 const [url,opts]=env.request.mock.calls[2].arguments
 assert.equal(url.href,object)
 assert.equal(opts.headers.range,'bytes=0-3')
 assert.deepEqual(Object.keys(opts.headers).sort(),['accept','accept-encoding','range'])
 assert.equal(opts.agent,false)
 assert.equal(opts.rejectUnauthorized,true)
 assert.equal(opts.family,6)
 opts.lookup('objects.example.org',{},(...args)=>assert.deepEqual(args,[null,ipv6.address,6]))
 assert.equal(env.resolve.mock.callCount(),4)
})

test('an anonymous audio HEAD may expose one Location only to its caller, never follow it or relax imports',async t=>{
 const env=fake(t)
 env.status=302
 env.headers={location:'https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg'}
 const options={method:'HEAD',headers:{Accept:'audio/ogg,application/ogg'},inspectAudioLocation:true}
 const media=await openHttps('https://'+host+'/media',options)
 assert.equal(media.statusCode,302)
 assert.equal(env.request.mock.callCount(),1)
 media.destroy()
 for(const opt of [{method:'GET'},{headers:{Accept:'application/json'}},{headers:{...options.headers,Authorization:'Basic test'}},{inspectAudioLocation:false}]){
  await assert.rejects(openHttps('https://'+host+'/media',{...options,...opt}),httpsFailed)
 }
})
