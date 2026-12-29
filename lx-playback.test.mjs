import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {Readable} from 'node:stream'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,readFileSync,statSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {createPanel} from './panel.mjs'
import {collection} from './collection.mjs'
import {resolveAggregate} from './lx-redirect.mjs'

const path=process.env.LX_AGGREGATE_FIXTURE
const script=path?readFileSync(path,'utf8'):''
const opts={skip:!path&&'LX_AGGREGATE_FIXTURE is an external, locally installed script'}
const url='https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg'
const real={artist:'Frank C. Stanley',title:'Auld Lang Syne',duration:140}
const links=[{source:'kw',sourceId:'325730424'},{source:'tx',sourceId:'000VxYYB1oVrEu'},{source:'kg',sourceId:'309587967',refs:{hash:'9E7515FC96D55D6D3AC582C9291433F1'}}]
const out=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
const {default:worker,publicTrack,streamPublic}=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))
async function fixture(t,rest={}){
 const pass=randomBytes(16).toString('hex'),dir=mkdtempSync(join(tmpdir(),'lx-playback-'))
 const db=collection(':memory:',{recommendations:true}),local=[],requested=[],queries=[],hits=[],played=[]
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 const localLibrary={tracks:()=>local,stream:async(req,id)=>{
   played.push(id);return new Response(req.method==='HEAD'?null:'ID3',{status:req.headers.has('range')?206:200,headers:{'content-type':'audio/mpeg'}})
 }}
 const params={pass,localLibrary,collections:db,dataDir:pathToFileURL(dir+'/'),publicTrack,streamPublic,
  open:async(value,options)=>{requested.push(options.method);throw Error('offline')},...rest}
 const env={MUSIC_PASS:pass,collections:db,localLibrary}
 const restart=()=>{
  env.panel=createPanel(params)
  env.providerSearch=env.panel.search(async(q,sources)=>{queries.push(q);return hits.filter(h=>sources.includes(h.source))})
 }
 restart()
 const send=(action,data={})=>env.panel.handle(new Request('http://localhost/api/sources',{method:'POST',
  headers:{'content-type':'application/json'},body:JSON.stringify({action,password:pass,...data})}))
 const settings=async(...args)=>(await send(...args)).json()
 const call=(a,p={},method='GET',headers={})=>worker.fetch(new Request('http://localhost/rest/'+a+'.view?'+new URLSearchParams({u:'lx',p:pass,f:'json',...p}),{method,headers}),env)
 const api=async(...args)=>(await(await call(...args)).json())['subsonic-response']
 const search=async query=>(await api('search3',{query,songCount:100})).searchResult3.song
 const config={providers:['kw','tx','kg'],mode:'lx',script,quality:'auto'}
 assert((await settings('save',{config})).ok)
 assert((await settings('setLXRedirect',{enabled:true})).ok)
 const match=enabled=>settings('setLXMatch',{enabled})
 return {env,dir,restart,send,settings,match,api,call,search,local,hits,played,queries,requested,config}
}
for(const link of links)test(link.source+' aggregate must perform an independent lookup on the reviewed catalog ID',opts,async()=>{
 const calls=[]
 const open=async(value,opts)=>{
  const u=new URL(value)
  if(opts.method==='HEAD'){
   assert.equal(value,url)
   return Object.assign(Readable.from([]),{statusCode:200,headers:{'content-type':'audio/ogg','content-length':'1943425'}})
  }
  calls.push(u.searchParams.get('songmid')||u.searchParams.get('mid'))
  assert.equal(u.protocol,'https:')
  assert.equal(u.searchParams.has('apikey'),false)
  const body=JSON.stringify({code:200,url})
  return Object.assign(Readable.from([Buffer.from(body)]),{statusCode:200,headers:{'content-type':'application/json'}})
 }
 const value=await resolveAggregate(script,{...link,...real},open)
 assert.equal(value?.location,url)
 assert.deepEqual(calls,[link.sourceId])
 for(const changed of [{duration:169},{sourceId:'unknown'},{artist:'Another version'},...(link.source==='kg'?[{refs:{hash:'A'.repeat(32)}}]:[])]){
  assert.equal(await resolveAggregate(script,{...link,...real,...changed},open),null)
 }
 assert.equal(calls.length,1)
})
test('the matching preference is authenticated, independent and survives restart',opts,async t=>{
 const {match,settings,restart,config,dir,send}=await fixture(t)
 assert.equal((await settings('read')).lxMatch,false)
 assert.equal((await send('setLXMatch',{enabled:true,password:'wrong'})).status,401)
 assert.equal((await send('setLXMatch',{enabled:'yes'})).status,400)
 assert.equal((await match(true)).lxMatch,true)
 assert.equal(statSync(join(dir,'lx-match.json')).mode&0o777,0o600)
 restart()
 const saved=await settings('read')
 assert(saved.lxMatch&&saved.lxRedirect&&!saved.publicRedirect)
 assert.deepEqual(saved.config,config)
 await match(false)
 restart()
 assert(!(await settings('read')).lxMatch)
})
test('search, favorites and playlists point to the same reviewed track on resolver failure; diagnostics stay truthful',opts,async t=>{
 const x=await fixture(t)
 await x.match(true)
 const songs=await x.search('可播放 友谊地久天长')
 const entries=songs.filter(s=>s.id.startsWith('lx-'))
 assert.equal(entries.length,3)
 assert.equal(new Set(entries.map(s=>s.id)).size,3)
 assert.equal(x.requested.length,0)
 for(const item of entries){
  assert.match(item.title,/公版/)
  assert.equal(item.duration,142)
  const r=await x.call('stream',{id:item.id},'GET',{Range:'bytes=0-5'})
  assert.equal(r.status,302)
  assert.equal(r.headers.get('location'),url)
  assert.equal(r.headers.get('x-lx-source'),'public-match')
  assert.equal(r.body,null)
 }
 assert.equal((await x.settings('testLXRedirect')).ready,false)
 assert.equal(x.played.length,0)
 const id=entries[0].id
 assert.equal((await x.api('star',{id})).status,'ok')
 const list=(await x.api('createPlaylist',{name:'test',songId:id})).playlist
 x.restart()
 assert.equal((await x.api('getStarred2')).starred2.song[0].id,id)
 assert.equal((await x.api('getPlaylist',{id:list.id})).playlist.entry[0].id,id)
 assert.equal((await x.call('stream',{id},'HEAD')).headers.get('x-lx-source'),'public-match')
 assert.equal((await x.api('stream',{id,p:'wrong'})).error.code,40)
 await x.match(false)
 assert(!(await x.call('stream',{id})).headers.has('location'))
})
test('unique local files play under the saved source, conflicting IDs and missing files stay record-only',opts,async t=>{
 const x=await fixture(t)
 await x.match(true)
 for(const source of ['kw','tx','kg'])x.hits.push({source,sourceId:'912',title:'Private',artist:'Solo',duration:50})
 x.hits.push({source:'tx',sourceId:'unknown',title:'No Audio',artist:'Other',duration:30})
 x.local.push({id:'local-solo',title:'Private',artist:'Solo',album:'Album',albumId:'a',artistId:'r',duration:50,suffix:'mp3',size:222,contentType:'audio/mpeg'})
 const rows=(await x.search('Private')).filter(s=>s.id.startsWith('lx-'))
 assert.equal(rows.length,4)
 for(const item of rows.filter(s=>s.title.startsWith('Private'))){
  assert.match(item.title,/本地/)
  assert.equal(item.size,222)
  const r=await x.call('stream',{id:item.id},'GET',{Range:'bytes=0-2'})
  assert.equal(r.status,206)
  assert.equal(await r.text(),'ID3')
 }
 assert.equal(x.played.length,3)
 assert.equal(x.requested.length,0)
 assert.match(rows.find(s=>s.title.startsWith('No Audio')).title,/仅记录/)
 assert.equal((await x.search('可播放 Private')).filter(s=>s.id.startsWith('lx-')).length,3)
 assert.equal(x.queries.at(-1),'Private')
 x.local.push({...x.local[0],id:'local-other'})
 assert.equal((await x.search('可播放 Private')).filter(s=>s.id.startsWith('lx-')).length,0)
 assert.equal((await x.api('stream',{id:rows[0].id})).error.code,70)
})
test('platform selection, conflicting edition and disabled provider are respected',opts,async t=>{
 const x=await fixture(t)
 await x.match(true)
 const songs=await x.search('酷狗 友谊地久天长')
 assert.equal(songs.length,1)
 assert.match(songs[0].title,/酷狗.*公版/)
 x.hits.push({...real,...links[0],duration:169})
 const conflict=await x.search('酷我 友谊地久天长')
 assert.equal(conflict.length,1)
 assert.match(conflict[0].title,/仅记录/)
 assert.equal((await x.api('stream',{id:conflict[0].id})).error.code,70)
 assert.equal(x.requested.length,0)
 const change=await x.settings('save',{config:{...x.config,providers:['tx']}})
 assert(change.ok,change.message)
 assert.equal((await x.search('酷狗 友谊地久天长')).length,0)
})

test('only a verified terminal redirect can reach the player, with a fresh anonymous HEAD',opts,async()=>{
 let destination=url
 const requests=[]
 const open=async(address,options)=>{
  if(options.method==='GET'){
   const body=JSON.stringify({code:200,url})
   return Object.assign(Readable.from([Buffer.from(body)]),{statusCode:200,headers:{'content-type':'application/json'}})
  }
  requests.push(address)
  assert.equal(options.method,'HEAD')
  assert.deepEqual(Object.keys(options.headers),['Accept'])
  if(options.inspectAudioLocation)return Object.assign(Readable.from([]),{statusCode:302,headers:{location:destination}})
  return Object.assign(Readable.from([]),{statusCode:200,headers:{'content-type':'audio/ogg','content-length':'1943425'}})
 }
 const result=await resolveAggregate(script,{...links[0],...real},open)
 assert.equal(result.status,'unverified')
 assert.equal(requests.length,1)
 assert.equal(result.reason,'redirect')
 destination='https://127.0.0.1/test.ogg'
 const denied=await resolveAggregate(script,{...links[0],...real},open)
 assert.equal(denied.status,'unverified')
 assert.equal(requests.length,2)
})
test('lookup cache is separated by source, and a late result is discarded after disabling the source',opts,async t=>{
 let release
 const requested=[]
 const x=await fixture(t,{open:async(address,options)=>{
  if(options.method==='HEAD')return Object.assign(Readable.from([]),{statusCode:200,headers:{'content-type':'audio/ogg','content-length':'1943425'}})
  const u=new URL(address)
  const source=u.searchParams.get('source')||'tx'
  requested.push(source)
  if(source==='kg')await new Promise(done=>{release=done})
  const body=JSON.stringify({code:200,url})
  return Object.assign(Readable.from([Buffer.from(body)]),{statusCode:200,headers:{'content-type':'application/json'}})
 }})
 const lookup=i=>x.env.panel.lxDirect({...links[i],...real})
 const results=await Promise.all([lookup(0),lookup(0),lookup(1)])
 assert(results.every(r=>r.status==='ready'))
 assert.deepEqual(requested.slice().sort(),['kw','tx'])
 const job=lookup(2)
 for(let i=0;i<100&&!release;i++)await new Promise(done=>setTimeout(done,15))
 assert(release)
 await x.settings('setLXRedirect',{enabled:false})
 release()
 assert.equal((await job)?.id,null)
})

test('a verified catalog match stays visible even when the external result limit is reached',opts,async t=>{
 const x=await fixture(t)
 await x.match(true)
 for(let i=0;i<59;i++)x.hits.push({...real,source:'kw',sourceId:String(100+i),duration:169})
 x.hits.push({...real,...links[0]})
 const songs=await x.search('可播放 Auld Lang Syne')
 const catalog=songs.filter(s=>s.id.startsWith('lx-'))
 assert.equal(catalog.length,3)
 assert(catalog.every(s=>s.title.includes('在线公版')))
})
