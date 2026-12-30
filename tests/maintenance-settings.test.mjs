import test from 'node:test'
import assert from 'node:assert/strict'
import {adminHarness} from './admin-harness.mjs'
import {maintenance} from '../src/shared/maintenance.js'

const settings={chartMinutes:120,poolHours:6,subscriptionSync:false,scriptChecks:false}
const defaults={chartMinutes:0,poolHours:24,subscriptionSync:true,scriptChecks:true}

for(const cloud of [false,true]){
 const side=cloud?'Cloud':'Node'
 test(side+' maintenance settings reject invalid values, persist across restart and preserve paused tasks',async t=>{
  const {send,restart}=await adminHarness(t,cloud)
  const get=async()=>await send('getMaintenanceSettings')
  assert.equal((await send('getMaintenanceSettings',{},true)).code,403)
  assert.equal((await send('setMaintenanceSettings',{settings},true)).code,403)
  assert.deepEqual((await get()).settings,defaults)
  for(const patch of [{chartMinutes:10},{poolHours:0},{scriptChecks:1},{extra:true},{subscriptionSync:'yes'}]){
   assert.equal((await send('setMaintenanceSettings',{settings:{...settings,...patch}})).code,400)
  }
  assert.equal((await send('pauseTask',{id:'pool'})).code,200)
  assert.equal((await send('setMaintenanceSettings',{settings})).code,200)
  restart()
  assert.deepEqual((await get()).settings,settings)
  assert.equal((await send('listTasks')).tasks.find(r=>r.id==='pool').paused,true)
  assert.equal((await send('listAudit')).entries[0].action,'setMaintenanceSettings')
 })
 test(side+' scheduler respects interval changes but allows manual refresh',async()=>{
  const states=new Map()
  let charts=0,pool=0
  const jobs=maintenance({store:{
   read:id=>states.get(id)||{},
   write(id,prev,next){states.set(id,next);return true}
  },cloud,chartInterval:1800000,chartCount:()=>1,
  refreshCharts:async()=>++charts,
  poolStatus:async()=>({updatedAt:new Date(Date.now()-7*3600000).toISOString()}),
  refreshPool:async()=>({ok:true,count:++pool}),subscriptions:async()=>[]})
  await jobs.request({action:'setMaintenanceSettings',settings})
  const previous={history:[{lastRun:new Date(Date.now()-3600000).toISOString()}]}
  states.set('charts',previous)
  await jobs.execute('charts',true,Date.UTC(2026,5,1,5,30))
  assert.equal(charts,0)
  await jobs.execute('pool',true)
  assert.equal(pool,1)
  const {body}=await jobs.request({action:'listTasks'})
  const next=Date.parse(body.tasks[0].nextRun)
  if(cloud)assert.equal(next%7200000,0)
  else assert.equal(next-Date.parse(previous.history[0].lastRun),7200000)
  await jobs.execute('charts')
  assert.equal(charts,1)
 })
}

test('Node and Cloud skip automated script and subscription work when globally disabled',async t=>{
 const a=await adminHarness(t,false)
 assert.equal((await a.send('setMaintenanceSettings',{settings})).code,200)
 const b=await adminHarness(t,true)
 assert.equal((await b.send('setMaintenanceSettings',{settings})).code,200)
 let reads=0
 const prepare=b.env.DB.prepare
 b.env.DB.prepare=query=>{
  if(/playlist_subscriptions|lx_scripts/.test(query))reads++
  return prepare(query)
 }
 const wait=[]
 await b.worker.scheduled({cron:'*/2 * * * *',scheduledTime:Date.UTC(2026,1,21,1,2)},b.env,{waitUntil:p=>wait.push(p)})
 await Promise.all(wait)
 assert.equal(reads,0)
 const {createPanel}=await import('../src/settings/panel.mjs')
 const {pathToFileURL}=await import('node:url')
 const panel=createPanel({dataDir:pathToFileURL(a.dir+'/'),pass:'fixture',fallbackSearch:async()=>[]})
 await panel.runScheduledSync(()=>{reads++;return true})
 assert.equal(reads,0)
})
