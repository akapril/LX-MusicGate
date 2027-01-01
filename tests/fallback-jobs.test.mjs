import test from 'node:test'
import assert from 'node:assert/strict'
import * as jobs from '../src/settings/fallback-jobs.mjs'

function fixture(){
 let state,allowed=true,now=Date.UTC(2027,0,1)
 const rows=[],writes=[],plans=[]
 const store={
  lists:()=>[{id:'list',name:'one'}],
  plan:id=>{
   plans.push(id)
   return id==='missing'?null:{total:251,covered:1,ids:Array.from({length:250},(_,i)=>id+i)}
  },
  remember:(a,b)=>writes.push([a,b]),
  async fill(list,id,search,providers,canWrite){
   rows.push(id)
   await search(id,providers)
   if(!canWrite())return 'skipped'
   writes.push(id)
   return 'added'
  }
 }
 const options={now:()=>now,save:s=>{state=structuredClone(s)},guard:()=>()=>allowed,
  store:()=>store,providers:()=>['tx'],search:async()=>[]}
 const make=()=>jobs.fallbackJobs({...options,state})
 const job=make()
 return {job,make,rows,writes,plans,options,advance:(n=11000)=>now+=n,revoke:()=>{allowed=false}}
}
test('disabled background is inert, remembers winning IDs independently, previews without searching',async()=>{
 const {job,rows,writes,plans}=fixture()
 await job.tick()
 assert.deepEqual(plans,[])
 job.remember('a','row','alt')
 assert.deepEqual(writes,[['row','alt']])
 job.configure('a',{learn:false,auto:false})
 job.remember('a','row','alt')
 assert.equal(writes.length,1)
 assert.equal(job.preview('a','list').pending,250)
 assert.equal(job.preview('a','missing'),null)
 assert.deepEqual(rows,[])
})
test('one shared 200-track allowance per Beijing day survives restart, and foreground starts defer work',async()=>{
 const {job,make,advance,rows}=fixture()
 job.configure('a',{auto:true,learn:true})
 const end=job.foreground()
 advance(60000)
 await job.tick()
 end()
 await job.tick()
 assert.deepEqual(rows,[])
 advance(31000)
 for(let i=0;i<201;i++){await job.tick();advance()}
 assert.equal(rows.length,200)
 const restarted=make()
 restarted.start('b','list')
 await restarted.tick()
 assert.equal(rows.length,200)
 advance(16*3600000)
 await restarted.tick()
 assert.equal(rows.length,201)
 assert.equal(restarted.status('b').used,1)
})
test('pause, revoked access and concurrent ticks cannot commit a late result',async()=>{
 const {job,rows,writes,advance,revoke}=fixture()
 job.start('a','list')
 const first=job.tick()
 job.pause('a',true)
 await Promise.all([first,job.tick()])
 assert.deepEqual(rows,['list0'])
 assert.deepEqual(writes,[])
 advance()
 job.pause('a',false)
 await Promise.all([job.tick(),job.tick()])
 assert.deepEqual(writes,['list0'])
 advance()
 const last=job.tick()
 revoke()
 await last
 assert.equal(writes.length,1)
})
test('an outage backs off without losing the item or exposing provider errors',async()=>{
 const {options,make,advance,rows}=fixture()
 options.search=async()=>{throw Error('secret')}
 const job=make()
 job.start('a','list')
 await job.tick()
 advance()
 await job.tick()
 assert.equal(rows.length,1)
 assert.equal(job.status('a').errors,1)
 advance(70000)
 await job.tick()
 assert.deepEqual(rows,['list0','list0'])
})
test('unmatched IDs are suppressed across restart and manual selection excludes them',async()=>{
 const {options,make}=fixture()
 options.store().fill=async()=> 'unmatched'
 const job=make()
 job.start('a','list')
 await job.tick()
 assert.equal(make().preview('a','list').pending,249)
 assert.equal(job.preview('b','list').pending,250)
})
test('active client transfers block new jobs',async()=>{
 const {job,rows}=fixture()
 job.start('a','list')
 await job.tick(()=>true)
 assert.deepEqual(rows,[])
})
test('last item releases the playlist immediately without running a second job',async()=>{
 const {options,make}=fixture()
 options.store().plan=()=>({total:1,covered:0,ids:['only']})
 const job=make()
 job.start('a','list')
 await job.tick()
 assert.equal(job.status('a').list,null)
 assert.equal(job.status('a').added,1)
})

test('a platform cooldown persists across accounts, restart and midnight without consuming idle quota',async()=>{
 const {options,make,advance,rows}=fixture()
 advance(16*3600000-1000)
 const until=options.now()+1800000
 options.search=async(q,s,{onLimit})=>{
  onLimit('tx',until)
  throw Error('upstream')
 }
 const job=make()
 job.start('a','list')
 await job.tick()
 assert.deepEqual(job.status('b').cooldowns,[{source:'tx',until}])
 assert.equal(job.status('a').errors,0)
 const next=make()
 next.start('b','list')
 next.pause('a',true)
 advance()
 await next.tick()
 assert.equal(next.status('b').used,0)
 assert.deepEqual(rows,['list0'])
 options.search=async()=>[]
 advance(1800000)
 const restored=make()
 await restored.tick()
 assert.deepEqual(restored.status('b').cooldowns,[])
 assert.deepEqual(rows,['list0','list0'])
 assert.equal(restored.status('b').added,1)
 assert.equal(restored.status('a').paused,true)
})

test('other providers keep working, partial misses retry on expiry instead of after a week',async()=>{
 const {options,make,advance}=fixture()
 const calls=[]
 const until=options.now()+1800000
 options.providers=()=>['tx','kw']
 options.store().plan=()=>({total:2,covered:0,ids:['first','next']})
 options.store().fill=async(list,id,search,sources)=>{
  await search(id,sources)
  return 'unmatched'
 }
 options.search=async(id,sources,{onLimit})=>{
  calls.push([id,sources])
  if(calls.length===1)onLimit('tx',until)
  return []
 }
 const job=make()
 job.start('a','list')
 await job.tick()
 await job.tick()
 await job.tick()
 assert.deepEqual(calls,[['first',['tx','kw']],['next',['kw']]])
 assert.equal(job.status('a').list,'list')
 assert.equal(job.status('a').used,2)
 advance(1800000)
 await job.tick()
 assert.deepEqual(calls[2],['first',['tx','kw']])
})

test('a late rate limit remains effective even if the initiating user pauses',async()=>{
 const {options,make}=fixture()
 const gate=Promise.withResolvers()
 options.search=async(q,s,{onLimit})=>{
  await gate.promise
  onLimit('tx',options.now()+3600000)
  onLimit('tx',options.now()+1800000)
 }
 const job=make()
 job.start('a','list')
 const running=job.tick()
 job.pause('a',true)
 gate.resolve()
 await running
 assert.deepEqual(make().status('b').cooldowns,[{source:'tx',until:options.now()+3600000}])
 assert.equal(job.status('a').checked,0)
})
test('a direct interactive rate limit also protects future background jobs without disabling playback searches',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2027,0,1)})
 const {createProviderSearch}=await import('../src/providers/provider-search.mjs')
 const {make,rows}=fixture()
 const job=make()
 job.start('a','list')
 let calls=0
 const search=createProviderSearch({onLimit:job.onLimit,fetchImpl:async()=>{
  calls++
  return new Response(null,{status:429})
 }})
 await search('interactive',['tx'])
 assert.equal(job.status('a').cooldowns.length,1)
 await job.tick()
 assert.deepEqual(rows,[])
 await search('foreground',['tx'])
 assert.equal(calls,2)
})
