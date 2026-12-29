import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Readable} from 'node:stream'
import {loadWorker} from '../scripts/load-worker.mjs'
import {createPanel} from '../src/settings/panel.mjs'

async function fixture(t,cloud){
 let dispatch,scheduled,reset
 const upstream={charts:0,pool:0}
 const source=async url=>{
  if(upstream.offline)throw Error('do not leak fixture details')
  if(url.includes('kbangserver.kuwo.cn')){
   upstream.charts++
   if(upstream.hold){upstream.started.resolve();await upstream.hold.promise}
   return {musiclist:[{id:123,name:'样本',artist:'测试',duration:120}]}
  }
  if(url.includes('/rank/list')){
   upstream.pool++
   return {data:{info:[{rankid:99}]}}
  }
  if(url.includes('rankid=99'))return {data:{info:[{hash:'a'.repeat(32),audio_id:12,filename:'测试 - 样本'}]}}
  return {}
 }
 t.mock.method(globalThis,'fetch',async url=>Response.json(await source(url)))
 const display={enabledCharts:['chart-kw-hot'],includeChartsInPlaylists:true,titleSuffix:false}
 if(cloud){
  const sql=new DatabaseSync(':memory:')
  t.after(()=>sql.close())
  sql.exec(readFileSync('cloud-schema.sql','utf8')+';DROP TABLE IF EXISTS maintenance_tasks')
  sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('preferences',?,'')").run(JSON.stringify(display))
  const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
  const env={MUSIC_PASS:'fixture'}
  reset=()=>{env.DB={prepare(query){
   const stmt=sql.prepare(query)
   function bind(...args){return {bind,run:async()=>stmt.run(...args),first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)})}}
   return bind()
  },batch:statements=>Promise.all(statements.map(s=>s.run()))}}
  dispatch=req=>worker.fetch(req,env)
  scheduled=async()=>{
   const pending=[]
   await worker.scheduled({cron:'*/2 * * * *',scheduledTime:Date.UTC(2026,5,10,5,0)},env,{waitUntil:p=>pending.push(p)})
   await Promise.all(pending)
  }
 }else{
  const dir=mkdtempSync(join(tmpdir(),'lx-jobs-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'source-settings.json'),JSON.stringify({mode:'lx',providers:['kw'],script:'test'}))
  writeFileSync(join(dir,'display-settings.json'),JSON.stringify(display))
  writeFileSync(join(dir,'lx-stream.json'),'true')
  reset=()=>{
   const panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass:'fixture',
    open:async url=>Object.assign(Readable.from([JSON.stringify(await source(url))]),{statusCode:200})})
   dispatch=req=>panel.handle(req)
   scheduled=()=>panel.runMaintenance()
  }
 }
 reset()
 const send=async(action='listTasks',id)=>{
  const r=await dispatch(new Request('https://example.org/api/sources',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({u:'lx',p:'fixture',action,id})}))
  return {code:r.status,...await r.json()}
 }
 return {send,upstream,scheduled:()=>scheduled(),reset}
}

for(const cloud of [false,true]){
 const side=cloud?'Cloud':'Node'
 test(side+' pauses scheduled discovery, preserves results and bounds task history across restart',async t=>{
  const {send,upstream,reset,scheduled}=await fixture(t,cloud)
  const first=await send()
  assert.equal(first.code,200)
  assert.deepEqual(first.tasks.map(t=>t.id).sort(),['charts','pool'])
  for(const id of ['charts','pool']){
   const reply=await send('pauseTask',id)
   const job=reply.tasks.find(t=>t.id===id)
   assert.equal(job.status,'paused')
   assert.equal(job.nextRun,null)
  }
  reset()
  await scheduled()
  assert.deepEqual(upstream,{charts:0,pool:0})
  for(const id of ['charts','pool'])assert.equal((await send('resumeTask',id)).code,200)
  await scheduled()
  assert.deepEqual(upstream,{charts:1,pool:1})
  reset()
  for(const job of (await send()).tasks){
   assert.equal(job.status,'ready',JSON.stringify(job))
   assert.equal(job.processed,1)
   assert.ok(job.durationMs>=0)
   assert.equal(job.history[0].automatic,true)
   assert.ok(Date.parse(job.nextRun)>Date.now())
  }
  upstream.offline=true
  for(const id of ['pool','charts']){
   const response=await send('runTask',id)
   const job=response.tasks.find(t=>t.id===id)
   assert.equal(job.status,'error')
   assert.doesNotMatch(JSON.stringify(job),/do not leak/)
   assert.ok(job.message)
  }
  upstream.offline=false
  for(let i=0;i<11;i++)await send('runTask','charts')
  const latest=(await send()).tasks.find(t=>t.id==='charts')
  assert.equal(latest.status,'ready')
  assert.equal(latest.history.length,10)
  assert.equal(latest.history[0].automatic,false)
  assert.equal((await send('refreshPool')).count,1)
  assert.equal((await send()).tasks.find(t=>t.id==='pool').status,'ready')
 })
 test(side+' concurrent refreshes share a lease and cannot outlive a scheduler pause',async t=>{
  const {send,upstream,reset}=await fixture(t,cloud)
  assert.equal((await send()).code,200)
  upstream.hold=Promise.withResolvers()
  upstream.started=Promise.withResolvers()
  const first=send('runTask','charts')
  await upstream.started.promise
  if(cloud)reset()
  const duplicate=await send('runTask','charts')
  assert.equal(duplicate.code,409)
  assert.equal(upstream.charts,1)
  assert.equal((await send()).tasks.find(t=>t.id==='charts').status,'running')
  await send('pauseTask','charts')
  upstream.hold.resolve()
  await first
  const job=(await send()).tasks.find(t=>t.id==='charts')
  assert.equal(job.status,'paused')
  assert.equal(job.history.length,1)
 })
}
