import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {build} from 'esbuild'
import {mkdtempSync,rmSync,statSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {collection} from './collection.mjs'
import {createPanel} from './panel.mjs'

const url='https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg'
const id='redirect-1910'
const out=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
const {default:worker,publicTrack,streamPublic}=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))
function fixture(t,overrides={}){
 const dir=mkdtempSync(join(tmpdir(),'direct-redirect-'))
 const pass=randomBytes(16).toString('hex')
 const collections=collection(':memory:',{recommendations:true})
 const localLibrary={tracks:()=>[],stream:async()=>null}
 const params={dataDir:pathToFileURL(dir+'/'),pass,localLibrary,collections,publicTrack,streamPublic,...overrides}
 const searches=[]
 const env={MUSIC_PASS:pass,collections,localLibrary,providerSearch:async q=>{searches.push(q);return []},panel:createPanel(params)}
 t.after(()=>{collections.close();rmSync(dir,{recursive:true,force:true})})
 function call(action,query={},method='GET',headers={}){
  const p=new URLSearchParams({u:'lx',p:pass,f:'json',...query})
  return worker.fetch(new Request('https://local.invalid/rest/'+action+'.view'+(method==='POST'?'':'?'+p),{
   method,headers,body:method==='POST'?p:undefined}),env)
 }
 const api=async(...args)=>(await (await call(...args)).json())['subsonic-response']
 const settings=async(action,data={})=>env.panel.handle(new Request('http://localhost/api/sources',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,password:pass,...data})}))
 return {dir,env,call,api,settings,searches,restart:()=>{env.panel=createPanel(params)}}
}
test('302 trial is searchable without external search and keeps a stable ID on sync',async t=>{
 const {api,searches}=fixture(t)
 for(const query of ['302','３０２','302 直连','直连','友谊地久天长 302']){
  const songs=(await api('search3',{query})).searchResult3.song
  assert.deepEqual(songs.map(s=>s.id),[id])
  assert.match(songs[0].title,/友谊地久天长.*302 直连/)
  assert.equal(songs[0].size,1943425)
  assert.equal(songs[0].suffix,'ogg')
 }
 assert.deepEqual(searches,[])
 assert((await api('search3',{query:'',songCount:100})).searchResult3.song.some(s=>s.id===id))
 assert.equal((await api('getSong',{id})).song.duration,142)
 assert.equal((await api('getSong',{id:'live-1910'})).song.duration,142)
})
test('302 trial GET, HEAD and Range return only a fixed public location after authentication',async t=>{
 const {call,api}=fixture(t)
 const remote=t.mock.method(globalThis,'fetch',async()=>{throw Error('no request expected')})
 for(const method of ['GET','HEAD']){
  const r=await call('stream',{id,location:'https://other.invalid/steal',url:'https://other.invalid',extra:'secret'},method,{Range:'bytes=8000-9000'})
  assert.equal(r.status,302)
  assert.equal(r.body,null)
  assert.equal(r.headers.get('location'),url)
  assert.equal(r.headers.get('referrer-policy'),'no-referrer')
  assert.match(r.headers.get('cache-control'),/no-store/)
  assert.equal(r.headers.get('content-length'),'0')
  assert(!r.headers.has('content-range'))
 }
 assert.equal((await api('stream',{id,p:'wrong'})).error.code,40)
 assert.equal((await api('stream',{id:'redirect-unknown'})).error.code,70)
 assert.equal(remote.mock.callCount(),0)
})
test('redirect preference is authenticated, persisted separately and reversible',async t=>{
 const {call,settings,dir,restart}=fixture(t)
 t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}))
 const read=async()=>await (await settings('read')).json()
 const before=await read()
 assert.equal(before.publicRedirect,false)
 assert.equal((await call('stream',{id:'live-1910'})).headers.get('location'),null)
 assert.equal((await settings('setPublicRedirect',{enabled:true,password:'bad'})).status,401)
 assert.equal((await settings('setPublicRedirect',{enabled:'true'})).status,400)
 assert.equal((await settings('setPublicRedirect',{enabled:true})).status,200)
 assert.equal(statSync(join(dir,'public-redirect.json')).mode&0o777,0o600)
 assert(!existsSync(join(dir,'source-settings.json')))
 restart()
 assert.equal((await read()).publicRedirect,true)
 assert.deepEqual((await read()).config,before.config)
 assert.equal((await call('stream',{id:'live-1910'})).headers.get('location'),url)
 for(const key of [id,'live-1910']){
  assert.equal((await call('stream',{id:key},'POST')).headers.get('location'),null)
  assert.equal((await call('download',{id:key})).headers.get('location'),null)
 }
 for(const key of ['s1','local-nonexistent','svc-unknown','lx-unknown']){
  assert.equal((await call('stream',{id:key})).headers.get('location'),null)
 }
 assert.equal((await settings('setPublicRedirect',{enabled:false})).status,200)
 restart()
 assert.equal((await read()).publicRedirect,false)
 assert.equal((await call('stream',{id})).status,302)
})
test('verified public recordings use validated metadata and reject outside redirects',async t=>{
 const {settings,call}=fixture(t)
 await settings('setPublicRedirect',{enabled:true})
 const address='https://upload.wikimedia.org/wikipedia/commons/c/cd/MeekerBallGame.ogg'
 let target='https://untrusted.invalid/file.ogg'
 const remote=t.mock.method(globalThis,'fetch',async input=>{
  assert.equal(new URL(input).hostname,'commons.wikimedia.org')
  return Response.json({query:{pages:[{title:'File:MeekerBallGame.ogg',imageinfo:[{url:target,mime:'application/ogg',size:2601437,
    duration:129,sha1:'5028fdace9371f22cbdeea5623cdd09f95f20961',extmetadata:{Copyrighted:{value:'False'},LicenseShortName:{value:'Public domain'},DateTimeOriginal:{value:'1908'}}}]}]}})
 })
 const bad=await call('stream',{id:'live'})
 assert.equal(bad.status,502);assert(!bad.headers.has('location'))
 target=address+'?utm_source=example'
 const good=await call('stream',{id:'live'})
 assert.equal(good.status,302)
 assert.equal(good.headers.get('location'),address)
 assert.equal(remote.mock.callCount(),2)
})
test('a reviewed recording selected by an LX playlist or the adapter redirects only on Subsonic stream',async t=>{
 const probes=[]
 const {env,settings,api,call,restart}=fixture(t,{streamPublic:async(req,key)=>{
  assert.equal(key,'live-1910')
  probes.push([req.method,req.headers.get('range')])
  const headers={'Content-Type':'audio/ogg','Content-Length':'1943425'}
  if(req.method==='HEAD')return new Response(null,{headers})
  return new Response(new Uint8Array(4096),{status:206,headers:{...headers,
   'Content-Length':'4096','Content-Range':'bytes 0-4095/1943425'}})
 }})
 t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected network')})
 const script=`lx.send('inited',{sources:{kw:{actions:['musicUrl'],qualitys:['128k']}}})
 lx.on('request',()=> '${url}')`
 const row={title:'Auld Lang Syne',artist:'Frank C. Stanley',duration:140,source:'kw',sourceId:'325730424'}
 env.collections.importLists([{name:'公版',tracks:[row]}])
 await settings('setPublicRedirect',{enabled:true})
 await settings('save',{config:{mode:'lx',script,quality:'128k',providers:['kw']}})
 const list=(await api('getPlaylists')).playlists.playlist.find(x=>x.name==='公版')
 const linked=(await api('getPlaylist',{id:list.id})).playlist.entry[0].id
 assert.equal((await call('stream',{id:linked})).headers.get('location'),url)
 const result=await (await settings('connectAdapter',{script,quality:'128k',fallback:false})).json()
 assert.equal(result.ok,true,result.message)
 assert.equal(result.adapter.count,1)
 assert.deepEqual(probes,[['HEAD',null],['GET','bytes=0-4095']])
 restart()
 const [service]=(await api('search3',{query:'授权曲库'})).searchResult3.song
 assert(service.id.startsWith('svc-'))
 for(const key of [linked,service.id]){
  assert.equal((await call('stream',{id:key})).headers.get('location'),url)
 }
 assert.equal(probes.length,2)
 assert.equal((await call('download',{id:service.id},'HEAD')).status,200)
 assert.equal(probes.length,3)
 await settings('disconnectAdapter')
 assert.equal((await api('stream',{id:service.id})).error.code,70)
 assert.equal((await call('stream',{id:'svc-unknown'})).headers.get('location'),null)
})
