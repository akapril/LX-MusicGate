import {takeWorkerPeak} from '../lx/lx-runtime.mjs'

const intervalSec=30,capacity=120
const mib=bytes=>Math.round(bytes/1048576*10)/10

// One collector per server. Reads never reset an interval or drive sampling.
export function startMonitor({cache,workers=takeWorkerPeak,runtime=process,now=Date.now,
 repeat=setInterval,cancel=clearInterval}){
 const samples=[],times=new Float64Array(200)
 let last=runtime.cpuUsage(),at=runtime.uptime(),peakWorkers=0
 let starts=0,cacheHits=0
 function record({ms,cache}){
  times[starts++%times.length]=ms
  if(cache)cacheHits++
 }
 function sample(){
  const current=runtime.cpuUsage(),up=runtime.uptime(),elapsed=up-at
  if(elapsed<=0)return
  const delta=current.user-last.user+current.system-last.system
  const cpu=Math.round(Math.max(0,delta)/elapsed/1000)/10
  const memory=runtime.memoryUsage(),count=Math.min(times.length,starts)
  const p95Ms=count?times.slice(0,count).sort()[Math.ceil(count*.95)-1]:null
  const active=workers()
  peakWorkers=Math.max(peakWorkers,active)
  samples.push({at:now(),cpu,rssMiB:mib(memory.rss),heapMiB:mib(memory.heapUsed),
   workers:active,cacheEntries:cache(),starts,cacheHits,p95Ms})
  if(samples.length>capacity)samples.shift()
  last=current
  at=up
  starts=cacheHits=0
 }
 const timer=repeat(sample,intervalSec*1000)
 timer.unref()
 function snapshot(){
  return {uptimeSec:Math.floor(runtime.uptime()),intervalSec,peakWorkers,
   peakRssMiB:mib(runtime.resourceUsage().maxRSS*1024),samples:samples.slice()}
 }
 return {record,snapshot,stop:()=>cancel(timer)}
}
