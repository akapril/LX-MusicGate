import {createHash} from 'node:crypto'
import {failure} from '../shared/diagnostics.js'
import {resolveWithinBudget,waitForLookup} from '../shared/playback-policy.js'
import {enabledScripts} from './lx-scripts.js'
import {selectScript} from './panel-library.mjs'
import {openPublic,isOggStream} from './stream-http.mjs'
import {createLXPort,resolveKuwoDirect} from './stream-port.mjs'

const digest=value=>createHash('sha256').update(value).digest('hex')
const urlTtlMs=15*60*1000
const failTtlMs=10*1000
const hedgeDelayMs=350
const preferHighGraceMs=250
const scriptSliceMs=2500
const qualitySliceMs=1500
const maxCacheEntries=200
// Each speculative lookup uses only one of the eight LX execution slots.
const maxWarmTracks=3

// Cache state and request coalescing belong to one stream configuration.
export function createStreamResolver({getConfig,getProfile,open,history,health,helper}){
 const cache=new Map(),inflight=new Map(),failCache=new Map(),lastQuality=new Map()
 // Reset invalidates results, but running workers still occupy their slots until they settle.
 const warming=new Set()
 const queues=new Map()
 let settings=new AbortController()
 let epoch=0,lastScript='',scriptHash=''

 function currentHash(){
  const cfg=getConfig?.()
  // Panel edits replace the array. Avoid serializing every source for every cache lookup.
  const script=cfg?.mode==='lx'?(cfg.scripts||cfg.script||''):''
  if(script!==lastScript){
   lastScript=script
   scriptHash=Array.isArray(script)?digest(JSON.stringify(enabledScripts(cfg).map(s=>s.script))):script?digest(script):''
  }
  return scriptHash
 }
 function available(){
  const cfg=getConfig?.()
  return cfg?.mode==='lx'&&enabledScripts(cfg).length>0
 }
 function canResolve(source,scripts=enabledScripts(getConfig(),getProfile?.(),source)){
  return scripts.length>0||source==='kw'&&open===openPublic&&enabledScripts(getConfig()).length>1
 }
 function reset(){
  queues.clear()
  cache.clear()
  inflight.clear()
  failCache.clear()
  lastQuality.clear()
  epoch++
  settings.abort()
  settings=new AbortController()
 }

 function cacheKey(row){
  const cfg=getConfig?.()
  return [currentHash(),cfg?.quality||'auto',row.source,row.sourceId,row.refs?.hash||''].join(':')
 }
 function evict(row,url){
  const key=cacheKey(row)
  const hit=cache.get(key)
  if(hit&&hit.url===url){
   cache.delete(key)
   return hit.scriptId
  }
 }

 const qualityRank=['flac24bit','flac','320k','128k']
 function qualityCandidates(cfg,profile,source){
  const declared=profile?.sources?.[source]
  const preferred=cfg?.quality||'auto'
  if(preferred!=='auto')return [preferred]
  if(!Array.isArray(declared)||!declared.length)return ['auto','320k','128k']
  const ordered=qualityRank.filter(q=>declared.includes(q))
  if(!ordered.length)return ['auto']
  const remembered=lastQuality.get(source)
  if(remembered&&ordered.includes(remembered)){
   return [remembered,...ordered.filter(q=>q!==remembered)]
  }
  return ordered
 }
 async function resolveSingle(cfg,profile,row,quality){
  if(cfg.signal.aborted)return null
  const port=createLXPort(open,cfg.onFailure,cfg.signal)
  const id=await selectScript(cfg.script,row,undefined,{quality,profile,port,signal:cfg.signal,maxRequests:32})
  if(id&&id.startsWith('lxurl-')){
   const url=port.lookup(id)
   if(url&&url!==cfg.failedUrl)return {quality,url}
  }
  return null
 }
 async function resolveWithRace(cfg,profile,row,candidates){
  if(candidates.length<=1){
   return resolveSingle(cfg,profile,row,candidates[0])
  }
  const preferred=cfg?.quality||'auto'
  // Fixed quality: no hedge/fallback.
  if(preferred!=='auto')return resolveSingle(cfg,profile,row,candidates[0])
  // Start with the first candidate (highest declared or remembered winner).
  const firstQuality=candidates[0]
  const fallbackQuality=candidates.at(-1)
  if(cfg.serial){
   // Leave time for the low bitrate if a higher one stalls. Wait for the
   // previous worker to exit before allocating another execution slot.
   const order=[firstQuality,fallbackQuality,...candidates.slice(1,-1)]
   for(const q of order.slice(0,-1)){
    const stop=new AbortController()
    const signal=AbortSignal.any([cfg.signal,stop.signal])
    const timer=setTimeout(()=>stop.abort(),qualitySliceMs)
    const hit=await resolveSingle({...cfg,signal},profile,row,q).finally(()=>clearTimeout(timer))
    if(hit||cfg.signal.aborted)return hit
    if(stop.signal.aborted)cfg.onFailure(new DOMException('Quality timed out','TimeoutError'))
   }
   return resolveSingle(cfg,profile,row,order.at(-1))
  }
  let finished=false,hedgeTimer,graceTimer
  const pending=new Map()
  const tryOrder=[firstQuality,fallbackQuality]
  let fallbackWinner=null
  const best=await new Promise(done=>{
   const settle=value=>{
    if(finished)return
    finished=true
    clearTimeout(hedgeTimer)
    clearTimeout(graceTimer)
    cfg.signal.removeEventListener('abort',stop)
    done(value)
   }
   const stop=()=>settle(null)
   cfg.signal.addEventListener('abort',stop,{once:true})
   const launch=q=>{
    if(finished||pending.has(q))return
    const task=resolveSingle(cfg,profile,row,q).then(res=>{
     pending.delete(q)
     if(finished)return
     if(res){
      // Prefer the primary candidate; if the fallback wins first while primary
      // is still in flight, give primary a short grace window to finish.
      if(q===firstQuality){settle(res);return}
      if(!fallbackWinner)fallbackWinner=res
      if(!pending.has(firstQuality)){settle(fallbackWinner);return}
      if(!graceTimer){
       graceTimer=setTimeout(()=>settle(fallbackWinner),preferHighGraceMs)
      }
      return
     }
     if(q===firstQuality&&fallbackWinner){settle(fallbackWinner);return}
     const next=tryOrder.find(x=>x!==q&&!pending.has(x)&&!tried.has(x))
     if(next){tried.add(next);launch(next)}
     else if(pending.size===0)settle(fallbackWinner)
    },()=>{
     pending.delete(q)
     if(finished)return
     if(q===firstQuality&&fallbackWinner){settle(fallbackWinner);return}
     const next=tryOrder.find(x=>x!==q&&!pending.has(x)&&!tried.has(x))
     if(next){tried.add(next);launch(next)}
     else if(pending.size===0)settle(fallbackWinner)
    })
    pending.set(q,task)
   }
   const tried=new Set([firstQuality])
   launch(firstQuality)
   hedgeTimer=setTimeout(()=>{
    if(!finished&&!tried.has(fallbackQuality)){
     tried.add(fallbackQuality)
     launch(fallbackQuality)
    }
   },hedgeDelayMs)
  })
  if(best||cfg.signal.aborted)return best
  // Keep the quick two-way race on normal starts. Only after both miss try
  // intermediate qualities declared by this script, one at a time.
  for(const q of candidates.slice(1,-1)){
   const hit=await resolveSingle(cfg,profile,row,q)
   if(hit)return hit
  }
  return null
 }

 async function attemptScript(cfg,profile,row,candidates,hasBackup){
  if(!hasBackup)return resolveWithRace(cfg,profile,row,candidates)
  // A stalled script must not consume the whole shared resolution deadline.
  const local=new AbortController()
  const signal=AbortSignal.any([cfg.signal,local.signal])
  try{
   const hit=await waitForLookup(signal,Date.now()+scriptSliceMs,()=>
    resolveWithRace({...cfg,signal},profile,row,candidates))
   if(hit===undefined&&!cfg.signal.aborted)throw new DOMException('Script timed out','TimeoutError')
   return hit
  }finally{local.abort()}
 }

 async function resolve(row,options={}){
  const start=Date.now(),info={mode:'resolve'}
  let url
  try{
   url=await resolveUrl(row,options,info)
   return url
  }catch(error){
   info.reason=failure(error)
   throw error
  }finally{
   const reason=url?(isOggStream('',url)?'ogg':''):info.reason||'unavailable'
   history.record(row,start,{url,mode:info.mode,reason})
   if(options.details)Object.assign(options.details,{reason,cacheHit:info.mode==='cache'})
  }
 }
 async function resolveUrl(row,{bypassCache=false,failedUrl,failedScript,prewarm=false},info){
  if(!row||!available())return null
  const cfg=getConfig()
  const scripts=enabledScripts(cfg,getProfile?.(),row.source)
  if(!canResolve(row.source,scripts))return null
  const key=cacheKey(row)
  const hit=cache.get(key)
  if(hit&&hit.until<=Date.now())history.record(row,Date.now(),{url:hit.url,mode:'cache',ok:false,reason:'expired'})
  if(bypassCache&&failedUrl){
   // If another concurrent request already replaced the stale URL, reuse it.
   if(hit&&hit.until>Date.now()&&hit.url!==failedUrl){info.mode='cache';return hit.url}
   if(hit&&hit.url===failedUrl)cache.delete(key)
  }else if(!bypassCache){
   if(hit&&hit.until>Date.now()){info.mode='cache';return hit.url}
   const failedUntil=failCache.get(key)
   if(failedUntil&&failedUntil>Date.now()){info.mode='fail-cache';return null}
  }
  const gen=epoch
  const active=inflight.get(key)
  if(active){
   if(prewarm||!warming.has(active))return active
   const url=await active
   if(url||gen!==epoch)return url
   // A speculative miss must not block playback. Concurrent listeners share the retry.
   return resolveUrl(row,{bypassCache,failedUrl,failedScript},info)
  }
  const miss=()=>{
   if(prewarm||gen!==epoch)return null
   if(failCache.size>=maxCacheEntries)failCache.delete(failCache.keys().next().value)
   failCache.set(key,Date.now()+failTtlMs)
   return null
  }
  const remember=({quality,url,scriptId})=>{
   failCache.delete(key)
   if((cfg?.quality||'auto')==='auto')lastQuality.set(row.source,quality)
   cache.delete(key)
   if(cache.size>=maxCacheEntries)cache.delete(cache.keys().next().value)
   cache.set(key,{url,scriptId,until:Date.now()+urlTtlMs})
   return url
  }
  const activeScripts=new Map()
  const work=resolveWithinBudget(async budget=>{
   const signal=AbortSignal.any([budget,settings.signal])
   if(helper&&row.source==='kw'&&scripts.length){
    const assisted=await helper.resolve(row,cfg.quality||'auto',signal)
    if(gen!==epoch||signal.aborted)return null
    if(assisted?.url&&assisted.url!==failedUrl){
     info.mode='functiongraph'
     return remember(assisted)
    }
   }
   // Domestic fast path for Kuwo (~50-120ms, zero QuickJS worker overhead).
   if(row.source==='kw'&&open===openPublic){
    const fast=await resolveKuwoDirect(row,cfg?.quality||'auto',open,signal)
    if(gen!==epoch||signal.aborted)return null
    if(fast?.url&&fast.url!==failedUrl)return remember(fast)
   }
   const started=Date.now()
   let winner=null,ogg=null
   // selectScript can substitute a declared quality for an unsupported one.
   // Do not let that substitution beat a source that offers the user's choice.
   const compatible=cfg.quality&&cfg.quality!=='auto'
    ?scripts.filter(s=>s.profile?.sources?.[row.source]?.includes(cfg.quality)):scripts
   const ordered=health.order(row.source,compatible.length?compatible:scripts)
   // Move a script whose URL was rejected to the end of this refresh only.
   if(failedScript)ordered.sort((a,b)=>Number(a.id===failedScript)-Number(b.id===failedScript))
   // Spend the two foreground worker slots on different sources when possible.
   // Never multiply the number of script attempts by a parallel quality race.
   const serial=prewarm||ordered.length>1
   let next=0
   const launch=()=>{
    const entry=ordered[next++]
    const {script,profile}=entry
    const candidates=qualityCandidates(cfg,profile,row.source)
    const state={start:Date.now()}
    const onFailure=error=>{
     if(!signal.aborted&&failure(error)==='timeout')info.reason=state.reason='timeout'
    }
    state.result=attemptScript({...cfg,script,onFailure,signal,failedUrl,serial},profile,row,candidates,next<ordered.length)
     .catch(onFailure).then(hit=>({entry,hit}))
    activeScripts.set(entry,state)
   }
   if(ordered.length)launch()
   while(activeScripts.size){
    const pending=Array.from(activeScripts.values(),s=>s.result)
    let timer
    if(!prewarm&&pending.length===1&&next<ordered.length){
     pending.push(new Promise(resolve=>{timer=setTimeout(resolve,hedgeDelayMs)}))
    }
    const result=await Promise.race(pending).finally(()=>clearTimeout(timer))
    if(gen!==epoch||signal.aborted)return null
    if(!result){launch();continue}
    const {entry,hit}=result
    const {start,reason}=activeScripts.get(entry)
    activeScripts.delete(entry)
    // A superseded script is cancelled by the shared budget, not marked failed.
    if(!prewarm)health.record(row.source,entry,!!hit,{ms:Date.now()-start,reason})
    if(hit){
     hit.scriptId=entry.id
     if(!isOggStream('',hit.url)){winner=hit;break}
     ogg??=hit
    }
    if(next<ordered.length)launch()
   }
   if(winner&&ogg)history.record(row,started,{url:ogg.url,mode:'resolve',reason:'ogg',ok:false})
   winner??=ogg
   if(gen!==epoch)return null
   return winner?remember(winner):miss()
  },()=>{
   info.reason='timeout'
   if(!prewarm&&gen===epoch)for(const [entry,{start}] of activeScripts){
    health.record(row.source,entry,false,{ms:Date.now()-start,reason:'timeout'})
   }
   return miss()
  }).finally(()=>{
   if(inflight.get(key)===work)inflight.delete(key)
   if(warming.delete(work)&&queues.size)queueMicrotask(drain)
  })
  if(prewarm)warming.add(work)
  inflight.set(key,work)
  return work
 }
 // One short queue per listener account. Rotate accounts on every attempt
 // and replace pending rows immediately when the listener skips to a new song.
 function queueWarm(user,rows){
  queues.delete(user)
  if(!rows.length)return
  if(queues.size>=16)queues.delete(queues.keys().next().value)
  queues.set(user,{rows,until:Date.now()+15000})
  drain()
 }
 function drain(){
  while(queues.size&&warming.size<maxWarmTracks){
   const [user,batch]=queues.entries().next().value
   queues.delete(user)
   if(batch.until<=Date.now())continue
   const row=batch.rows.shift()
   if(batch.rows.length)queues.set(user,batch)
   warm(row)
  }
 }
 function warm(row,backup){
  if(!available()||!row||warming.size>=maxWarmTracks)return
  const key=cacheKey(row)
  const hit=cache.get(key)
  if((hit&&hit.until>Date.now())||inflight.has(key))return
  const failedUntil=failCache.get(key)
  if(failedUntil&&failedUntil>Date.now())return warm(backup)
  const gen=epoch
  void resolve(row,{prewarm:true}).then(url=>{
   if(!url&&backup&&gen===epoch)warm(backup)
  }).catch(()=>{})
 }

 function cacheStats(){
  return {cache:cache.size,failCache:failCache.size}
 }
 return {available,canResolve,reset,resolve,warm,queueWarm,cacheStats,evict}
}
