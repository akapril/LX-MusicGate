import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {loadWorker} from '../scripts/load-worker.mjs'
import {collection} from '../src/library/collection.mjs'

const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')

function fixture(t){
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const calls=[]
 const DB={
  prepare(query){
   const stmt=sql.prepare(query)
   function bound(...args){
    const execute=method=>{
     calls.push(query)
     return stmt[method](...args)
    }
    return {bind:bound,first:async()=>execute('get'),all:async()=>({results:execute('all')}),run:async()=>execute('run')}
   }
   return bound()
  },
  batch:statements=>Promise.all(statements.map(s=>s.run()))
 }
 const env={DB,MUSIC_PASS:'demo',USERS_JSON:'{"guest":"demo"}'}
 async function api(action,params='',user='lx',method='POST'){
  const query=new URLSearchParams({f:'json',p:'demo',u:user})
  const url='https://example.org/rest/'+action+'.view?'+query
  const init=method==='POST'?{method,body:new URLSearchParams(params)}:{method}
  const resp=await worker.fetch(new Request(method==='POST'?url:url+'&'+params,init),env)
  return (await resp.json())['subsonic-response']
 }
 const seed=sql.prepare("INSERT INTO meta_tracks(id,source,sourceId,title,artist,duration,updatedAt) VALUES(?,'kw',?,?,'Band',180,1)")
 const add=id=>seed.run(id,id,'Song '+id)
 return {api,sql,add,calls}
}

test('Cloud persists the full queue past 50 tracks and preserves duplicate occurrences and private versions',async t=>{
 const {api,sql,add}=fixture(t)
 const ids=Array.from({length:72},(_,i)=>'lx-'+i)
 ids.forEach(add)
 sql.exec("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,added) VALUES('guest','lx-3','kw','3','Private','Band','')")
 ids.push(ids[3])
 const params=new URLSearchParams({currentIndex:'72',position:'456',c:'mobile'})
 for(const id of ids)params.append('id[]',id)
 assert.equal((await api('savePlayQueueByIndex',params)).status,'ok')
 assert.equal(sql.prepare("SELECT count(*) n FROM user_tracks WHERE username='lx'").get().n,72)
 sql.exec('DELETE FROM meta_tracks')
 const {playQueueByIndex:q}=await api('getPlayQueueByIndex')
 assert.deepEqual(q.entry.map(s=>s.id),ids)
 assert.equal(q.currentIndex,72)
 assert.equal(q.position,456)
 assert.equal(q.changedBy,'mobile')
 assert.equal(q.entry[72].title,'Song lx-3')
 assert.equal((await api('getPlayQueue')).playQueue.current,'lx-3')
 assert.deepEqual((await api('getPlayQueue','','guest')).playQueue.entry,[])
 assert.equal((await api('savePlayQueue','id=lx-3&current=lx-3','guest')).status,'ok')
 assert.equal((await api('getPlayQueue','','guest')).playQueue.entry[0].title,'Private')
})

test('Cloud remaps the original index when earlier songs vanish and drops progress if the current one vanishes',async t=>{
 const {api,sql,add}=fixture(t)
 add('B');add('C')
 const insert=sql.prepare("INSERT OR REPLACE INTO user_queue VALUES('lx',?,?,1234,'stamp','client')")
 const restore=async(idx)=>{
  insert.run('["gone","B","B","C"]',idx)
  return (await api('getPlayQueueByIndex')).playQueueByIndex
 }
 let q=await restore(2)
 assert.deepEqual(q.entry.map(s=>s.id),['B','B','C'])
 assert.equal(q.currentIndex,1)
 assert.equal(q.position,1234)
 for(const idx of [0,-1,999]){
  q=await restore(idx)
  assert.equal(q.currentIndex,0)
  assert.equal(q.position,0)
 }
 insert.run('["gone"]',0)
 q=(await api('getPlayQueue')).playQueue
 assert.equal(q.current,undefined)
 assert.equal(q.position,0)
})

for(const platform of ['Node','Cloud'])test(platform+' rejects invalid queue mutations without replacing the previous queue',async t=>{
 const {api,sql,add}=fixture(t)
 add('A')
 sql.exec("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,added) VALUES('guest','other','kw','1','Private','Band','')")
 const coll=collection(':memory:')
 t.after(()=>coll.close())
 const call=platform==='Cloud'?api:(action,params,user,method='POST')=>coll.handle(action,new URLSearchParams(params),[{id:'A',title:'Song'}],method)
 assert.equal((await call('savePlayQueue','id=A&current=A&position=23')).error,undefined)
 for(const bad of ['-1','2','0.5','NaN','9007199254740993']){
  assert.equal((await call('savePlayQueueByIndex','id=A&currentIndex='+bad)).error?.code,10)
 }
 for(const bad of ['-1','1.5','x','9007199254740993']){
  assert.equal((await call('savePlayQueue','id=A&current=A&position='+bad)).error?.code,10)
 }
 assert.equal((await call('savePlayQueue','id=A&current=B')).error?.code,10)
 assert.equal((await call('savePlayQueue','id=A&id=other&current=A')).error?.code,70)
 assert.equal((await call('savePlayQueue','id=A&current=A','lx','HEAD')).error?.code,10)
 assert.equal((await call('getPlayQueue')).playQueue.position,23)
 await call('savePlayQueue','position=23')
 const empty=(await call('getPlayQueueByIndex')).playQueueByIndex
 assert.deepEqual(empty.entry,[])
 assert.equal(empty.position,0)
 assert.equal(empty.currentIndex,undefined)
})

test('large Cloud playlists and queues read and save pages, preserving order, duplicates and personal metadata',async t=>{
 const {api,sql,add,calls}=fixture(t)
 const ids=Array.from({length:600},(_,i)=>'lx-list-'+i)
 ids.forEach(add)
 sql.exec("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,added,duration) VALUES('guest','lx-list-3','kw','3','Private','Band','',33)")
 ids.push(ids[3],ids[0])
 const create=new URLSearchParams({name:'Long list'})
 for(const id of ids)create.append('songId',id)
 const {playlist}=await api('createPlaylist',create,'guest')
 assert.equal(playlist.songCount,602)
 assert.ok(calls.length<=16,'create statements: '+calls.length)
 sql.exec('DELETE FROM meta_tracks')
 const playlistId=playlist.id
 const detail=async()=>(await api('getPlaylist',{id:playlistId},'guest')).playlist
 calls.length=0
 const result=await detail()
 assert.ok(calls.length<=6,'read statements: '+calls.length)
 assert.deepEqual(result.entry.map(r=>r.id),ids)
 assert.equal(result.entry[600].title,'Private')
 // No LX script is configured, so this exercises only the metadata lookup.
 calls.length=0
 await api('stream',{id:ids[3]},'guest')
 assert.equal(calls.some(q=>q.includes('FROM user_tracks')),false,'the opened list should warm playback metadata')
 const summary=(await api('getPlaylists',{},'guest')).playlists.playlist.find(p=>p.id===playlistId)
 assert.equal(summary.duration,result.duration)
 assert.equal(summary.coverArt,ids[0])
 assert.equal(summary.songCount,602)
 const update=new URLSearchParams({playlistId,songIndexToRemove:'0'})
 const more=Array.from({length:320},(_,i)=>'lx-more-'+i)
 more.forEach(id=>{add(id);update.append('songIdToAdd',id)})
 calls.length=0
 assert.equal((await api('updatePlaylist',update,'guest')).status,'ok')
 assert.ok(calls.length<=12,'append statements: '+calls.length)
 const appended=ids.slice(1).concat(more)
 assert.deepEqual((await detail()).entry.map(r=>r.id),appended)
 const save=new URLSearchParams({currentIndex:'101',position:'13579'})
 for(const id of appended)save.append('id',id)
 calls.length=0
 assert.equal((await api('savePlayQueueByIndex',save,'guest')).status,'ok')
 assert.ok(calls.length<=7,'queue save statements: '+calls.length)
 calls.length=0
 const queue=(await api('getPlayQueueByIndex','','guest')).playQueueByIndex
 assert.ok(calls.length<=7,'queue read statements: '+calls.length)
 assert.equal(queue.currentIndex,101)
 assert.deepEqual(queue.entry.map(r=>r.id),appended)
})

test('invalid or cross-account playlist changes cannot replace entries or leave partial track imports',async t=>{
 const {sql,api,add}=fixture(t)
 add('good');add('fresh')
 const {playlist:{id:playlistId}}=await api('createPlaylist',{name:'Original',songId:'good'})
 assert.equal((await api('updatePlaylist',{playlistId,songIndexToRemove:'4'})).error?.code,10)
 assert.equal((await api('updatePlaylist',{playlistId,songIdToAdd:'fresh'},'guest')).error?.code,70)
 assert.equal((await api('createPlaylist',{playlistId,songId:'fresh'},'guest')).error?.code,70)
 for(const [action,key] of [['createPlaylist','songId'],['updatePlaylist','songIdToAdd']]){
  const params=new URLSearchParams({playlistId,name:'Wrong'})
  params.append(key,'fresh');params.append(key,'missing')
  assert.equal((await api(action,params)).error?.code,70)
 }
 assert.equal(sql.prepare("SELECT count(*) n FROM user_tracks WHERE id='fresh'").get().n,0)
 const before=(await api('getPlaylist',{id:playlistId})).playlist
 assert.equal(before.name,'Original')
 await api('createPlaylist',{playlistId,name:'Renamed'})
 const after=(await api('getPlaylist',{id:playlistId})).playlist
 assert.equal(after.name,'Renamed')
 assert.deepEqual(after.entry.map(r=>r.id),['good'])
})

test('Node list and queue requests format only their selected songs, even with a large unrelated library',t=>{
 const coll=collection(':memory:')
 t.after(()=>coll.close())
 const songs=Array.from({length:600},(_,i)=>({source:'kw',sourceId:String(i+1),title:'Song '+i,artist:'Band',duration:12}))
 coll.importLists([{name:'All',tracks:songs},{name:'Short',tracks:[songs[4],songs[1],songs[4]]}])
 let formatted=0
 const call=(action,params={})=>coll.handle(action,new URLSearchParams(params),[],'POST',null,()=>{formatted++;return null})
 const short=call('getPlaylists').playlists.playlist.find(p=>p.name==='Short')
 formatted=0
 const list=call('getPlaylist',{id:short.id}).playlist
 assert.deepEqual(list.entry.map(s=>s.title),['Song 4','Song 1','Song 4'])
 assert.equal(formatted,2)
 const queue=new URLSearchParams({currentIndex:'2',position:'310'})
 for(const {id} of list.entry)queue.append('id',id)
 formatted=0
 assert.deepEqual(call('savePlayQueueByIndex',queue),{})
 assert.equal(formatted,2)
 formatted=0
 const q=call('getPlayQueueByIndex').playQueueByIndex
 assert.equal(formatted,2)
 assert.equal(q.currentIndex,2)
 assert.deepEqual(q.entry.map(s=>s.id),list.entry.map(s=>s.id))
})

test('Cloud legacy NetEase lists use unique IDs in summaries, detail and edit positions',async t=>{
 const {api,sql,add}=fixture(t)
 const ids=['lx-n1','lx-n2','lx-n3']
 ids.forEach(add)
 const {playlist:{id}}=await api('createPlaylist',new URLSearchParams([['name','Imported'],...[ids[0],...ids].map(i=>['songId',i])]))
 sql.prepare("UPDATE user_playlists SET importKey='wy:12:legacy' WHERE id=?").run(id)
 const summary=(await api('getPlaylists')).playlists.playlist.find(p=>p.id===id)
 assert.equal(summary.songCount,3)
 assert.equal(summary.duration,540)
 const detail=async()=>(await api('getPlaylist',{id})).playlist.entry.map(t=>t.id)
 assert.deepEqual(await detail(),ids)
 await api('updatePlaylist',{playlistId:id,songIndexToRemove:1})
 assert.deepEqual(await detail(),[ids[0],ids[2]])
 await api('updatePlaylist',{playlistId:id,songIdToAdd:ids[0]})
 assert.deepEqual(JSON.parse(sql.prepare('SELECT entries FROM user_playlists WHERE id=?').get(id).entries),[ids[0],ids[2]])
})
