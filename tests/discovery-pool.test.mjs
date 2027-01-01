import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {loadWorker} from '../scripts/load-worker.mjs'
import {collection} from '../src/library/collection.mjs'
import {fetchPool,mergePool,poolDue,poolDay} from '../src/providers/discovery-pool.js'

const track={id:'lx-'+'1'.repeat(32),source:'kg',sourceId:'1',title:'歌',artist:'甲',album:'专辑',duration:100,refs:{},coverUrl:null}
test('pool prefers native IDs by source and caps distinct tracks',()=>{
 const rows=[{...track,id:'wy',source:'wy',title:' 歌 '},track,{...track,title:'别名'}]
 assert.deepEqual(mergePool(rows),[track])
 assert.equal(mergePool([...rows,{...track,source:'tx'},{...track,source:'kw'}])[0].source,'kw')
 assert.equal(mergePool(Array.from({length:5100},(_,i)=>({...track,id:String(i),title:String(i)}))).length,5000)
})
const kgResponse=()=>Response.json({data:{info:Array.from({length:101},(_,i)=>({hash:'a'.repeat(32),audio_id:i+1,filename:'甲 - 歌'+i,album_name:'专辑'}))}})
test('failed sources are isolated and core and duplicate ranks skipped',async()=>{
 let calls=0
 const tracks=await fetchPool({request:async url=>{
  if(url.includes('/rank/list'))return Response.json({data:{info:[8888,99,99].map(rankid=>({rankid}))}})
  if(url.includes('/rank/song')){calls++;return kgResponse()}
  throw Error('timeout')
 }})
 assert.equal(calls,1)
 assert.equal(tracks.length,100)
})
function client(worker,env){
 return async action=>(await (await worker.fetch(new Request('https://example.org/rest/'+action+'&u=lx&p=test&f=json'),env,{})).json())['subsonic-response']
}
async function checkCatalog(get,count){
 const album=(await get('getAlbumList2?type=alphabeticalByName')).albumList2.album[0]
 assert.equal(album.name,'专辑')
 const artist=(await get('getArtists?')).artists.index[0].artist[0]
 assert.equal(artist.name,'甲')
 assert.equal((await get('getArtist?id='+artist.id)).artist.album[0].id,album.id)
 const song=(await get('getAlbum?id='+album.id)).album.song[0]
 assert.equal((await get('getSong?id='+song.id)).song.id,song.id)
 assert.equal((await get('getIndexes?')).indexes.index[0].artist[0].name,'甲')
 assert.equal((await get('search3?query=')).searchResult3.song[0].id,song.id)
 assert.equal((await get('getScanStatus?')).scanStatus.count,count)
}
test('Node exposes pool to discovery and empty search, not playlists or remote search',async()=>{
 let reads=0
 const remoteTrack={...track,id:'lx-'+'2'.repeat(32),sourceId:'2',title:'远端'}
 const panel={binding:()=>false,lxStreamEnabled:true,lxCachedCharts:()=>[{id:'chart-a',name:'榜',tracks:[]}],
  discoveryPool:()=>{reads++;return {tracks:[track]}},findPoolTrack:id=>id===track.id?track:null}
 const get=client((await loadWorker()).default,{MUSIC_PASS:'test',collections:collection(':memory:',{recommendations:false}),panel,hideDemoTracks:true,providerSearch:async q=>q==='远端'?[remoteTrack]:[]})
 assert.equal((await get('getPlaylists?')).playlists.playlist.length,1)
 assert.equal(reads,0)
 await checkCatalog(get,1)
 const afterEmpty=reads
 assert.deepEqual((await get('search3?query=远端')).searchResult3.song.map(s=>s.title),['远端'])
 assert.equal(reads,afterEmpty)
 assert.deepEqual((await get('search3?query=本地 歌')).searchResult3.song,[])
 assert.equal(reads,afterEmpty)
})
test('D1 pool stays separate from scripts and playlists, Cron throttles for 24h',async t=>{
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const batches=[]
 let scans=0,calls=0
 const DB={
  prepare(query){
   if(query.includes('LIMIT 2500'))scans++
   const stmt=sql.prepare(query)
   function bound(...args){
    return {query,bind:bound,first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>stmt.run(...args)}
   }
   return bound()
  },
  batch(stmts){
   if(stmts.some(stmt=>stmt.query.includes('meta_tracks')))batches.push(stmts.length)
   return Promise.all(stmts.map(s=>s.run()))
  }
 }
 const worker=(await loadWorker('src/cloud/cloud-music-worker.js')).default,env={DB,MUSIC_PASS:'test'}
 const api=async(action,p='test')=>worker.fetch(new Request('https://example.org/api/sources',{method:'POST',body:JSON.stringify({action,u:'lx',p})}),env,{})
 t.mock.method(globalThis,'fetch',async url=>{
  if(url.includes('/rank/list')){calls++;return Response.json({data:{info:[{rankid:99}]}})}
  if(url.includes('rankid=99'))return kgResponse()
  throw Error('offline')
 })
 assert.equal((await api('refreshPool','wrong')).status,401)
 assert.equal((await api('poolStatus','wrong')).status,401)
 const meta=await (await api('refreshPool')).json()
 assert.equal(meta.count,100)
 assert.equal((await (await api('poolStatus')).json()).count,100)
 assert.deepEqual(batches,[40,40,20])
 assert.equal((await (await api('listAudit')).json()).entries[0].action,'refreshPool')
 const state=await (await api('read')).json()
 assert.equal(state.config,null)
 assert.equal(state.pool.count,100)
 assert.equal(sql.prepare("SELECT script FROM lx_scripts WHERE id='pool_meta'").get().script,'{}')
 const get=client(worker,env)
 assert.equal((await get('getPlaylists?')).playlists.playlist.length,0)
 assert.equal(scans,0)
 await checkCatalog(get,100)
 assert.equal(scans,1)
 sql.prepare("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,album,duration,refs,added) VALUES('lx',?,?,?,?,?,?,?,?,?)")
  .run('lx-'+'9'.repeat(32),'kw','9','已保存','乙','专',120,'{}','2026-12-31T00:00:00.000Z')
 assert.equal((await get('getScanStatus?')).scanStatus.count,101)
 assert.equal((await get('search3?query=&songCount=500')).searchResult3.song.length,101)
 let pending
 const cron=async()=>{await worker.scheduled({},env,{waitUntil:p=>{pending=p}});await pending}
 await cron()
 assert.equal(calls,1)
 assert.equal(poolDue(meta,Date.parse(meta.updatedAt)+poolDay),true)
 sql.exec("UPDATE lx_scripts SET profile='{}' WHERE id='pool_meta'")
 await cron()
 assert.equal(calls,2)
})

test('Node writes a private snapshot and keeps it after an offline refresh',async t=>{
 const {mkdtempSync,statSync,rmSync}=await import('node:fs')
 const {pathToFileURL}=await import('node:url')
 const {createPanel}=await import('../src/settings/panel.mjs')
 const dir=mkdtempSync('/tmp/lx-pool-test-')
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const options={dataDir:pathToFileURL(dir+'/'),pass:'test',localLibrary:{tracks:()=>[]}}
 let offline=false
 t.mock.method(globalThis,'fetch',async url=>{
  if(offline)throw Error('offline')
  const {pathname,searchParams}=new URL(url)
  if(pathname==='/api/toplist')return Response.json({list:[{id:3778678},{id:123}]})
  if(pathname==='/api/playlist/list')return Response.json({playlists:[{id:456},{id:789}]})
  if(pathname==='/api/v6/playlist/detail'){
   const id=searchParams.get('id')
   return Response.json({code:200,playlist:{tracks:[{id,name:'歌曲'+id,ar:[{name:'甲'}]}]}})
  }
  throw Error('offline')
 })
 const panel=createPanel(options)
 const result=await panel.refreshPool()
 assert.equal(result.count,3)
 assert.equal(statSync(dir+'/discovery-pool.json').mode&0o777,0o600)
 offline=true
 const restored=createPanel(options)
 const [row]=restored.discoveryPool().tracks
 assert.equal(restored.findPoolTrack(row.id).source,'wy')
 assert.equal((await restored.refreshPool()).ok,false)
 assert.deepEqual(restored.poolStatus(),{count:3,updatedAt:result.updatedAt})
})
