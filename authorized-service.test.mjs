import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,existsSync,writeFileSync,readFileSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {once} from 'node:events'
import {get} from 'node:http'
import {Readable} from 'node:stream'
import {randomBytes} from 'node:crypto'
import {build} from 'esbuild'
import {collection} from './collection.mjs'
import {createPanel} from './panel.mjs'
import {createService} from './examples/authorized-service/server.mjs'
import {validateCatalogue,authorizedService} from './authorized-service.mjs'

const track={id:'demo',title:'静音示例',artist:'测试',album:'测试集',duration:1,format:'wav',size:16044,
 links:[{source:'tx',sourceId:'demo-mid'}]}
const root='https://music.example.org/home'
const service={root,token:randomBytes(20).toString('hex')}

test('only allowlisted catalogue metadata is indexed, and file/link keys are unique',()=>{
 const validate=(...tracks)=>validateCatalogue({tracks})
 assert.deepEqual(validate({...track,url:'https://unused.invalid/',auth:'unused',headers:{}}),[track])
 assert.deepEqual(validate(),[])
 for(const patch of [{id:'../demo'},{id:1},{id:'x'.repeat(101)},{title:'\0'},{title:''},{artist:'  '},{title:'a'.repeat(257)},
  {size:0},{size:'9'},{format:'mp4'},{format:'constructor'},{duration:0},{duration:1.1},{year:0},{bitRate:-1},
  {links:[{source:'tx',sourceId:'foo/bar'}]},{links:[{source:'foo',sourceId:'a'}]},{links:Array(11).fill(track.links[0])}]){
  assert.throws(()=>validate({...track,...patch}),/CATALOG_INVALID/)
 }
 assert.throws(()=>validate(track,track),/CATALOG_INVALID/)
 assert.throws(()=>validate(track,{...track,id:'demo2'}),/CATALOG_INVALID/)
 assert.throws(()=>validateCatalogue({tracks:Array(5001)}),/CATALOG_INVALID/)
 assert.throws(()=>validateCatalogue({}),/CATALOG_INVALID/)
})

test('later disconnect invalidates pending refresh and a failed save never replaces the active index',async()=>{
 let defer,fail=false,removed=0,stored=0
 const open=async()=>{
  if(defer)await new Promise(resolve=>defer=resolve)
  return Object.assign(Readable.from([Buffer.from('{"tracks":[]}')]),{statusCode:200,headers:{'content-type':'application/json'}})
 }
 const ctl=authorizedService({open,remove(){removed++},persist(){if(fail)throw Error('fail');stored++}})
 await ctl.manage('connectService',service)
 assert.equal(ctl.summary.count,0)
 fail=true
 await assert.rejects(ctl.manage('connectService',{...service,root:'https://other.example.org/'}),/fail/)
 assert.equal(ctl.summary.root,root+'/')
 fail=false
 defer=true
 const refresh=ctl.manage('refreshService')
 await ctl.manage('disconnectService')
 defer()
 await assert.rejects(refresh,/SUPERSEDED/)
 assert.equal(ctl.summary,null)
 assert.deepEqual([stored,removed],[1,1])
})

test('real local reference server + isolated settings + Subsonic search, playlists, linkage and seek',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-auth-service-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const manifestPath=join(dir,'manifest.json'),tokenPath=join(dir,'token'),file=join(dir,'authorized-service.json')
 const audio=Buffer.alloc(track.size)
 audio.write('RIFF');audio.writeUInt32LE(audio.length-8,4);audio.write('WAVEfmt ',8);audio.writeUInt32LE(16,16)
 audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22);audio.writeUInt32LE(8000,24);audio.writeUInt32LE(16000,28)
 audio.writeUInt16LE(2,32);audio.writeUInt16LE(16,34);audio.write('data',36);audio.writeUInt32LE(audio.length-44,40)
 writeFileSync(join(dir,'demo.wav'),audio)
 writeFileSync(manifestPath,JSON.stringify({tracks:[track]}))
 writeFileSync(tokenPath,service.token,{mode:0o600})
 const server=createService({audioDir:dir,manifestPath,tokenPath})
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 t.after(()=>{server.closeAllConnections();server.close()})
 const log=[]
 let invalid=false,offline=false
 // Only this test rewires the exact fixture host to a local HTTP server.
 const open=(url,{headers,method,signal})=>{
  assert(url.startsWith(root+'/v1/tracks'))
  if(offline)throw Error('fixture unavailable')
  const path=url.slice(root.length)
  log.push([method,path,headers.Range])
  if(invalid&&path.endsWith('/stream'))throw Error('broken stream')
  return new Promise((resolve,reject)=>get({hostname:'127.0.0.1',port:server.address().port,path,headers,method,signal},resolve).on('error',reject))
 }
 const pass=randomBytes(18).toString('hex'),localLibrary={tracks:()=>[]}
 const opts={dataDir:pathToFileURL(dir+'/'),pass,open,localLibrary,publicTrack:()=>null}
 const collections=collection(':memory:',{recommendations:true})
 t.after(()=>collections.close())
 const linked={source:'tx',sourceId:'demo-mid',title:'歌单中的另一标题',artist:'歌手'}
 collections.importLists([{name:'导入',tracks:[linked,{...linked,source:'kw'}]}])
 let searches=0
 const env={panel:createPanel(opts),MUSIC_PASS:pass,collections,localLibrary,providerSearch:async()=>{searches++;return [linked]}}
 const settings=async(action,fields={},status=200)=>{
  const request=new Request('http://localhost/api/sources',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({action,password:pass,...fields})})
  const result=await env.panel.handle(request)
  const value=await result.json()
  assert.equal(result.status,status,value.message)
  assert(!JSON.stringify(value).includes(service.token))
  return value
 }
 const built=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
 const worker=(await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'))).default
 const request=(action,params,headers={},method='GET')=>{
  const p=new URLSearchParams({u:'lx',p:pass,f:'json',...params})
  return worker.fetch(new Request('http://localhost/rest/'+action+'.view'+(method==='POST'?'':'?'+p),
   {method,headers,body:method==='POST'?p:undefined}),env)
 }
 const api=async(action,params={})=>{
  const value=await (await request(action,params)).text()
  assert(!value.includes(service.token)&&!value.includes('music.example.org')&&!value.includes('demo-mid'))
  return JSON.parse(value)['subsonic-response']
 }
 await settings('connectService',{service,password:'wrong'},401)
 assert.equal(log.length,0)
 await settings('testService',{service:{root,token:'wrong'}},400)
 log.length=0
 const check=await settings('testService',{service})
 assert.match(check.message,/第一首/)
 assert.equal((await settings('read')).service,null)
 assert(!existsSync(file))
 assert.deepEqual(log,[['GET','/v1/tracks',undefined],['HEAD','/v1/tracks/demo/stream',undefined],['GET','/v1/tracks/demo/stream','bytes=0-4095']])
 const summary=(await settings('connectService',{service})).service
 assert.equal(summary.count,1)
 assert.equal(statSync(file).mode&0o777,0o600)
 const saved=readFileSync(file)
 invalid=true
 await settings('refreshService',{},400)
 assert.deepEqual(readFileSync(file),saved)
 invalid=false
 await settings('connectService',{service:{root,token:'wrong'}},400)
 assert.deepEqual((await settings('read')).service,summary)
 const hit=(await api('search3',{query:'授权曲库'})).searchResult3.song
 assert.equal(hit.length,1)
 const {id}=hit[0]
 assert.match(id,/^svc-/)
 assert.match(hit[0].title,/静音示例 〔授权曲库〕/)
 assert.equal((await api('search2',{query:'授权 静音'})).searchResult2.song[0].id,id)
 assert.equal((await api('search',{any:'授权曲库：静音'})).searchResult.match[0].id,id)
 assert.equal((await api('search3',{query:'授权 未命中'})).searchResult3.song.length,0)
 assert.equal(searches,0)
 assert((await api('search3',{query:'静音'})).searchResult3.song.some(row=>row.id===id))
 assert.equal(searches,1)
 const imported=(await api('getPlaylists')).playlists.playlist.find(row=>row.name==='导入')
 const [match,unmatched]=(await api('getPlaylist',{id:imported.id})).playlist.entry
 assert.match(match.title,/授权曲库/)
 assert.match(unmatched.title,/仅记录/)
 assert.equal((await api('stream',{id:unmatched.id})).error.code,70)
 const script='lx.send("inited",{sources:{tx:{type:"music",actions:["musicUrl"],qualitys:["128k"]}}});lx.on("request",()=>{throw Error()})'
 const config={mode:'lx',providers:['tx'],script}
 await settings('save',{config})
 for(const key of [id,match.id]){
  for(const method of ['GET','POST']){
   const r=await request('stream',{id:key},{Range:'bytes=32-83'},method)
   assert.equal(r.status,206)
   assert.equal(r.headers.get('content-range'),'bytes 32-83/16044')
   assert.deepEqual(Buffer.from(await r.arrayBuffer()),audio.subarray(32,84))
  }
  const head=await request('stream',{id:key},{},'HEAD')
  assert.equal(head.status,200)
  assert.equal(head.body,null)
  assert.equal(head.headers.get('content-length'),String(audio.length))
  assert.deepEqual(Buffer.from(await (await request('download',{id:key})).arrayBuffer()),audio)
 }
 const calls=log.length
 assert.equal((await request('stream',{id},{Range:'bytes=17000-'})).status,416)
 assert.equal((await api('stream',{id:'svc-unknown'})).error.code,70)
 assert.equal((await api('stream',{id,p:'no'})).error.code,40)
 assert.equal(log.length,calls)
 await api('star',{id})
 const list=(await api('createPlaylist',{name:'授权测试',songId:id})).playlist
 assert.equal(list.entry[0].id,id)
 assert((await api('getPlaylist',{id:'auto-daily'})).playlist.entry.some(row=>row.id===id||row.id===match.id))
 env.panel=createPanel(opts)
 assert.deepEqual((await settings('read')).service,summary)
 assert.equal((await api('getStarred2')).starred2.song[0].id,id)
 assert.equal((await settings('refreshService')).service.count,1)
 offline=true
 assert.equal((await request('stream',{id})).status,502)
 await settings('refreshService',{},400)
 offline=false
 await settings('disconnectService')
 assert(!existsSync(file))
 assert.deepEqual((await settings('read')).config,config)
 assert.equal((await api('search3',{query:'授权曲库'})).searchResult3.song.length,0)
 assert.equal((await api('stream',{id})).error.code,70)
 assert.match((await api('getPlaylist',{id:list.id})).playlist.entry[0].title,/不可用/)
 await settings('connectService',{service})
 assert.equal((await api('getStarred2')).starred2.song[0].id,id)
 assert.equal((await api('getPlaylist',{id:list.id})).playlist.entry[0].title,hit[0].title)
})
