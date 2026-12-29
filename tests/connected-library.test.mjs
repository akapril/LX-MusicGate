import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {Readable} from 'node:stream'
import {connectedLibrary} from '../src/library/connected-library.mjs'

const root='https://music.example.org/Files/'
const account={root,username:'unit',password:'test-only'}
export const result=(code,type,bytes,meta={})=>Object.assign(Readable.from([Buffer.from(bytes)]),{statusCode:code,
 headers:{'content-type':type,'content-length':String(Buffer.byteLength(bytes)),...meta}})
const xml='<d:multistatus xmlns:d="DAV:"><d:response><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>'
test('library access is restricted to an authenticated WebDAV directory, index and media',async()=>{
 const calls=[]
 const open=async(url,opts)=>{
  calls.push([url,opts.method])
  assert.equal(opts.headers.Authorization,'Basic '+Buffer.from('unit:test-only').toString('base64'))
  assert(!opts.headers.Cookie)
  if(url===root){assert.equal(opts.headers.Depth,'0');return result(207,'text/xml',xml)}
  if(url===root+'index.json')return result(200,'application/json',JSON.stringify({url:root+'a.flac'}),{'set-cookie':'test-only'})
  if(url===root+'a.flac'){
   assert.equal(opts.headers.Range,'bytes=0-3')
   return result(206,'audio/flac','fLaC',{'content-range':'bytes 0-3/64','set-cookie':'test-only'})
  }
  assert.fail()
 }
 const lib=connectedLibrary(account,open)
 assert.deepEqual(await lib.connect(),account)
 assert.deepEqual(lib.summary,{root})
 const bridge=lib.forSong(null)
 const index=await bridge.request(root+'index.json',{headers:{Cookie:'ignored'}})
 assert.equal(index.headers['set-cookie'],undefined)
 const id=await bridge.approveUrl(index.body.url)
 assert.match(id,/^dav-/)
 assert(!JSON.stringify(id).includes(root))
 const req=new Request('http://localhost/',{headers:{Range:'bytes=0-3'}})
 const audio=await lib.stream(req,id)
 assert.equal(audio.status,206)
 assert.equal(audio.headers.get('Content-Range'),'bytes 0-3/64')
 assert.equal(audio.headers.get('set-cookie'),null)
 assert.equal(await audio.text(),'fLaC')
 assert.deepEqual(calls,[[root,'PROPFIND'],[root+'index.json','GET'],[root+'a.flac','GET']])
 assert.equal(await connectedLibrary(null,open).stream(req,id),null)
})
test('no leaking credentials, off-root URLs, query strings, writes, or arbitrary network content',async()=>{
 const lib=connectedLibrary(account,async()=>assert.fail('unexpected network request'))
 const {request,approveUrl}=lib.forSong('local-abc')
 for(const url of [root+'../a.mp3',root+'sub/../../a.mp3',root+'%2e%2e/a.mp3',root+'%252e%252e/a.mp3',root+'s%2ftrack.mp3',
   'https://music.example.org/FilesMore/a.mp3','https://else.example.org/a.mp3',root+'a.mp3?key=123',root+'index.json',root+'secrets.txt',
   'https://music.example.org@other.example.org/Files/a.mp3','https://library.invalid/audio/local-other'])await assert.rejects(approveUrl(url))
 for(const [url,method] of [[root+'a.mp3','GET'],[root+'a.json','PUT'],[root+'q.txt','HEAD'],['http://test.invalid/','GET']])await assert.rejects(request(url,{method}))
 const local=await request('https://library.invalid/tracks/local-abc')
 assert.equal(await approveUrl(local.body.url),'local-abc')
 await assert.rejects(connectedLibrary(account,async()=>result(200,'text/plain','invalid')).connect())
 await assert.rejects(connectedLibrary(account,async()=>result(207,'application/xml','<no/>')).connect())
})

const temporary='https://storage.example.org/download/object?signature=offline-only'
const requestFor=(method='GET',range)=>new Request('https://bridge.example.org/rest/stream',{
 method,headers:{Cookie:'do-not-forward',Authorization:'Basic client','X-Custom':'private',
  Referer:'https://client.example.org/',...(range?{Range:range}:{})}
})
const move=(status=302,location=temporary)=>result(status,'text/html','ignored redirect body',
 {location,'set-cookie':'session=private','x-storage-header':'do-not-forward'})

test('temporary WebDAV redirects stream only one hop and strip credentials even on the same origin',async()=>{
 for(const [code,method,range,target] of [
  [302,'GET','bytes=16-19',temporary],[303,'HEAD',null,temporary],[307,'GET',null,root+'same?signature=offline-only']
 ]){
  const first=move(code,target)
  const calls=[]
  const lib=connectedLibrary(account,async(url,opts)=>{
   calls.push([url,opts])
   if(url===root)return result(207,'text/xml',xml)
   if(url===root+'test.mp3')return first
   if(url===target)return result(range?206:200,'application/octet-stream','test',{
    'content-range':'bytes 16-19/64','set-cookie':'private',location:target,'content-location':target,
    'content-disposition':'attachment; filename="'+target+'"'})
   throw Error('unexpected third step')
  })
  await lib.connect()
  const {approveUrl}=lib.forSong(null)
  await assert.rejects(approveUrl(target))
  const id=await approveUrl(root+'test.mp3')
  const played=await lib.stream(requestFor(method,range),id)
  assert.equal(played?.status,range?206:200)
  assert.equal(calls.length,3)
  assert.equal(calls[1][1].method,method)
  assert.equal(calls[1][1].headers.Authorization,'Basic '+Buffer.from('unit:test-only').toString('base64'))
  assert.equal(calls[1][1].allowMediaRedirect,true)
  const [destination,opts]=calls[2]
  assert.equal(destination,target)
  assert.equal(opts.method,method)
  assert.equal(opts.signal,calls[1][1].signal)
  assert(!opts.allowMediaRedirect)
  assert.deepEqual(opts.headers,{Accept:'audio/*,application/ogg,application/octet-stream',...(range?{Range:range}:{})})
  assert.equal(first.destroyed,true)
  assert.equal(first.readableDidRead,false)
  assert.equal(played.headers.get('content-type'),'audio/mpeg')
  assert.equal(played.headers.get('content-range'),range?'bytes 16-19/64':null)
  assert(!/signature|private-cookie|storage\.example|test-only/.test(JSON.stringify([id,lib.summary,...played.headers])))
  assert.equal(played.headers.get('set-cookie'),null)
  assert.equal(played.headers.get('location'),null)
  assert.equal(await played.text(),method==='HEAD'?'':'test')
 }
})

test('script HEAD media checks can see size and type but no temporary URLs, cookies, or secrets',async()=>{
 const calls=[]
 const lib=connectedLibrary(account,async(url,opts)=>{
  calls.push([url,opts])
  if(url===root+'test.mp3')return move(303)
  return result(200,'audio/mpeg','',{'content-length':'1234','content-location':temporary,'set-cookie':'secret'})
 })
 const bridge=lib.forSong(null)
 const head=await bridge.request(root+'test.mp3',{method:'HEAD',headers:{Cookie:'none',Authorization:'none',Range:'bytes=0-10'}})
 assert.deepEqual(head,{statusCode:200,headers:{'content-length':'1234','content-type':'audio/mpeg'},body:''})
 assert.deepEqual(calls[1][1].headers,{Accept:'audio/mpeg'})
 assert.equal(calls[1][1].method,'HEAD')
 await assert.rejects(bridge.request(temporary,{method:'HEAD'}))
 await assert.rejects(bridge.approveUrl(temporary))
 assert.equal(calls.length,2)
})

test('no redirects on PROPFIND, metadata, private IPs, unsafe schemes, permanent redirects or multiple Locations',async()=>{
 const calls=[]
 let next
 const lib=connectedLibrary(account,async(url,opts)=>{calls.push([url,opts]);return next})
 const bridge=lib.forSong(null)
 const id=await bridge.approveUrl(root+'song.flac')
 next=move()
 await assert.rejects(lib.connect())
 assert.equal(calls.length,1)
 assert(!calls[0][1].allowMediaRedirect)
 for(const method of ['GET','HEAD']){
  next=move()
  const before=calls.length
  await assert.rejects(bridge.request(root+'index.json',{method}))
  assert.equal(calls.length,before+1)
  assert(!calls.at(-1)[1].allowMediaRedirect)
 }
 for(next of [move(301),move(308),move(304),move(302,'http://storage.example.org/object'),
  move(307,'https://user:pass@storage.example.org/object'),move(302,'https://storage.example.org:8443/'),
  move(302,'https://127.1/object'),move(302,'https://198.18.0.2/file'),move(302,'https://[::ffff:127.0.0.1]/object'),
  move(302,'https://10.0.0.1/file'),move(302,'https://169.254.169.254/metadata'),move(302,'//example.org/x'),
  move(307,['https://one.example.org/','https://two.example.org/']),move(302,''),Object.assign(move(),{headersDistinct:{location:[temporary,temporary]}})]){
  const before=calls.length
  assert.equal(await lib.stream(requestFor(),id),null)
  assert.equal(calls.length,before+1)
  assert(next.destroyed)
 }
})

test('second redirect and redirected HTML error are rejected by playback and script checks',async()=>{
 for(const final of [()=>move(302),()=>move(307),()=>result(200,'text/html','oops')]){
  let count=0
  const lib=connectedLibrary(account,async(url)=>{
   count++
   return url===temporary?final():move()
  })
  const bridge=lib.forSong(null)
  const id=await bridge.approveUrl(root+'a.ogg')
  assert.equal(await lib.stream(requestFor(),id),null)
  await assert.rejects(bridge.request(root+'a.ogg',{method:'HEAD'}),err=>!err.message.includes('signature'))
  assert.equal(count,4)
 }
})
