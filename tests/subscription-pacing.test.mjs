import test from 'node:test'
import assert from 'node:assert/strict'
import {subscriptionPacing} from '../src/server/subscription-pacing.mjs'
import {runDueSubscriptions} from '../src/providers/subscriptions.js'

function fixture(){
 let now=0
 const gate=subscriptionPacing(()=>now)
 const ids=[]
 const rows=['1','2','3'].map(sourceId=>({sourceId,username:'guest'}))
 const run=onClaim=>gate.run((budget,before)=>runDueSubscriptions(rows,()=>({
  search:()=>[],store:{claim:async id=>{ids.push(id);onClaim?.();return null}}
 }),budget,before))
 return {gate,run,ids,advance:ms=>now+=ms}
}
test('idle ticks cap automatic work and yield to new requests between batches',async()=>{
 const {gate,run,ids}=fixture()
 assert.equal(await run(),true)
 assert.deepEqual(ids,['1','2'])
 assert.equal(await run(()=>setImmediate(()=>gate.start()())),true)
 assert.deepEqual(ids,['1','2','1'])
})
test('busy ticks defer database reads, allow progress each minute and resume after quiet',async()=>{
 const {gate,run,ids,advance}=fixture()
 const finish=gate.start()
 advance(59000)
 let scans=0
 assert.equal(await gate.run(()=>{scans++}),true)
 assert.equal(scans,0)
 advance(1000)
 await run()
 await run()
 assert.deepEqual(ids,['1'])
 finish()
 finish()
 advance(4999)
 await run()
 assert.equal(ids.length,1)
 advance(1)
 await run()
 assert.deepEqual(ids,['1','1','2'])
})
test('a foreground request arriving during queue selection leaves jobs unclaimed',async()=>{
 const {gate}=fixture()
 const more=await gate.run(async(budget,before)=>{
  gate.start()
  return runDueSubscriptions([{username:'guest',sourceId:'9'}],()=>assert.fail('unexpected work'),budget,before)
 })
 assert.equal(more,true)
})
