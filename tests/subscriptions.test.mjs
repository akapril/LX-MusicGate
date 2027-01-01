import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Readable} from 'node:stream'
import {DatabaseSync} from 'node:sqlite'
import {collection} from '../src/library/collection.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'

async function fixture(t,cloud){
 const dir=mkdtempSync(join(tmpdir(),'lx-sync-test-'))
 const source={ids:[1,2,3],reads:0,offline:false,wait:null}
 const song=id=>({id,name:'样本'+id,ar:[{name:'测试组'}],dt:180000})
 async function read(url){
  if(url.pathname.endsWith('/playlist/detail')){
   source.reads++
   if(source.wait){source.started.resolve();await source.wait.promise}
   if(source.offline)throw Error('offline')
   if(source.missing)return {code:404}
   return {code:200,playlist:{id:url.searchParams.get('id'),name:source.name||'公开歌单',privacy:source.private?10:0,trackCount:source.ids.length,
    tracks:source.ids.map(song),trackIds:source.ids.map(id=>({id}))}}
  }
  return {songs:JSON.parse(url.searchParams.get('c')).map(x=>song(x.id))}
 }
 const search=q=>{
  const n=q.match(/样本(\d+)/)?.[1]
  return n&&!source.unmatchedIds?.has(Number(n))?[{source:'kw',sourceId:n,title:'样本'+n,artist:'测试组',duration:180,refs:{rid:n}}]:[]
 }
 const env={MUSIC_PASS:'fixture',USERS_JSON:'{"guest":"fixture"}'}
 let dispatch,scheduled,restart,sql
 function database(fn){
  if(cloud)return fn(sql)
  const conn=new DatabaseSync(join(dir,'guest.db'))
  try{return fn(conn)}finally{conn.close()}
 }
 source.pending=()=>database(db=>db.prepare('SELECT COUNT(*) AS n FROM playlist_sync_pending').get().n)
 source.failPublication=on=>database(db=>db.exec(on?
  "CREATE TRIGGER reject_sync BEFORE INSERT ON "+(cloud?'user_playlists':'playlists')+" BEGIN SELECT RAISE(ABORT,'write failed'); END":
  'DROP TRIGGER reject_sync'))
 let stores={}
 t.after(()=>{sql?.close();for(const s of Object.values(stores))s.close();rmSync(dir,{force:true,recursive:true})})
 if(cloud){
  sql=new DatabaseSync(':memory:')
  sql.exec(readFileSync('cloud-schema.sql','utf8'))
  sql.exec('DROP TABLE IF EXISTS playlist_sync_pending; DROP TABLE IF EXISTS playlist_subscriptions')
  // Suppress unrelated chart/pool requests in the scheduled Worker.
  sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('preferences',?,'')").run('{"enabledCharts":[]}')
  sql.prepare("INSERT INTO lx_scripts(id,script,profile,updatedAt) VALUES('pool_meta','{}',?,'')").run(JSON.stringify({updatedAt:new Date().toISOString(),count:1}))
  const DB={prepare(query){
   const s=sql.prepare(query)
   function bind(...args){
    return {bind,run:async()=>query.startsWith('SELECT')?{results:s.all(...args)}:s.run(...args),first:async()=>s.get(...args),all:async()=>({results:s.all(...args)})}
   }
   return bind()
  },async batch(stmts){
   sql.exec('BEGIN')
   try{const r=await Promise.all(stmts.map(s=>s.run()));sql.exec('COMMIT');return r}
   catch(e){sql.exec('ROLLBACK');throw e}
  }}
  env.DB=DB
  t.mock.method(globalThis,'fetch',async raw=>{
   const url=new URL(raw)
   if(url.hostname==='music.163.com')return Response.json(await read(url))
   if(url.hostname==='search.kuwo.cn')return Response.json({abslist:search(url.searchParams.get('all')).map(x=>({
    MUSICRID:'MUSIC_'+x.sourceId,SONGNAME:x.title,ARTIST:x.artist,DURATION:x.duration
   }))})
   return Response.json({})
  })
  const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
  dispatch=req=>worker.fetch(req,env)
  scheduled=async(event={})=>{
   const tasks=[]
   await worker.scheduled(event,{...env},{waitUntil:p=>tasks.push(p)})
   await Promise.all(tasks)
  }
  restart=()=>{env.DB={...DB}}
 }else{
  restart=()=>{
   for(const c of Object.values(stores))c.close()
   for(const username of ['lx','guest'])stores[username]=collection(join(dir,username+'.db'),{username})
   const panel=createPanel({testing:true,dataDir:pathToFileURL(dir+'/'),pass:'fixture',collections:stores.lx,
    collectionsFor:u=>{if(source.broken===u)throw Error('DB unavailable');return stores[u]},fallbackSearch:async q=>search(q),
    open:async url=>Object.assign(Readable.from([JSON.stringify(await read(new URL(url)))]),{statusCode:200})})
   panel.users.guest='fixture'
   dispatch=req=>panel.handle(req)
   scheduled=event=>event?.pacing?panel.runScheduledSync(undefined,event):panel.syncSubscriptions()
  }
  restart()
 }
 async function send(action,fields={},u='guest'){
  const res=await dispatch(new Request('https://example.org/api/sources',{method:'POST',
   headers:{'content-type':'application/json'},body:JSON.stringify({u,p:'fixture',action,...fields})}))
  return {...await res.json(),code:res.status}
 }
 const titles=async(u='guest')=>{
  const {backup}=await send('exportBackup',{},u)
  assert.ok(backup)
  return backup.playlists.map(p=>p.entries.map(id=>backup.tracks.find(t=>t.id===id)?.title))
 }
 const edit=(id,remove=false)=>{
  if(cloud){
   const q=remove?'DELETE FROM user_playlists':"UPDATE user_playlists SET entries=json_remove(entries,'$[0]')"
   sql.prepare(q+' WHERE id=?').run(id)
  }else stores.guest.handle(remove?'deletePlaylist':'updatePlaylist',new URLSearchParams({id,playlistId:id,songIndexToRemove:'0'}),[],'GET')
 }
 return {send,source,scheduled:event=>scheduled(event),restart,titles,edit,database,stores,importAction:cloud?'importNetease':'importNeteasePlaylist'}
}

for(const cloud of [false,true]){
 const side=cloud?'Cloud':'Node'
 test(side+' revoking subscription access cancels pending and scheduled sync while preserving the playlist',async t=>{
  const {send,source,scheduled,titles}=await fixture(t,cloud)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const permissions={import:true,subscriptions:false,backup:true,download:true}
  const change=()=>send('setUserPermissions',{username:'guest',permissions},'lx')
  await send('subscribePlaylist',{input:'19'})
  source.ids=[8,9]
  source.started=Promise.withResolvers()
  source.wait=Promise.withResolvers()
  const pending=send('syncSubscription',{id:'19'})
  await source.started.promise
  try{assert.equal((await change()).code,200)}finally{source.wait.resolve()}
  await pending
  now+=48*3600000
  const reads=source.reads
  await scheduled()
  assert.equal(source.reads,reads)
  assert.deepEqual(await titles(),[['样本1','样本2','样本3']])
  permissions.subscriptions=true
  assert.equal((await change()).code,200)
  await scheduled()
  assert.deepEqual(await titles(),[['样本8','样本9']])
 })
 test(side+' an earlier manual import cannot publish after its permission is revoked',async t=>{
  const {send,source,importAction,titles}=await fixture(t,cloud)
  source.wait=Promise.withResolvers()
  source.started=Promise.withResolvers()
  const manual=send(importAction,{input:'27'})
  await source.started.promise
  const permissions={import:false,subscriptions:true,backup:true,download:true}
  try{
   assert.equal((await send('setUserPermissions',{username:'guest',permissions},'lx')).code,200)
  }finally{source.wait.resolve()}
  assert.equal((await manual).ok,false)
  assert.deepEqual(await titles(),[])
 })
 test(side+' disabling a user revokes pending publication while preserving the last completed playlist',async t=>{
  const {send,source,titles}=await fixture(t,cloud)
  const username='guest'
  await send('subscribePlaylist',{input:'19'})
  source.ids=[8,9]
  source.started=Promise.withResolvers()
  source.wait=Promise.withResolvers()
  const late=send('syncSubscription',{id:'19'})
  await source.started.promise
  try{
   assert.equal((await send('setUserEnabled',{username,enabled:false},'lx')).code,200)
   assert.equal((await send('listSubscriptions')).code,401)
   assert.equal((await send('setUserEnabled',{username,enabled:true},'lx')).code,200)
  }finally{source.wait.resolve()}
  await late
  assert.deepEqual(await titles(),[['样本1','样本2','样本3']])
  await send('syncSubscription',{id:'19'})
  assert.deepEqual(await titles(),[['样本8','样本9']])
 })
 test(side+' subscription owners can pause, resume and inspect bounded batch history',async t=>{
  const {send,scheduled,restart,source,titles}=await fixture(t,cloud)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  source.ids=Array.from({length:10},(_,i)=>i+1)
  const id='1234'
  const start=await send('subscribePlaylist',{input:id})
  assert.equal(start.next,id)
  const stopped=await send('pauseSubscription',{id})
  assert.equal(stopped.code,200)
  assert.equal(stopped.subscriptions[0].paused,true)
  assert.equal(stopped.subscriptions[0].nextSync,null)
  assert.equal((await send('resumeSubscription',{id},'lx')).code,404)
  restart()
  now+=3600000
  await scheduled()
  assert.deepEqual(await titles(),[])
  assert.equal((await send('syncSubscription',{id,continue:true})).next,null)
  assert.deepEqual(await titles(),[])
  assert.equal((await send('resumeSubscription',{id})).subscriptions[0].paused,false)
  await scheduled()
  assert.deepEqual(await titles(),[source.ids.map(n=>'样本'+n)])
  const done=(await send('listSubscriptions')).subscriptions[0]
  assert.deepEqual(done.history.map(h=>h.status),['ready','syncing'])
  assert.equal(done.history[0].automatic,true)
  assert.equal(done.history[0].durationMs,0)
  source.offline=true
  for(let i=0;i<11;i++)await send('syncSubscription',{id})
  const history=(await send('listSubscriptions')).subscriptions[0].history
  assert.equal(history.length,10)
  assert.equal(history[0].status,'error')
  assert.doesNotMatch(JSON.stringify(history),/http|offline/)
 })

 test(side+' pausing while matching prevents a late batch from replacing a playlist',async t=>{
  const {send,source,titles}=await fixture(t,cloud)
  const id='158'
  await send('subscribePlaylist',{input:id})
  source.ids=[1,3,5]
  source.wait=Promise.withResolvers()
  source.started=Promise.withResolvers()
  const late=send('syncSubscription',{id})
  await source.started.promise
  const result=await send('pauseSubscription',{id})
  source.wait.resolve()
  await late
  assert.equal(result.code,200)
  assert.deepEqual(await titles(),[['样本1','样本2','样本3']])
  assert.equal((await send('listSubscriptions')).subscriptions[0].paused,true)
 })
 test(side+' an earlier manual import cannot publish into a subscription that started while reading metadata',async t=>{
  const {send,source,importAction,titles}=await fixture(t,cloud)
  source.ids=Array.from({length:15},(_,i)=>i+1)
  const hold=source.wait=Promise.withResolvers()
  source.started=Promise.withResolvers()
  const manual=send(importAction,{input:'27'})
  await source.started.promise
  source.wait=null
  const first=await send('subscribePlaylist',{input:'27'})
  assert.equal(first.next,'27')
  hold.resolve()
  assert.equal((await manual).ok,false)
  assert.deepEqual(await titles(),[])
  assert.equal(source.pending(),9)
  await send('unsubscribePlaylist',{id:'27'})
  assert.equal(source.pending(),0)
  assert.deepEqual(await titles(),[])
 })

 test(side+' publication failure rolls back new tracks and leaves the previous batch available for retry',async t=>{
  const {send,source,titles}=await fixture(t,cloud)
  source.ids=Array.from({length:11},(_,i)=>i+1)
  await send('subscribePlaylist',{input:'24'})
  source.failPublication(true)
  const failed=await send('syncSubscription',{id:'24'})
  assert.equal(failed.subscriptions[0].status,'error')
  assert.deepEqual(await titles(),[])
  assert.equal((await send('exportBackup')).backup.tracks.length,0)
  assert.equal(source.pending(),9)
  source.failPublication(false)
  const retry=await send('syncSubscription',{id:'24'})
  assert.equal(retry.subscriptions[0].status,'ready')
  assert.deepEqual(await titles(),[source.ids.map(n=>'样本'+n)])
  assert.equal(source.pending(),0)
 })

 test(side+' rejects unrelated links and leaves no recurring task for an empty or private source',async t=>{
  const {send,source}=await fixture(t,cloud)
  for(const input of ['https://music.163.com/song?id=15','https://other.invalid/?id=15','https://other.invalid/playlist?id=15','playlist?id=123456789012345678901','0']){
   assert.equal((await send('subscribePlaylist',{input})).code,400,input)
  }
  assert.equal(source.reads,0)
  source.missing=true
  assert.equal((await send('subscribePlaylist',{input:'19'})).code,400)
  source.missing=false
  source.private=true
  assert.equal((await send('subscribePlaylist',{input:'17'})).code,400)
  source.private=false
  source.ids=[]
  assert.equal((await send('subscribePlaylist',{input:'18'})).code,400)
  assert.deepEqual((await send('listSubscriptions')).subscriptions,[])
 })

 test(side+' defer queues subscriptions immediately without waiting for sync and rotates them in background',async t=>{
  const {send,source,scheduled}=await fixture(t,cloud)
  const queued=await send('subscribePlaylist',{input:'15',defer:true})
  assert.equal(queued.ok,true)
  assert.equal(queued.next,null)
  assert.equal(source.reads,0)
  assert.equal(queued.subscriptions[0].status,'syncing')
  const dup=await send('subscribePlaylist',{input:'15',defer:true})
  assert.equal(dup.subscriptions.length,1)
  await scheduled()
  assert.equal(source.reads>0,true)
 })

 test(side+' batch subscribePlaylist persists unique valid IDs in one request without waiting for sync',async t=>{
  const {send,source}=await fixture(t,cloud)
  assert.equal((await send('subscribePlaylist',{inputs:[]})).code,400)
  assert.equal((await send('subscribePlaylist',{inputs:['15','bad']})).code,400)
  assert.equal((await send('subscribePlaylist',{inputs:Array.from({length:501},(_,i)=>String(i+1))})).code,400)
  const batch=await send('subscribePlaylist',{inputs:['15','16','15']})
  assert.equal(batch.ok,true)
  assert.equal(batch.added,2)
  assert.equal(batch.existing,0)
  assert.equal(batch.subscriptions.length,2)
  assert.equal(source.reads,0)
  const again=await send('subscribePlaylist',{inputs:['15','17']})
  assert.equal(again.added,1)
  assert.equal(again.existing,1)
  assert.equal(again.subscriptions.length,3)
 })

 test(side+' remembers the original import through a failed first sync and respects a subsequent deletion',async t=>{
  const {send,source,scheduled,edit,importAction,titles}=await fixture(t,cloud)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  assert.equal((await send(importAction,{input:'15'})).ok,true)
  const before=(await send('exportBackup')).backup.playlists[0].id
  source.offline=true
  const response=await send('subscribePlaylist',{input:'15'})
  assert.equal(response.subscriptions[0].status,'error')
  assert.equal(response.subscriptions[0].playlistId,before)
  edit(before,true)
  source.offline=false
  now+=3600001
  await scheduled()
  assert.deepEqual(await titles(),[])
  assert.equal((await send('listSubscriptions')).subscriptions[0].status,'conflict')
 })

 test(side+' manual import cannot compete with a subscription and a concurrent local edit wins',async t=>{
  const {send,source,edit,importAction,titles}=await fixture(t,cloud)
  const first=await send('subscribePlaylist',{input:'15'})
  const id=first.subscriptions[0].playlistId
  source.ids=[1,2,3,4]
  const manual=await send(importAction,{input:'15'})
  assert.equal(manual.code,409)
  assert.match(manual.message,/我的订阅/)
  assert.equal((await send(importAction,{input:'15'},'lx')).code,200)
  source.wait=Promise.withResolvers()
  source.started=Promise.withResolvers()
  const late=send('syncSubscription',{id:'15'})
  await source.started.promise
  edit(id)
  source.wait.resolve()
  assert.equal((await late).subscriptions[0].status,'conflict')
  assert.deepEqual(await titles(),[['样本2','样本3']])
  await send('unsubscribePlaylist',{id:'15'})
  assert.deepEqual(await titles('lx'),[['样本1','样本2','样本3','样本4']])
 })

 test(side+' scheduled work resumes a detached subscription and isolates unavailable accounts',async t=>{
  const {send,source,restart,scheduled,titles}=await fixture(t,cloud)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  source.ids=Array.from({length:24},(_,i)=>i+1)
  const first=await send('subscribePlaylist',{input:'16'})
  assert.equal(first.next,'16')
  restart()
  source.broken='lx'
  const tick=()=>scheduled({cron:'*/2 * * * *',scheduledTime:Date.UTC(2026,5,10,5,2)})
  now+=120000
  await tick()
  if(cloud){
   assert.deepEqual(await titles(),[])
   now+=120000
   await tick()
  }
  assert.deepEqual(await titles(),[source.ids.map(n=>'样本'+n)])
 })

 test(side+' backs off temporary failures, then resets the schedule on success',async t=>{
  const {source,send,scheduled}=await fixture(t,cloud)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  source.offline=true
  const first=await send('subscribePlaylist',{input:'15'})
  assert.equal(Date.parse(first.subscriptions[0].nextSync),now+3600000)
  now+=3600000
  await scheduled()
  assert.equal(Date.parse((await send('listSubscriptions')).subscriptions[0].nextSync),now+7200000)
  now+=7200000
  source.offline=false
  await scheduled()
  const ready=(await send('listSubscriptions')).subscriptions[0]
  assert.equal(ready.status,'ready')
  assert.equal(Date.parse(ready.nextSync),now+86400000)
 })

 test(side+' subscribes in resumable batches, publishes only at completion and scopes every operation by account',async t=>{
  const {send,titles,source,restart}=await fixture(t,cloud)
  assert.equal((await send('listSubscriptions',{p:'invalid'})).code,401)
  assert.equal((await send('subscribePlaylist',{input:'user/home?id=12'})).code,400)
  assert.equal((await send('listSubscriptions')).code,200)
  source.ids=Array.from({length:11},(_,i)=>i+1)
  const a=await send('subscribePlaylist',{input:'https://music.163.com/#/playlist?id=15'})
  assert.equal(a.code,200)
  assert.equal(a.next,'15')
  assert.equal(a.subscriptions[0].status,'syncing')
  assert.equal(a.subscriptions[0].processed,9)
  assert.deepEqual(await titles(),[])
  assert.equal((await send('exportBackup')).backup.tracks.length,0)
  restart()
  const ready=await send('syncSubscription',{id:a.next,continue:true})
  assert.equal(ready.next,null)
  assert.equal(ready.subscriptions[0].matched,11)
  assert.deepEqual(await titles(),[source.ids.map(n=>'样本'+n)])
  assert.equal((await send('listSubscriptions',{},'lx')).subscriptions.length,0)
  assert.equal((await send('syncSubscription',{id:'15'},'lx')).code,404)
  await send('unsubscribePlaylist',{id:'15'},'lx')
  assert.equal((await send('subscribePlaylist',{input:'15'})).subscriptions.length,1)
  assert.equal((await titles()).length,1)
  const removed=await send('unsubscribePlaylist',{id:'15'})
  assert.deepEqual(removed.subscriptions,[])
  assert.equal((await titles()).length,1)
 })

 test(side+' adopts an existing import, follows the daily schedule, handles upstream failures and protects local edits',async t=>{
  const {send,titles,source,scheduled,edit,importAction}=await fixture(t,cloud)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  assert.equal((await send(importAction,{input:'15'})).ok,true)
  const before=(await send('exportBackup')).backup.playlists[0].id
  const first=await send('subscribePlaylist',{input:'15'})
  assert.equal(first.code,200)
  const sub=first.subscriptions[0]
  assert.equal(sub.playlistId,before)
  assert.equal(sub.status,'ready')
  assert.equal(Date.parse(sub.nextSync)-Date.parse(sub.lastSync),86400000)
  const reads=source.reads
  source.ids=[3,4,1,1]
  await scheduled()
  assert.equal(source.reads,reads)
  now+=86400001
  await scheduled()
  assert.deepEqual(await titles(),[['样本3','样本4','样本1']])
  assert.equal((await send('exportBackup')).backup.playlists[0].entries.length,3)
  source.offline=true
  const down=await send('syncSubscription',{id:'15'})
  assert.equal(down.subscriptions[0].status,'error')
  assert.deepEqual(await titles(),[['样本3','样本4','样本1']])
  source.offline=false
  edit(before)
  const changed=await send('syncSubscription',{id:'15'})
  assert.equal(changed.subscriptions[0].status,'conflict')
  assert.equal(changed.subscriptions[0].nextSync,null)
  assert.deepEqual(await titles(),[['样本4','样本1']])
  edit(before,true)
  assert.equal((await send('syncSubscription',{id:'15'})).subscriptions[0].status,'conflict')
  assert.deepEqual(await titles(),[])
 })

 test(side+' cancellation wins over an in-flight sync and concurrent refreshes do not duplicate the playlist',async t=>{
  const {send,titles,source}=await fixture(t,cloud)
  const req=()=>send('subscribePlaylist',{input:'15'})
  const results=await Promise.all([req(),req()])
  assert.equal(results.every(x=>x.code===200),true)
  assert.equal((await titles()).length,1)
  source.ids=[9,8,7]
  source.wait=Promise.withResolvers()
  source.started=Promise.withResolvers()
  const late=send('syncSubscription',{id:'15'})
  await source.started.promise
  const second=await send('syncSubscription',{id:'15'})
  assert.equal(second.next,null)
  await send('unsubscribePlaylist',{id:'15'})
  source.wait.resolve()
  await late
  assert.deepEqual((await send('listSubscriptions')).subscriptions,[])
  assert.deepEqual(await titles(),[['样本1','样本2','样本3']])
 })
}

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' manages anonymous subscription tasks without leaking other lists',async t=>{
 const {send,scheduled,source,titles}=await fixture(t,cloud)
 const manage=(action='listTasks',id)=>send(action,{id},'lx')
 const input='15151515151'
 await send('subscribePlaylist',{input})
 for(const action of ['listTasks','runTask','pauseTask','resumeTask']){
  assert.equal((await send(action,{id:'pool'})).code,403)
 }
 const admin=await manage()
 assert.equal(admin.code,200)
 const job=admin.tasks.find(j=>j.owner==='guest')
 assert.ok(job)
 assert.equal(job.status,'ready')
 assert.equal(job.total,3)
 assert.equal(JSON.stringify(job).includes(input),false)
 assert.doesNotMatch(JSON.stringify(job),/公开歌单|样本|pl-|wy:|https:/)
 assert.equal((await manage('runTask','subscription:'+input)).code,404)
 assert.equal((await manage('pauseTask',job.id)).code,200)
 let now=Date.now()+86400001
 t.mock.method(Date,'now',()=>now)
 source.ids=[1,4,2]
 await scheduled()
 assert.deepEqual(await titles(),[['样本1','样本2','样本3']])
 assert.equal((await manage()).tasks.find(j=>j.id===job.id).status,'paused')
 assert.equal((await manage('resumeTask',job.id)).code,200)
 assert.equal((await manage('runTask',job.id)).code,200)
 assert.deepEqual(await titles(),[['样本1','样本4','样本2']])
 assert.equal((await manage()).tasks.find(j=>j.id===job.id).history.length,2)
 await send('unsubscribePlaylist',{id:input})
 assert.equal((await manage('runTask',job.id)).code,404)
})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' account recreation invalidates a pending playlist import even with the same password',async t=>{
 const {send,source,importAction,titles}=await fixture(t,cloud)
 source.wait=Promise.withResolvers()
 source.started=Promise.withResolvers()
 const pending=send(importAction,{input:'27'})
 await source.started.promise
 try{
  assert.equal((await send('deleteUser',{username:'guest'},'lx')).code,200)
  assert.equal((await send('addUser',{username:'guest',newPassword:'fixture'},'lx')).code,200)
 }finally{source.wait.resolve()}
 assert.equal((await pending).ok,false)
 assert.deepEqual(await titles(),[])
 assert.equal((await send(importAction,{input:'27'})).ok,true)
})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' global sync pause reaches the owner and a conflicting task is logged as failed',async t=>{
 const {send,edit}=await fixture(t,cloud)
 const change=subscriptionSync=>send('setMaintenanceSettings',{settings:{
  chartMinutes:0,poolHours:24,scriptChecks:true,subscriptionSync
 }},'lx')
 assert.equal((await change(false)).code,200)
 const sub=await send('subscribePlaylist',{input:'15'})
 assert.equal(sub.automaticDisabled,true)
 assert.equal((await send('listSubscriptions')).automaticDisabled,true)
 const job=(await send('listTasks',{},'lx')).tasks.find(t=>t.owner==='guest')
 assert.equal(job.nextRun,null)
 assert.equal(job.automaticDisabled,true)
 edit(sub.subscriptions[0].playlistId)
 const result=await send('runTask',{id:job.id},'lx')
 assert.equal(result.tasks.find(t=>t.id===job.id).status,'conflict')
 const log=(await send('listAudit',{},'lx')).entries[0]
 assert.equal(log.action,'runTask')
 assert.equal(log.success,false)
 assert.equal((await change(true)).code,200)
 assert.ok(!(await send('listSubscriptions')).automaticDisabled)
})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' retryFailedSubscriptions queues only active error subscriptions ahead of backoff',async t=>{
 const {send,source,scheduled,edit}=await fixture(t,cloud)
 let now=Date.now()
 t.mock.method(Date,'now',()=>now)
 // Create one ready/conflict playlist and one failing playlist.
 const okSub=await send('subscribePlaylist',{input:'15'})
 edit(okSub.subscriptions[0].playlistId)
 assert.equal((await send('syncSubscription',{id:'15'})).subscriptions[0].status,'conflict')
 source.offline=true
 const errSub=await send('subscribePlaylist',{input:'16'})
 assert.equal(errSub.subscriptions.find(r=>r.id==='16').status,'error')
 assert.equal(Date.parse(errSub.subscriptions.find(r=>r.id==='16').nextSync),now+3600000)
 // Pause a third failing playlist so retryFailedSubscriptions leaves it alone.
 await send('subscribePlaylist',{input:'17'})
 assert.equal((await send('pauseSubscription',{id:'17'})).code,200)
 const retried=await send('retryFailedSubscriptions')
 assert.equal(retried.code,200)
 assert.equal(retried.retried,1)
 const byId=Object.fromEntries(retried.subscriptions.map(r=>[r.id,r]))
 assert.equal(byId['15'].status,'conflict')
 assert.equal(byId['16'].status,'syncing')
 assert.equal(Date.parse(byId['16'].nextSync),now)
 assert.equal(byId['17'].paused,true)
 assert.equal(byId['17'].status,'error')
 // Now upstream recovers; the scheduled tick picks up 16 immediately without waiting 1h.
 source.offline=false
 await scheduled()
 const after=Object.fromEntries((await send('listSubscriptions')).subscriptions.map(r=>[r.id,r]))
 assert.equal(after['16'].status,'ready')
 assert.equal(after['15'].status,'conflict')
 assert.equal(after['17'].paused,true)
})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' retryUnmatchedSubscriptions requeues only active ready playlists with misses',async t=>{
 const {send,source,scheduled}=await fixture(t,cloud)
 let now=Date.now()
 t.mock.method(Date,'now',()=>now)
 // Playlist 18 finishes completely (3/3). Playlist 19 misses track 4 (2/3).
 const full=await send('subscribePlaylist',{input:'18'})
 assert.equal(full.subscriptions.find(r=>r.id==='18').matched,3)
 source.ids=[1,91,3]
 source.unmatchedIds=new Set([91])
 const partial=await send('subscribePlaylist',{input:'19'})
 const r19=partial.subscriptions.find(r=>r.id==='19')
 assert.equal(r19.status,'ready')
 assert.equal(r19.matched,2)
 assert.equal(r19.total,3)
 // Pause playlist 20 so it is ignored even with unmatched tracks.
 source.ids=[1,92,3]
 source.unmatchedIds=new Set([92])
 await send('subscribePlaylist',{input:'20'})
 assert.equal((await send('pauseSubscription',{id:'20'})).code,200)
 const requeued=await send('retryUnmatchedSubscriptions')
 assert.equal(requeued.code,200)
 assert.equal(requeued.retried,1)
 const byId=Object.fromEntries(requeued.subscriptions.map(r=>[r.id,r]))
 assert.equal(byId['18'].status,'ready')
 assert.equal(byId['19'].status,'syncing')
 assert.equal(byId['20'].paused,true)
 assert.equal(byId['20'].status,'ready')
 // Advance past negative search cache TTL so Cloud retries fresh too.
 source.ids=[1,91,3]
 source.unmatchedIds=new Set()
 now+=20000
 await scheduled()
 const after=Object.fromEntries((await send('listSubscriptions')).subscriptions.map(r=>[r.id,r]))
 assert.equal(after['19'].status,'ready')
 assert.equal(after['19'].matched,3)
 assert.equal(after['20'].paused,true)
})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' setPlaylistOrder persists NetEase order and sorts getPlaylists',async t=>{
 const {send,database,stores}=await fixture(t,cloud)
 const s31=await send('subscribePlaylist',{input:'31'})
 const s32=await send('subscribePlaylist',{input:'32'})
 const s33=await send('subscribePlaylist',{input:'33'})
 const idOf=res=>res.subscriptions.find(r=>['31','32','33'].includes(r.id)&&r.playlistId)
 const id31=s31.subscriptions.find(r=>r.id==='31').playlistId
 const id32=s32.subscriptions.find(r=>r.id==='32').playlistId
 const id33=s33.subscriptions.find(r=>r.id==='33').playlistId
 assert.equal((await send('setPlaylistOrder',{ids:[]})).code,400)
 assert.equal((await send('setPlaylistOrder',{ids:['bad']})).code,400)
 const saved=await send('setPlaylistOrder',{ids:['33','31','32','33']})
 assert.equal(saved.code,200)
 assert.equal(saved.saved,3)
 const rows=database(db=>db.prepare('SELECT sourceId,position FROM playlist_order ORDER BY position').all())
 assert.deepEqual(rows.map(r=>[r.sourceId,r.position]),[['33',0],['31',1],['32',2]])
 if(!cloud){
  const list=stores.guest.handle('getPlaylists',new URLSearchParams(),[],'GET').playlists.playlist
  assert.deepEqual(list.map(p=>p.id),[id33,id31,id32])
 }
 // Move 32 to position 1 (pin) and verify both list() and getPlaylists update.
 assert.equal((await send('setPlaylistOrder',{moveId:'32',to:0})).code,400)
 assert.equal((await send('setPlaylistOrder',{moveId:'999999',to:1})).code,404)
 const moved=await send('setPlaylistOrder',{moveId:'32',to:1})
 assert.equal(moved.code,200)
 assert.equal(moved.position,1)
 assert.deepEqual(moved.subscriptions.map(r=>[r.id,r.sortOrder]),[['32',0],['33',1],['31',2]])
 if(!cloud){
  const list=stores.guest.handle('getPlaylists',new URLSearchParams(),[],'GET').playlists.playlist
  assert.deepEqual(list.map(p=>p.id),[id32,id33,id31])
 }
 void idOf
})

test('Node liked sync defaults on, backfills per account and only accepts NetEase liked lists',async t=>{
 const {send,source,stores,importAction,restart,database}=await fixture(t,false)
 const stars=()=>stores.guest.backup.read().stars
 assert.equal((await send('readLikedSync')).enabled,true)
 assert.equal((await send('saveLikedSync',{enabled:'false'})).code,400)
 assert.equal((await send('saveLikedSync',{enabled:false})).enabled,false)
 assert.equal((await send('readLikedSync',{},'lx')).enabled,true)
 source.name='小明喜欢的音乐'
 assert.ok((await send(importAction,{input:'9101'})).ok)
 restart()
 assert.equal((await send('readLikedSync')).enabled,false)
 assert.equal(stars().length,0)
 assert.equal((await send('saveLikedSync',{enabled:true})).enabled,true)
 assert.equal(stars().length,3)
 assert.equal(stores.lx.backup.read().stars.length,0)
 source.ids=[4]
 source.name='我喜欢的音乐合集'
 assert.ok((await send(importAction,{input:'9102'})).ok)
 assert.equal(stars().length,3)
 source.name='小红喜欢的音乐'
 assert.ok((await send(importAction,{input:'9103'})).ok)
 assert.equal(stars().length,4)
 const tracks=[{source:'kw',sourceId:'998',title:'测试',artist:'乐队'}]
 stores.guest.saveSearchedPlaylist('plsearch:qq:9',{name:source.name,tracks})
 assert.equal(stars().length,4)
 stores.guest.saveSearchedPlaylist('plsearch:wy:9',{name:source.name,tracks})
 assert.equal(stars().length,5)
 database(db=>db.exec('DELETE FROM stars; DROP TABLE liked_sync_settings'))
 restart()
 assert.equal(stars().length,5)
})

test('Node liked subscription only adds, respects unstar across restart and restores explicit stars',async t=>{
 const {send,source,stores,restart}=await fixture(t,false)
 const call=(action,id)=>stores.guest.handle(action,new URLSearchParams(id?{id}:{}),[],'POST')
 const favorites=()=>call('getStarred2').starred2.song
 source.name='甲喜欢的音乐'
 assert.ok((await send('subscribePlaylist',{input:'9123'})).ok)
 assert.equal(favorites().length,3)
 const id=favorites()[0].id
 assert.deepEqual(call('unstar',id),{})
 restart()
 await send('saveLikedSync',{enabled:false})
 source.ids=[1,2,3,4]
 assert.ok((await send('syncSubscription',{id:'9123'})).ok)
 assert.equal(favorites().length,2)
 await send('saveLikedSync',{enabled:true})
 assert.equal(favorites().length,3)
 source.ids=[1,2,3,5]
 assert.ok((await send('syncSubscription',{id:'9123'})).ok)
 assert.equal(favorites().length,4)
 assert.ok(!favorites().some(s=>s.id===id))
 assert.deepEqual(call('star',id),{})
 assert.equal(favorites().length,5)
})

test('Node manual NetEase imports only submit fresh hits to favorites in each batch',async t=>{
 const {send,source,stores,importAction,database}=await fixture(t,false)
 source.name='用户喜欢的音乐'
 source.ids=Array.from({length:12},(_,i)=>i+1)
 const first=await send(importAction,{input:'9134'})
 assert.ok(first.next)
 assert.equal(stores.guest.backup.read().stars.length,9)
 database(db=>db.exec(`CREATE TRIGGER detect_replay BEFORE INSERT ON stars
  WHEN EXISTS(SELECT 1 FROM stars WHERE id=NEW.id)
  BEGIN SELECT RAISE(ABORT,'replayed old batch'); END`))
 assert.ok((await send(importAction,{input:'9134',next:first.next})).ok)
 assert.equal(stores.guest.backup.read().stars.length,12)
})

test('Node scheduler paces automatic subscriptions without blocking manual operations',async t=>{
 const {subscriptionPacing}=await import('../src/server/subscription-pacing.mjs')
 const {source,send,scheduled,titles}=await fixture(t,false)
 let time=0
 const pacing=subscriptionPacing(()=>time)
 const finish=pacing.start()
 for(const id of ['711','712','713','714'])assert.ok((await send('subscribePlaylist',{input:id,defer:true})).ok)
 const tick=()=>scheduled({skipScriptCheck:true,pacing})
 assert.equal(await tick(),true)
 assert.equal(source.reads,0)
 assert.ok((await send('syncSubscription',{id:'714'})).ok)
 assert.equal((await titles()).length,1)
 finish()
 time+=5000
 assert.equal(await tick(),true)
 assert.equal((await titles()).length,3)
 await tick()
 assert.equal((await titles()).length,4)
})
