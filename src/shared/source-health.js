import {validPlatform} from './lx-platforms.js'
import {label} from './diagnostics.js'

const windowMs=60000,cooldownMs=60000,threshold=3,maxEntries=256
const keyOf=(source,entry)=>JSON.stringify([source,entry.id,entry.updatedAt])

// Callers provide enabled scripts in manual priority order and one result per script attempt.
export function createSourceHealth({now=Date.now,adaptive=false}={}){
 const states=new Map()
 // Keep platform-specific foreground timings separate from lifetime diagnostics.
 const recent=new Map()
 function penalty(source,entry,time){
  const rows=recent.get(keyOf(source,entry))
  if(!rows)return 0
  let n=0,cost=0
  for(const row of rows)if(row.at>time-300000){
   n++
   cost+=row.ok?Math.min(row.ms,6500):4000
  }
  // Give new and normally fast sources their configured priority. Quantize
  // larger differences so a few milliseconds cannot continually reorder them.
  return n<3?0:Math.max(0,Math.floor(cost/n/250)-1)
 }
 // Independent of cooldown: a subsequent success should not erase failure rates.
 const samples=new Map()
 const scriptKey=entry=>JSON.stringify([entry.id,entry.updatedAt])
 function summary(entry){
  const rows=samples.get(scriptKey(entry))
  if(!rows?.length)return null
  return {total:rows.length,successes:rows.filter(r=>r.ok).length,
   avgMs:Math.round(rows.reduce((sum,r)=>sum+r.ms,0)/rows.length),
   lastFailure:rows.findLast(r=>!r.ok)?.reason||null}
 }
 function current(key,time){
  const state=states.get(key)
  if(!state)return
  if(state.until>time)return state
  if(!state.until){
   state.times=state.times.filter(at=>at>time-windowMs)
   if(state.times.length)return state
  }
  states.delete(key)
 }
 function record(source,entry,ok,{ms,reason}={}){
  if(!validPlatform(source)||typeof entry?.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(entry.id))return
  if(Number.isFinite(ms)){
   if(adaptive){
    const key=keyOf(source,entry),recentRows=recent.get(key)||[]
    recentRows.push({at:now(),ok,ms:Math.max(0,ms)})
    if(recentRows.length>12)recentRows.shift()
    recent.delete(key)
    recent.set(key,recentRows)
    if(recent.size>maxEntries)recent.delete(recent.keys().next().value)
   }
   const id=scriptKey(entry)
   const rows=samples.get(id)||[]
   rows.push({ok,ms:Math.max(0,ms),reason:['timeout','expired','ogg'].includes(reason)?reason:'unavailable'})
   if(rows.length>100)rows.shift()
   samples.delete(id)
   samples.set(id,rows)
   if(samples.size>maxEntries)samples.delete(samples.keys().next().value)
  }
  const key=keyOf(source,entry)
  if(ok){states.delete(key);return}
  const time=now()
  const state=current(key,time)||{source,scriptId:entry.id,times:[],until:0}
  // A failed last-resort attempt must not keep extending the cooldown.
  if(state.until)return
  state.times.push(time)
  if(state.times.length>=threshold)state.until=time+cooldownMs
  states.delete(key)
  states.set(key,state)
  if(states.size>maxEntries)states.delete(states.keys().next().value)
 }
 function order(source,entries){
  const time=now(),ready=[],deferred=[]
  for(const entry of entries){
   if(current(keyOf(source,entry),time)?.until)deferred.push(entry)
   else ready.push(entry)
  }
  if(adaptive&&ready.length>1)ready.sort((a,b)=>penalty(source,a,time)-penalty(source,b,time))
  return ready.concat(deferred)
 }
 function snapshot(entries){
  const time=now(),rows=[]
  for(const key of states.keys()){
   const state=current(key,time)
   if(!state)continue
   const entry=entries?.find(item=>keyOf(state.source,item)===key)
   if(entries&&!entry)continue
   const name=label(entry?.name)
   rows.push({source:state.source,scriptId:state.scriptId,...(name?{name}:{}),failures:state.times.length,
    remainingMs:Math.max(0,state.until-time)})
  }
  return rows
 }
 return {order,record,snapshot,summary,reset(){states.clear();recent.clear()}}
}
