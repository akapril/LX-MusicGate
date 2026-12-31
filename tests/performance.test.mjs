import assert from 'node:assert/strict'
import test from 'node:test'
import {startMonitor} from '../src/server/performance.mjs'
import {createPlaybackStats} from '../src/shared/diagnostics.js'
import {inspectLX,takeWorkerPeak} from '../src/lx/lx-runtime.mjs'

function setup(){
 let tick,ms=0,used=0,peak=0,closed=false,detached=false
 const monitor=startMonitor({
  runtime:{uptime:()=>ms/1000,cpuUsage:()=>({user:used,system:0}),
   memoryUsage:()=>({rss:64*2**20,heapUsed:13*2**20}),resourceUsage:()=>({maxRSS:98*1024})},
  now:()=>ms,workers:()=>peak,cache:()=>9,
  repeat:(cb,delay)=>{tick=cb;assert.equal(delay,30000);return {unref(){detached=true}}},
  cancel:()=>{closed=true}
 })
 assert.ok(detached)
 return {monitor,advance:(n=30000,cpu=0,w=0)=>{ms+=n;used+=cpu;peak=w;tick()},closed:()=>closed}
}
test('CPU uses actual elapsed time and all cores, peaks survive eviction, idle intervals are empty',()=>{
 const {monitor,advance,closed}=setup()
 assert.deepEqual(monitor.snapshot().samples,[])
 advance(40000,60000000,4)
 const r=monitor.snapshot()
 assert.equal(r.uptimeSec,40)
 assert.equal(r.peakRssMiB,98)
 assert.deepEqual(r.samples,[{at:40000,cpu:150,rssMiB:64,heapMiB:13,workers:4,cacheEntries:9,cacheHits:0,starts:0,p95Ms:null}])
 for(let i=0;i<120;i++)advance()
 assert.equal(monitor.snapshot().samples.length,120)
 assert.equal(monitor.snapshot().samples[0].at,70000)
 assert.equal(monitor.snapshot().peakWorkers,4)
 assert.equal(monitor.snapshot().samples.at(-1).workers,0)
 monitor.stop()
 assert.ok(closed())
})
test('playback samples use existing filters, retain only timings, and reset once per interval',async()=>{
 const {monitor,advance}=setup()
 let ms=0
 const stats=createPlaybackStats(()=>ms,monitor.record)
 const req=new Request('https://example.org/rest/stream.view?private=test')
 for(let i=0;i<220;i++)await stats.measure(req,row=>{
  ms+=i<20?600:25;row.cacheHit=true;return {status:302}
 })
 await stats.measure(new Request(req,{method:'HEAD'}),()=>({status:200}))
 await stats.measure(req,()=>({status:416}))
 await stats.measure(req,()=>({status:502}))
 advance()
 const r=monitor.snapshot().samples[0]
 assert.deepEqual([r.starts,r.cacheHits,r.p95Ms],[221,220,25])
 assert.ok(!JSON.stringify(r).includes('private'))
 advance()
 assert.equal(monitor.snapshot().samples.at(-1).starts,0)
})
test('short-lived script workers count even between samples',async()=>{
 takeWorkerPeak()
 await Promise.all([1,2].map(()=>inspectLX("lx.on('request',()=>{});lx.send('inited',{status:true,sources:{wy:{actions:['musicUrl']}}})")))
 assert.equal(takeWorkerPeak(),2)
 assert.equal(takeWorkerPeak(),0)
})
