import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {loadWorker} from '../scripts/load-worker.mjs'
import {collection} from '../src/library/collection.mjs'
import {daily} from '../src/library/discovery.mjs'

const node=(await loadWorker()).default
const id='auto-daily',day='2026-12-28T16:00:00.000Z'
const row=(n,username='')=>({id:'lx-'+username+n,source:'kw',sourceId:String(n),title:'Test '+username+n,
 artist:'Artist '+(n%7),album:'Album',duration:90,refs:{rid:String(n)},coverUrl:'https://cdn.example.org/'+n+'.jpg'})
const local=n=>({...row(n),id:'local-'+n,coverArt:'local-'+n,suffix:'mp3'})
const pool=()=>Array.from({length:72},(_,i)=>row(i+1))
function clock(t){
 let now=Date.parse('2026-12-29T15:59:30Z')
 t.mock.method(Date,'now',()=>now)
 return ()=>now+=30000
}
function client(fetch){
 const request=(action,params={},u='lx')=>fetch(new Request('https://test.example/rest/'+action+'.view?'+
  new URLSearchParams({f:'json',u,p:'fixture',...params})))
 const api=async(...args)=>(await (await request(...args)).json())['subsonic-response']
 const detail=async u=>(await api('getPlaylist',{id},u)).playlist
 const summary=async u=>(await api('getPlaylists',{},u)).playlists.playlist.find(p=>p.id===id)
 return {api,detail,summary,request}
}
async function readOnly(api,id='auto-daily'){
 for(const action of ['createPlaylist','updatePlaylist','deletePlaylist']){
  const r=await api(action,{id,playlistId:id,name:'overwrite'})
  assert.equal(r.error?.code,50,action)
 }
}

test('per-account selection reserves space for favorites, ratings and listening history in a large catalog',()=>{
 const tracks=Array.from({length:1200},(_,i)=>({...local(i),artist:'Artist '+i}))
 tracks[5].userRating=5
 tracks[40].playCount=15
 const stars=new Map([[tracks[74].id,day]])
 const pick=(user,rows=tracks)=>daily(rows,stars,user,day).map(r=>r.id)
 const a=pick('a')
 assert.equal(a.length,30)
 for(const i of [5,40,74])assert.ok(a.includes(tracks[i].id),'personal track '+i)
 assert.deepEqual(pick('a',[...tracks].reverse()),a)
 assert.notDeepEqual(pick('b'),a)
})

test('Node daily pool is available without a chart refresh, stable on restart and actionable after rotation',async t=>{
 const nextDay=clock(t)
 const dir=mkdtempSync(join(tmpdir(),'lx-daily-node-'))
 let tracks=pool(),reads=0
 const open=username=>collection(join(dir,username+'.db'),{recommendations:true,username})
 const dbs={lx:open('lx'),guest:open('guest')}
 t.after(()=>{for(const db of Object.values(dbs))db.close();rmSync(dir,{recursive:true,force:true})})
 const panel={display:{includeChartsInPlaylists:false,enabledCharts:[]},lxStreamEnabled:true,
  binding:()=>track=>({onlinePlayable:track.source==='kw',coverArt:track.id,pending:true}),
  lxCharts:()=>assert.fail('must not query charts'),lxCachedCharts:()=>[],
  discoveryPool:()=>{reads++;return {tracks}},lxStreamPlay:async(_req,tr)=>tr?new Response(tr.id):null,
  lxCover:async tr=>new Response(tr.id)}
 const env={users:{lx:'fixture',guest:'fixture'},collectionsFor:u=>dbs[u],hideDemoTracks:true,panel}
 const {api,summary,detail,request}=client(req=>node.fetch(req,env))
 assert.equal((await summary()).songCount,30)
 const a=await detail()
 assert.equal(a.owner,'lx')
 assert.equal(a.public,false)
 assert.equal(a.changed,day)
 assert.equal(a.duration,2700)
 assert.equal(a.coverArt,a.entry[0].id)
 assert.equal(new Set(a.entry.map(s=>s.id)).size,30)
 assert.notDeepEqual((await detail('guest')).entry,a.entry)
 assert.equal(reads,2)
 await readOnly(api)
 const first=a.entry[0].id
 assert.equal((await api('scrobble',{id:first})).status,'ok')
 tracks=[row(222)]
 dbs.lx.close()
 dbs.lx=open('lx')
 assert.equal(await (await request('stream',{id:first})).text(),first)
 assert.equal(await (await request('getCoverArt',{id})).text(),first)
 assert.equal((await api('getSong',{id:first})).song.id,first)
 assert.deepEqual((await detail()).entry.map(s=>s.id),a.entry.map(s=>s.id))
 assert.equal(dbs.lx.playlistCount(),0)
 assert.equal(dbs.lx.adapterTracks().length,0)
 nextDay()
 assert.deepEqual((await detail()).entry.map(s=>s.id),['lx-222'])
})

test('Node does not cache an empty pool, excludes unavailable tracks and uses the local cover',async t=>{
 const db=collection(':memory:',{recommendations:true})
 t.after(()=>db.close())
 const files=[]
 const env={users:{lx:'fixture'},collections:db,hideDemoTracks:true,localLibrary:{
  tracks:()=>files,extra:async(action,_p,id)=>action==='getCoverArt'&&id==='local-1'?new Response('local'):null}}
 const {summary,detail,request}=client(req=>node.fetch(req,env))
 db.importLists([{name:'offline',tracks:[row(2)]}])
 assert.equal(await summary(),undefined)
 files.push(local(1))
 assert.equal(await (await request('getCoverArt',{id})).text(),'local')
 assert.deepEqual((await detail()).entry.map(s=>s.id),['local-1'])
})

async function cloudFixture(t){
 const db=new DatabaseSync(':memory:')
 db.exec(readFileSync('cloud-schema.sql','utf8'))
 t.after(()=>db.close())
 const calls=[]
 const DB={
  prepare(sql){
   const statement=db.prepare(sql)
   function bind(...args){
    const exec=method=>{calls.push(sql);return statement[method](...args)}
    return {bind,first:async()=>exec('get'),all:async()=>({results:exec('all')}),run:async()=>exec('run')}
   }
   return bind()
  },
  batch:statements=>Promise.all(statements.map(s=>s.run()))
 }
 const script='lx.on("request",async()=>"https://cdn.example.org/music.mp3")'
 db.prepare("INSERT INTO lx_scripts(id,script,profile,updatedAt) VALUES('active',?,?,'today')").run(script,JSON.stringify({sources:{kw:['128k']}}))
 const start=async()=>{
  const worker=(await loadWorker('src/cloud/cloud-music-worker.js')).default
  const env={DB:{...DB},MUSIC_PASS:'fixture',USERS_JSON:'{"guest":"fixture"}'}
  return client(req=>worker.fetch(req,env))
 }
 return {db,calls,start,...await start()}
}
test('Cloud reuses per-account D1 snapshots, respects private copies and supports playback after chart rotation',async t=>{
 const nextDay=clock(t)
 const {db,start,calls,summary,api,detail}=await cloudFixture(t)
 db.exec('DROP TABLE IF EXISTS user_daily') // existing installation
 const chart=db.prepare("INSERT INTO charts(id,name,comment,source,updated,tracks,refreshedAt) VALUES('chart-kw-hot','new','','kw',?,?,'')")
 chart.run(day,JSON.stringify([row(1),row(2),{...row(12),source:'tx'},{...row(2),id:'lx-duplicate'}]))
 db.prepare("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,duration,added) VALUES('lx','lx-1','kw','1','Mine','Me',90,?)").run(day)
 db.prepare("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,duration,added) VALUES('lx','lx-9','kw','9','Personal','Me',90,?)").run(day)
 const [a,b]=await Promise.all([detail(),summary()])
 assert.equal(a.songCount,3)
 assert.equal(a.duration,270)
 assert.equal(b.coverArt,a.entry[0].id)
 assert.equal(b.changed,day)
 assert.equal(a.entry.find(s=>s.id==='lx-1').title,'Mine')
 assert.equal(a.entry.some(s=>s.id==='lx-12'),false)
 const guest=await detail('guest')
 assert.equal(guest.songCount,2)
 assert.equal(guest.entry.find(s=>s.id==='lx-1').title,'Test 1')
 await readOnly(api)
 assert.equal(db.prepare('SELECT count(*) n FROM user_playlists').get().n,0)
 db.exec('DELETE FROM charts')
 const cold=await start()
 calls.length=0
 const later=await cold.detail('guest')
 assert.deepEqual(later.entry.map(s=>s.id),guest.entry.map(s=>s.id))
 assert.ok(!calls.some(q=>q.includes('FROM user_stats')&&!q.includes('id IN')))
 const first=later.entry[0].id
 assert.equal((await cold.request('stream',{id:first},'guest')).status,302)
 t.mock.method(globalThis,'fetch',async raw=>new Response(new URL(raw).pathname,{headers:{'content-type':'image/png'}}))
 assert.equal(await (await cold.request('getCoverArt',{id},'guest')).text(),'/'+first.slice(3)+'.jpg')
 nextDay()
 assert.equal(await cold.summary('guest'),undefined)
})
test('Cloud draws from the discovery pool for new users and freezes ranking through the Shanghai day',async t=>{
 const nextDay=clock(t)
 const {db,summary,detail,api}=await cloudFixture(t)
 db.prepare("INSERT INTO lx_scripts(id,script,profile,updatedAt) VALUES('pool_meta','{}',?,'')").run(JSON.stringify({updatedAt:day}))
 const insert=db.prepare("INSERT INTO meta_tracks(id,source,sourceId,title,artist,album,duration,refs,updatedAt) VALUES(?,'kw',?,?,?,?,?,?,1)")
 for(const x of pool())insert.run(x.id,x.sourceId,x.title,x.artist,x.album,x.duration,JSON.stringify({...x.refs,_pool:day}))
 assert.equal((await summary()).songCount,30)
 const ids=async u=>(await detail(u)).entry.map(s=>s.id)
 const a=await ids('lx')
 const guest=await ids('guest')
 assert.notDeepEqual(a,guest)
 const [other,rated]=pool().filter(r=>!a.includes(r.id)).map(r=>r.id)
 assert.equal((await api('setRating',{id:rated,rating:6})).error.code,10)
 assert.equal((await api('setRating',{id:'lx-missing',rating:5})).error.code,70)
 assert.equal((await api('setRating',{id:rated,rating:5})).status,'ok')
 assert.equal((await api('getSong',{id:rated})).song.userRating,5)
 assert.equal((await api('getSong',{id:rated},'guest')).song.userRating,undefined)
 await api('star',{id:other})
 await api('scrobble',{id:other})
 assert.deepEqual(await ids('lx'),a)
 nextDay()
 const fresh=await ids('lx')
 assert.notDeepEqual(fresh,a)
 assert.ok(fresh.includes(other))
 assert.equal((await detail('lx')).entry.find(s=>s.id===rated)?.userRating,5)
 assert.equal((await api('setRating',{id:rated,rating:0})).status,'ok')
 assert.equal((await api('getSong',{id:rated})).song.userRating,undefined)
})

const roamingId='auto-roaming'
test('Node roaming uses one pool read for both mixes, survives restarts and rotates independently',async t=>{
 let now=Date.parse('2026-12-29T11:59:59Z')
 t.mock.method(Date,'now',()=>now)
 const dir=mkdtempSync(join(tmpdir(),'lx-roaming-node-'))
 const open=()=>collection(join(dir,'lx.db'),{recommendations:true})
 let db=open(),tracks=pool(),reads=0
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 const panel={display:{includeChartsInPlaylists:false,enabledCharts:[]},lxStreamEnabled:true,
  binding:()=>track=>({onlinePlayable:true,coverArt:track.id,pending:true}),
  discoveryPool:()=>{reads++;return {tracks}},lxStreamPlay:async(_req,tr)=>tr?new Response(tr.id):null,
  lxCover:async tr=>new Response(tr.id)}
 const {api,request}=client(req=>node.fetch(req,{users:{lx:'fixture'},collections:db,hideDemoTracks:true,panel}))
 const lists=async()=>(await api('getPlaylists')).playlists.playlist
 const detail=async()=>(await api('getPlaylist',{id:roamingId})).playlist
 const [daily,roaming]=await lists()
 assert.equal(roaming?.name,'私人漫游')
 assert.equal(roaming.id,roamingId)
 assert.equal(roaming.changed,'2026-12-29T10:00:00.000Z')
 assert.equal(roaming.public,false)
 assert.equal(roaming.owner,'lx')
 assert.equal(roaming.songCount,30)
 assert.equal(roaming.duration,2700)
 assert.equal(roaming.entry,undefined)
 const first=await detail()
 const ids=first.entry.map(t=>t.id)
 assert.equal(roaming.coverArt,ids[0])
 await readOnly(api,roamingId)
 tracks=[]
 db.close()
 db=open()
 assert.deepEqual(await detail(),first)
 assert.equal(await (await request('stream',{id:ids[0]})).text(),ids[0])
 assert.equal(await (await request('getCoverArt',{id:roamingId})).text(),ids[0])
 assert.equal(reads,1)
 assert.equal((await api('star',{id:ids[0]})).status,'ok')
 assert.equal((await detail()).entry[0].starred!=null,true)
 tracks=pool()
 now+=1000
 const [same,next]=await lists()
 assert.deepEqual(same,daily)
 assert.equal(next.changed,'2026-12-29T12:00:00.000Z')
 assert.ok((await detail()).entry.every(s=>!ids.includes(s.id)))
 tracks=[row(1000)]
 now+=7200000
 const [old,fresh]=await lists()
 assert.deepEqual(old,daily)
 assert.equal(fresh.songCount,2)
 assert.equal(reads,3)
})

test('Cloud shares cold reads, persists private roaming across Worker restarts and rotates without changing daily',async t=>{
 let now=Date.parse('2026-12-29T11:59:59Z')
 t.mock.method(Date,'now',()=>now)
 const {db,calls,api,start}=await cloudFixture(t)
 db.exec('DROP TABLE IF EXISTS user_roaming')
 const tracks=pool()
 db.prepare("INSERT INTO charts(id,name,comment,source,updated,tracks,refreshedAt) VALUES('chart-kw-hot','new','','kw',?,?,'')")
  .run(day,JSON.stringify(tracks))
 db.prepare("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,duration,added) VALUES('lx','lx-1','kw','1','Private','Me',90,?)").run(day)
 db.prepare("INSERT INTO user_stats(username,id,plays,lastMs,rating) VALUES('lx','lx-1',4,?,5)").run(now)
 const read=async(api,u='lx')=>(await api('getPlaylist',{id:roamingId},u)).playlist
 const lists=(await api('getPlaylists')).playlists.playlist
 const summary=lists.find(p=>p.id===roamingId)
 assert.equal(summary?.name,'私人漫游')
 assert.equal(summary.songCount,30)
 assert.equal(summary.public,false)
 assert.equal(summary.changed,'2026-12-29T10:00:00.000Z')
 const reads=()=>calls.filter(sql=>sql.includes('FROM user_stats')&&!sql.includes('id IN')).length
 assert.equal(reads(),1)
 assert.equal(calls.filter(q=>q.includes('FROM user_tracks WHERE username=?')&&!q.includes(' AND ')).length,1)
 assert.equal(calls.filter(q=>q.includes('INSERT OR IGNORE INTO meta_tracks')).length,1)
 calls.length=0
 const a=await read(api)
 assert.equal(a.owner,'lx')
 assert.equal(a.coverArt,summary.coverArt)
 assert.ok(a.entry.every(s=>s.id!=='lx-1'))
 assert.equal(reads(),0)
 assert.ok(!calls.some(q=>q.includes('FROM user_stars')&&!q.includes('id IN')))
 assert.equal(calls.filter(q=>q.includes('FROM user_tracks')).length,1)
 const guest=await read(api,'guest')
 assert.equal(guest.owner,'guest')
 assert.ok(guest.entry.every(s=>s.title!=='Private'))
 assert.notDeepEqual(guest.entry.map(s=>s.id),a.entry.map(s=>s.id))
 await readOnly(api,roamingId)
 const daily=(await api('getPlaylist',{id})).playlist
 const ids=a.entry.map(s=>s.id)
 now+=1000
 const b=await read(api)
 assert.equal(b.changed,'2026-12-29T12:00:00.000Z')
 assert.ok(b.entry.every(s=>!ids.includes(s.id)&&s.id!=='lx-1'))
 assert.deepEqual((await api('getPlaylist',{id})).playlist,daily)
 db.exec('DELETE FROM charts')
 const cold=await start()
 calls.length=0
 assert.deepEqual(await read(cold.api),b)
 assert.equal(reads(),0)
 assert.equal((await cold.request('stream',{id:b.coverArt})).status,302)
 t.mock.method(globalThis,'fetch',async raw=>new Response(new URL(raw).pathname,{headers:{'content-type':'image/png'}}))
 assert.equal(await (await cold.request('getCoverArt',{id:roamingId})).text(),'/'+b.coverArt.slice(3)+'.jpg')
 assert.equal((await cold.api('star',{id:b.coverArt})).status,'ok')
 assert.ok((await read(cold.api)).entry[0].starred)
})
