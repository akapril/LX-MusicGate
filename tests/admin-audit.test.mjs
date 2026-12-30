import test from 'node:test'
import assert from 'node:assert/strict'
import {adminHarness} from './admin-harness.mjs'

for(const cloud of [false,true]){
 const side=cloud?'Cloud':'Node'
 test(side+' admin log survives restart and records only safe changes and failures',async t=>{
  const {send,restart,sql}=await adminHarness(t,cloud)
  if(cloud)sql.exec('DROP TABLE IF EXISTS admin_audit')
  assert.equal((await send('listAudit',{},true)).code,403)
  assert.equal((await send('listAudit',{p:'wrong'})).code,401)
  assert.equal((await send('addUser',{username:'test',newPassword:'secret-value'})).code,200)
  await send('listUsers')
  assert.equal((await send('deleteUser',{username:'test'},true)).code,403)
  assert.equal((await send('resetUserPassword',{username:'test',newPassword:'a'})).code,400)
  assert.equal((await send('pauseTask',{id:'charts',script:'raw-script',url:'private-link'})).code,200)
  assert.equal((await send('setDisplaySettings',{display:{}})).code,400)
  restart()
  const result=await send('listAudit')
  assert.equal(result.code,200)
  assert.deepEqual(result.entries.map(e=>[e.action,e.success,e.target]),[
   ['setDisplaySettings',false,''],['pauseTask',true,'charts'],['resetUserPassword',false,'test'],['addUser',true,'test']
  ])
  for(const e of result.entries){
   assert.equal(e.actor,'lx')
   assert.ok(Date.parse(e.at))
   assert.deepEqual(Object.keys(e).sort(),['action','actor','at','success','target'])
  }
  assert.doesNotMatch(JSON.stringify(result),/secret-value|admin-secret|raw-script|private-link/)
 })
 test(side+' audit keeps only 200 recent changes, discarding user-supplied script and private task identifiers',async t=>{
  const {send}=await adminHarness(t,cloud)
  await send('addUser',{username:'oldest',newPassword:'dummy-pass'})
  for(let i=0;i<199;i++)await send('setDisplaySettings',{display:null})
  await send('pauseTask',{id:'secret-playlist-link'})
  const {entries}=await send('listAudit')
  assert.equal(entries?.length,200)
  assert.equal(entries[0].action,'pauseTask')
  assert.doesNotMatch(JSON.stringify(entries),/oldest|secret-playlist-link/)
 })
}
