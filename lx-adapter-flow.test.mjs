import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,existsSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'
import {build} from 'esbuild'
import {collection} from './collection.mjs'
import {createPanel} from './panel.mjs'
import {validateCatalogue} from './authorized-service.mjs'

const script=`/* @name Script for the private adapter */
const sources={}
for(const name of ['tx','kw','kg'])sources[name]={type:'music',actions:['musicUrl'],qualitys:['128k','320k']}
lx.send(lx.EVENT_NAMES.inited,{sources})
lx.on(lx.EVENT_NAMES.request,({action,source,info})=>{
 const song=info.musicInfo
 if(action!=='musicUrl'||info.type!=='320k'||song.source!==source||!song.localId)throw Error()
 if(source!=='tx')return 'library://track/'+song.localId
 return new Promise((resolve,reject)=>lx.request('https://library.invalid/tracks/'+song.localId,
  {method:'GET'},(e,r)=>e?reject(e):resolve(r.body.url)))
})`
const unavailable=script.slice(0,script.indexOf('lx.on('))+
 "lx.on(lx.EVENT_NAMES.request,()=> 'https://unconnected.invalid/private-secret.mp3')"
const opts={script,quality:'auto',fallback:false}
const rows=[
 {source:'tx',sourceId:'fixture-mid',title:'静音一'},
 {source:'kw',sourceId:'245',title:'静音二'},
 {source:'kg',sourceId:'465',title:'静音三'},
 {source:'tx',sourceId:'missing',title:'未匹配'}
].map(r=>({...r,artist:'测试歌手',album:'测试专辑',duration:1}))

function silentWav(){
 const bytes=Buffer.alloc(16044)
 bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4)
 bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16)
 bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22)
 bytes.writeUInt32LE(8000,24);bytes.writeUInt32LE(16000,28)
 bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34)
 bytes.write('data',36);bytes.writeUInt32LE(bytes.length-44,40)
 return bytes
}

function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'lx-adapter-flow-'))
 const file=join(dir,'lx-adapter.json')
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const collections=collection(':memory:')
 t.after(()=>collections.close())
 collections.importLists([{name:'导入歌单',tracks:rows}])
 const audio=silentWav()
 const tracks=rows.slice(0,3).map(({title,artist,album,duration},i)=>({
  id:'local-'+String(i+1).repeat(28),title,artist,album,duration,
  albumId:'album-fixture',artistId:'artist-fixture',parent:'album-fixture',type:'music',isDir:false,
  size:audio.length,contentType:'audio/wav',suffix:'wav',bitRate:128,created:'2026-01-01T00:00:00.000Z'
 }))
 const log=[]
 const localLibrary={tracks:()=>tracks,async stream(req,id){
  if(!tracks.some(s=>s.id===id))return null
  const range=req.headers.get('Range')
  log.push({id,range})
  const match=range&&/^bytes=(\d+)-(\d*)$/.exec(range)
  const start=match?Number(match[1]):0,end=match?.[2]?Math.min(audio.length-1,Number(match[2])):audio.length-1
  if(range&&(!match||start>end))return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+audio.length}})
  const headers={'Accept-Ranges':'bytes','Content-Type':'audio/wav','Content-Length':String(end-start+1)}
  if(range)headers['Content-Range']='bytes '+start+'-'+end+'/'+audio.length
  return new Response(req.method==='HEAD'?null:audio.subarray(start,end+1),{status:range?206:200,headers})
 }}
 const pass=randomBytes(20).toString('hex')
 const external=[]
 const options={pass,localLibrary,collections,dataDir:pathToFileURL(dir+'/'),publicTrack:()=>null,
  open:async()=>{external.push('network');throw Error()},streamPublic:()=>{external.push('public');throw Error()}}
 const env={panel:createPanel(options),MUSIC_PASS:pass,collections,localLibrary,
  providerSearch:async()=>{external.push('search');return []}}
 t.after(()=>assert.deepEqual(external,[]))
 function check(value){
  assert(!value.includes(pass)&&!value.includes('private-secret')&&!value.includes(dir)&&!value.includes('Script for the private adapter'))
  if(existsSync(file)){
   const {token}=JSON.parse(readFileSync(file))
   assert(token&&!value.includes(token))
  }
 }
 async function settings(action,fields={},ok=true){
  const response=await env.panel.handle(new Request('http://localhost/api/sources',{method:'POST',
   headers:{'Content-Type':'application/json'},body:JSON.stringify({action,password:pass,...fields})}))
  const text=await response.text()
  check(text)
  const json=JSON.parse(text)
  assert.equal(response.ok,ok,json.message)
  assert.equal(json.ok,ok,json.message)
  return json
 }
 const v1=(token,path='',method='GET',range)=>env.panel.adapterRequest(new Request('https://fixture.invalid/v1/tracks'+path,
  {method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(range?{Range:range}:{})}}))
 return {env,settings,audio,tracks,log,file,v1,check,restart:()=>{env.panel=createPanel(options)}}
}

test('LX adapter serves only authenticated playlist matches through v1 and Subsonic, persists and disconnects',async t=>{
 const {env,settings,audio,tracks,log,file,v1,check,restart}=fixture(t)
 const before=(await settings('read')).config
 await settings('connectAdapter',{...opts,password:'wrong'},false)
 assert(!existsSync(file))
 const tested=await settings('testAdapter',opts)
 assert(tested.message)
 assert(!existsSync(file))
 assert.equal((await settings('read')).adapter,null)
 const summary=(await settings('connectAdapter',opts)).adapter
 assert.equal(summary.count,3)
 assert.equal(summary.fallback,false)
 assert(summary.updated)
 assert.equal(statSync(file).mode&0o777,0o600)
 const {token}=JSON.parse(readFileSync(file))
 assert(typeof token==='string'&&token.length>=32)
 assert.deepEqual((await settings('read')).adapter,summary)
 const response=await v1(token)
 assert.equal(response.status,200)
 assert.match(response.headers.get('content-type'),/application\/json/)
 const payload=await response.text()
 check(payload)
 const catalog=validateCatalogue(JSON.parse(payload))
 assert.equal(catalog.length,3)
 for(const {source,sourceId,title} of rows.slice(0,3)){
  const item=catalog.find(row=>row.links?.some(link=>link.source===source&&link.sourceId===sourceId))
  assert.equal(item.title,title)
  assert.equal(item.format,'wav')
  assert.equal(item.size,audio.length)
 }
 const item=catalog.find(row=>row.title===rows[0].title)
 const path='/'+item.id+'/stream'
 const count=log.length
 for(const credentials of [undefined,'wrong',env.MUSIC_PASS]){
  for(const target of ['',path])assert.equal((await v1(credentials,target)).status,401)
 }
 assert.equal((await v1(token,'/unknown/stream')).status,404)
 assert.equal(log.length,count)
 const head=await v1(token,path,'HEAD')
 assert.equal(head.status,200)
 assert.equal(head.body,null)
 assert.equal(head.headers.get('content-length'),String(audio.length))
 assert.equal(head.headers.get('content-type'),'audio/wav')
 const full=await v1(token,path)
 assert.equal(full.status,200)
 assert.deepEqual(Buffer.from(await full.arrayBuffer()),audio)
 const seek=await v1(token,path,'GET','bytes=18-73')
 assert.equal(seek.status,206)
 assert.equal(seek.headers.get('content-range'),'bytes 18-73/16044')
 assert.deepEqual(Buffer.from(await seek.arrayBuffer()),audio.subarray(18,74))
 assert.equal((await v1(token,path,'GET','bytes=20000-')).status,416)
 const built=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
 const worker=(await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'))).default
 const request=(action,params={},headers={})=>worker.fetch(new Request('http://localhost/rest/'+action+'.view?'+
  new URLSearchParams({u:'lx',p:env.MUSIC_PASS,f:'json',...params}),{headers}),env)
 async function api(action,params){
  const text=await (await request(action,params)).text()
  check(text)
  return JSON.parse(text)['subsonic-response']
 }
 const hits=(await api('search3',{query:'授权曲库'})).searchResult3.song
 assert.equal(hits.length,3)
 const target=hits.find(r=>r.title.includes('静音一'))
 assert(target)
 const list=(await api('getPlaylists')).playlists.playlist.find(x=>x.name==='导入歌单')
 const entries=(await api('getPlaylist',{id:list.id})).playlist.entry
 assert.equal(entries.length,4)
 assert.match(entries[3].title,/仅记录/)
 for(const id of [target.id,entries[0].id]){
  const stream=await request('stream',{id},{Range:'bytes=0-43'})
  assert.equal(stream.status,206)
  assert.equal(log.at(-1).id,tracks[0].id)
  assert.deepEqual(Buffer.from(await stream.arrayBuffer()),audio.subarray(0,44))
 }
 assert.equal((await api('stream',{id:target.id,p:'wrong'})).error.code,40)
 await api('star',{id:target.id})
 restart()
 assert.deepEqual((await settings('read')).adapter,summary)
 assert.equal((await api('getStarred2')).starred2.song[0].id,target.id)
 assert.equal((await v1(token,path,'HEAD')).status,200)
 assert.equal((await settings('disconnectAdapter')).adapter,null)
 assert(!existsSync(file))
 assert(!(await v1(token)).ok)
 assert(!(await v1(token,path)).ok)
 assert.equal((await api('search3',{query:'授权曲库'})).searchResult3.song.length,0)
 assert.equal((await api('stream',{id:target.id})).error.code,70)
 restart()
 assert.deepEqual((await settings('read')).config,before)
 assert.equal((await settings('read')).adapter,null)
})

test('external script results cannot replace a connected snapshot, and local fallback is explicit and unique',async t=>{
 const {settings,file,tracks,v1}=fixture(t)
 const fallback={...opts,script:unavailable,fallback:true}
 tracks.push({...tracks[0],id:'local-'+'9'.repeat(28)})
 const summary=(await settings('connectAdapter',fallback)).adapter
 assert.equal(summary.count,2)
 assert.equal(summary.fallback,true)
 const bytes=readFileSync(file)
 const {token}=JSON.parse(bytes)
 const {tracks:catalog}=await (await v1(token)).json()
 assert.deepEqual(catalog.map(r=>r.title).sort(),['静音二','静音三'].sort())
 await settings('connectAdapter',{...fallback,fallback:false},false)
 assert.deepEqual(readFileSync(file),bytes)
 assert.deepEqual((await settings('read')).adapter,summary)
 assert.equal((await v1(token)).status,200)
})
