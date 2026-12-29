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
 const DB={
  prepare(query){
   const stmt=sql.prepare(query)
   function bound(...args){
    return {bind:bound,first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>stmt.run(...args)}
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
 return {api,sql,add}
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
