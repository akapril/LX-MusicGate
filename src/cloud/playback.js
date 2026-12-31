import {createHistory,createPlaybackStats,audioDetails,failure} from '../shared/diagnostics.js'
import {createSourceHealth} from '../shared/source-health.js'
import {resolveWithinBudget} from '../shared/playback-policy.js'
import {scriptList,enabledScripts} from '../lx/lx-scripts.js'
import {resolveWasmLX,isSafePublicHttpUrl,hydrateHostCircuit,setCircuitTripHandler} from './cloud-lx-wasm.js'
import {sourceRank,validPlatform} from '../shared/lx-platforms.js'
import {stripParens,matchesFallbackTrack,storedFallbackTracks,versionSignature} from '../shared/track-match.js'
import {searchAll} from './search.js'
import {functionGraph} from './functiongraph.js'

function isOggUrl(url,ct=''){
 const m=String(ct).split(';')[0].trim().toLowerCase()
 if(m==='audio/ogg'||m==='audio/x-ogg'||m==='application/ogg')return true
 try{const p=new URL(url).pathname.toLowerCase();return p.endsWith('.ogg')||p.endsWith('.oga')}catch{return false}
}

function isKuwoUrlExpired(rawUrl,maxAgeSec=6600){
 if(typeof rawUrl!=='string')return false
 try{
  const u=new URL(rawUrl)
  if(!/(?:^|\.)kuwo\.cn$/i.test(u.hostname))return false
  const m=/^\/[0-9a-f]{32}\/([0-9a-f]{8})\//i.exec(u.pathname)
  if(!m)return false
  const signedAt=parseInt(m[1],16)
  if(!Number.isFinite(signedAt)||signedAt<=1600000000)return false
  return Math.floor(Date.now()/1000)-signedAt>maxAgeSec
 }catch{return false}
}

let scriptCache={}
let circuitHydratedAt=0
const memUrlCache=new Map()
export async function ensureCircuitHydrated(db,ctx){
 if(circuitHydratedAt&&Date.now()-circuitHydratedAt<5*60*1000)return
 circuitHydratedAt=Date.now()
 setCircuitTripHandler((host,skipUntil)=>{
  const p=db.prepare('INSERT OR REPLACE INTO track_cache(key,url,quality,expiresAt) VALUES(?,?,?,?)')
   .bind('__circuit__:'+host,'1','hard',skipUntil).run().catch(()=>{})
  if(ctx?.waitUntil)ctx.waitUntil(p)
 })
 try{
  const now=Date.now()
  const {results}=await db.prepare("SELECT key,expiresAt FROM track_cache WHERE key GLOB '__circuit__:*' AND expiresAt>?").bind(now).all()
  if(results?.length){
   hydrateHostCircuit(results.map(r=>({host:r.key.slice('__circuit__:'.length),skipUntil:r.expiresAt})))
  }
 }catch{}
}

export async function getActiveScript(db,fresh=false){
 if(!fresh&&scriptCache.db===db){
  if(scriptCache.pending)return scriptCache.pending
  if(scriptCache.until>Date.now()&&scriptCache.val)return scriptCache.val
 }
 // A refresh or cache clear replaces the slot before old reads can populate it.
 const slot={db,pending:readScript(db)}
 scriptCache=slot
 try{
  slot.val=await slot.pending
  slot.until=Date.now()+60*1000
  return slot.val
 }finally{delete slot.pending}
}

async function readScript(db){
 const {results}=await db.prepare("SELECT * FROM lx_scripts WHERE id IN ('active','scripts')").all()
 const row=results.find(r=>r.id==='active')
 const saved=results.find(r=>r.id==='scripts')
 const parsed=row?{...row,profile:row.profile?JSON.parse(row.profile):null}:null
 if(parsed&&saved){
  parsed.scripts=scriptList({scripts:JSON.parse(saved.script)})
  parsed.scriptsRevision=saved.updatedAt
 }
 return parsed
}

const inflightResolve=new Map()
const inflightUrlReads=new Map()
const failCache=new Map()
export const history=createHistory()
export const playback=createPlaybackStats()
export const sourceHealth=createSourceHealth()
let cacheGeneration=0

export function clearPlaybackCache(){
 cacheGeneration++
 inflightResolve.clear()
 inflightUrlReads.clear()
 scriptCache={}
 memUrlCache.clear()
 failCache.clear()
}
export function playbackCacheStats(){
 return {memUrlCache:memUrlCache.size,failCache:failCache.size}
}
function recordingKey(row){
 return [versionSignature(row.title),row.source,row.sourceId].join(':')
}
function cachePrefix(){
 const scope=functionGraph()?.scope
 return scope?'v2-fg-'+scope:'v2'
}
export function hasRecentFailure(row,now){
 const prefix=cachePrefix()+':',suffix=':'+recordingKey(row)
 for(const [key,value] of failCache){
  if(value?.until>now&&key.startsWith(prefix)&&key.endsWith(suffix))return true
 }
 return false
}
function cacheKeyFor(cfg,row){
 // Older entries may hold a fallback URL from a different recording.
 return [cachePrefix(),cfg.updatedAt||'fast',cfg.quality||'auto',recordingKey(row)].join(':')
}
export async function evictTrackUrl(db,row,failedUrl){
 const cfg=await getActiveScript(db)
 if(!cfg)return
 const key=cacheKeyFor(cfg,row)
 inflightUrlReads.delete(key)
 if(memUrlCache.get(key)?.url===failedUrl)memUrlCache.delete(key)
 // Concurrent listeners may already have saved a replacement.
 await db.prepare('DELETE FROM track_cache WHERE key=? AND url=?').bind(key,failedUrl).run()
}

function cacheUrl(key,url,until){
 failCache.delete(key)
 memUrlCache.set(key,{url,until})
 if(memUrlCache.size>500)memUrlCache.delete(memUrlCache.keys().next().value)
}

// Keep D1 reads separate so a forced refresh can skip them and still share a resolver.
function readTrackUrl(db,key,row,memHit){
 const pending=inflightUrlReads.get(key)
 if(pending&&pending.db===db)return pending.promise
 const slot={db}
 slot.promise=db.prepare('SELECT url,expiresAt FROM track_cache WHERE key=?').bind(key).first()
  .then(cached=>{
   if(!cached||inflightUrlReads.get(key)!==slot)return null
   if(cached.expiresAt>Date.now()&&!isKuwoUrlExpired(cached.url)&&!isOggUrl(cached.url)){
    cacheUrl(key,cached.url,cached.expiresAt)
    return {url:cached.url,src:'lx-cache'}
   }
   if(!memHit)history.record(row,Date.now(),{url:cached.url,mode:'lx-cache',ok:false,reason:isOggUrl(cached.url)?'ogg':'expired'})
  })
  .finally(()=>{if(inflightUrlReads.get(key)===slot)inflightUrlReads.delete(key)})
 inflightUrlReads.set(key,slot)
 return slot.promise
}

export async function resolveWithFallback(db,row,ctx,options={}){
 const start=Date.now()
 let result
 try{
  result=await resolveUrl(db,row,ctx,options)
  return result
 }catch(error){
  result={reason:failure(error)}
  throw error
 }finally{
  history.record(row,start,{url:result?.url,mode:result?.src||'lx-wasm',reason:result?.reason})
 }
}
async function resolveUrl(db,row,ctx,{prewarm=false,bypassCache=false,failedUrl}={}){
 const generation=cacheGeneration
 const [cfg]=await Promise.all([getActiveScript(db),ensureCircuitHydrated(db,ctx)])
 if(generation!==cacheGeneration)return {url:null,reason:'skipped'}
 if(!cfg?.script)return {url:null,reason:'unavailable'}
 const helper=functionGraph()
 const quality=cfg?.quality||'auto'
 const cacheKey=cacheKeyFor(cfg,row)
 const memHit=(!bypassCache||failedUrl)&&memUrlCache.get(cacheKey)
 if(memHit&&memHit.url!==failedUrl&&memHit.until>Date.now()&&!isKuwoUrlExpired(memHit.url)&&!isOggUrl(memHit.url))return {url:memHit.url,src:'lx-mem'}
 if(memHit){
  history.record(row,Date.now(),{url:memHit.url,mode:'lx-mem',ok:false,reason:isOggUrl(memHit.url)?'ogg':'expired'})
  memUrlCache.delete(cacheKey)
 }
 if(inflightResolve.has(cacheKey))return inflightResolve.get(cacheKey)
 if(!bypassCache){
  if(prewarm&&(inflightResolve.size||inflightUrlReads.size&&!inflightUrlReads.has(cacheKey)))return {url:null,reason:'skipped'}
  const cached=await readTrackUrl(db,cacheKey,row,memHit)
  if(generation!==cacheGeneration)return {url:null,reason:'skipped'}
  if(cached)return cached
  // A refresh may have completed while D1 was returning an older snapshot.
  const newer=memUrlCache.get(cacheKey)
  if(newer&&newer.until>Date.now())return {url:newer.url,src:'lx-mem'}
  const failed=failCache.get(cacheKey)
  if(failed&&failed.until>Date.now())return {url:null,src:'fail-cache',reason:failed.reason||'unavailable'}
 }
 if(inflightResolve.has(cacheKey))return inflightResolve.get(cacheKey)
 // Never let background prewarm compete with an active user request or storm upstream APIs.
 if(prewarm&&inflightResolve.size>=1)return {url:null,reason:'skipped'}

 const saveCache=(url,q)=>{
  if(generation!==cacheGeneration||isKuwoUrlExpired(url)||isOggUrl(url))return
  const exp=Date.now()+15*60*1000
  inflightUrlReads.delete(cacheKey)
  cacheUrl(cacheKey,url,exp)
  const p=db.prepare('INSERT OR REPLACE INTO track_cache(key,url,quality,expiresAt) VALUES(?,?,?,?)').bind(cacheKey,url,q||'',exp).run().catch(()=>{})
  if(ctx?.waitUntil)ctx.waitUntil(p)
  else return p
 }
 const rememberFail=reason=>{
  if(generation===cacheGeneration&&!prewarm){
   const ttl=reason==='timeout'||failedUrl?10*1000:reason==='unavailable'&&row.source!=='kw'?30*1000:5*60*1000
   failCache.set(cacheKey,{until:Date.now()+ttl,reason})
   if(failCache.size>500)failCache.delete(failCache.keys().next().value)
  }
  return {url:null,reason}
 }

 const activeEntries=new Map()
 const work=resolveWithinBudget(async signal=>{
  const stopped=()=>signal.aborted||generation!==cacheGeneration
  let missing='unavailable'
  const tryOne=async target=>{
   let oggHit=null,expiredHit=null
   const entries=enabledScripts(cfg,cfg.profile,target.source)
   // Try once per eligible recording. The helper receives no script and
   // neither a hit nor a miss is an attempt by any of the local scripts.
   if(helper&&target.source==='kw'&&entries.length&&!stopped()){
    const hit=await helper.resolve(target,quality,signal)
    if(stopped())return null
    if(hit&&hit.url!==failedUrl&&isSafePublicHttpUrl(hit.url)&&!isKuwoUrlExpired(hit.url)&&!isOggUrl(hit.url))
     return {...hit,src:'functiongraph'}
   }
   for(const entry of sourceHealth.order(target.source,entries)){
    if(stopped())return null
    const declared=entry.profile?.sources?.[target.source]
    if(target.source==='wy'&&!declared?.length)continue
    const start=Date.now()
    let reason
    const onTrace=trace=>{if(trace.err&&/timeout|abort/i.test(trace.err))missing=reason='timeout'}
    const qs=quality!=='auto'?[quality]:(Array.isArray(declared)&&declared.length?(declared.includes('128k')?['128k',...declared.filter(q=>q==='320k'||q==='flac')]:[declared[0]]):['128k'])
    for(let i=0;i<qs.length;i++){
     const q=qs[i]
     const started=Date.now()
     activeEntries.set(target.source,{entry,start})
     const url=await resolveWasmLX(entry.script,target,{quality:q,maxRequests:20,timeoutMs:2500,onTrace,signal}).catch(()=>null)
     activeEntries.delete(target.source)
     if(stopped())return null
     if(failedUrl&&url===failedUrl)continue
     if(!url){if(quality==='auto'&&i===0)break;continue}
     const expired=isKuwoUrlExpired(url)
     if(!expired&&!isOggUrl(url)){
      if(!prewarm)sourceHealth.record(target.source,entry,true,{ms:Date.now()-start})
      return {url,quality:q}
     }
     reason=expired?'expired':'ogg'
     history.record(target,started,{url,mode:'lx-wasm',ok:false,reason})
     if(expired){expiredHit={url,quality:q,expired:true};continue}
     if(!oggHit)oggHit={url,quality:q,ogg:true}
    }
    if(!prewarm)sourceHealth.record(target.source,entry,false,{ms:Date.now()-start,reason})
   }
   return oggHit||expiredHit
  }
  if(row.source==='kw'){
   const primary=await tryOne(row)
   if(stopped())return {url:null,reason:'skipped'}
   if(primary?.url&&!primary.ogg&&!primary.expired){
    await saveCache(primary.url,primary.quality)
    return {url:primary.url,src:primary.src||'lx-wasm'}
   }
   // If kw missed and merged search already attached alternate platforms, try them before giving up.
   for(const alt of storedFallbackTracks(row).slice(0,2)){
    const fb=await tryOne(alt)
    if(stopped())return {url:null,reason:'skipped'}
    if(fb?.url&&!fb.ogg&&!fb.expired){
     await saveCache(fb.url,fb.quality)
     return {url:fb.url,src:fb.src||'lx-wasm-'+alt.source}
    }
   }
   if(primary?.ogg)return rememberFail('ogg')
   if(primary?.expired)return rememberFail('expired')
   return rememberFail(missing)
  }
  // For tx/kg/wy/mg, race primary resolve against stored or multi-platform exact-match fallback.
  let sawOgg=false,sawExpired=false
  const pPrimary=tryOne(row).then(r=>{
   if(r?.url&&!r.ogg&&!r.expired)return {url:r.url,quality:r.quality,src:'lx-wasm'}
   if(r?.ogg)sawOgg=true
   if(r?.expired)sawExpired=true
   return Promise.reject()
  })
  const pFallback=(async()=>{
   const declared=enabledScripts(cfg,cfg.profile).flatMap(s=>Object.keys(s.profile?.sources||{}))
   const pool=Array.isArray(cfg.providers)?cfg.providers:[...new Set(['kw','tx','kg',...declared])]
   const others=pool.filter(s=>validPlatform(s)&&s!==row.source&&enabledScripts(cfg,cfg.profile,s).length)
   const tried=new Set()
   const tryCandidates=async list=>{
    for(const candidate of list){
     if(stopped())break
     const cid=candidate.source+':'+candidate.sourceId
     if(tried.has(cid))continue
     tried.add(cid)
     const fb=await tryOne(candidate)
     if(fb?.url&&!fb.ogg&&!fb.expired)return {url:fb.url,quality:fb.quality,src:fb.src||'lx-wasm-'+candidate.source}
     if(fb?.ogg)sawOgg=true
     if(fb?.expired)sawExpired=true
    }
    return null
   }
   const stored=storedFallbackTracks(row)
    .filter(a=>a.source!==row.source&&enabledScripts(cfg,cfg.profile,a.source).length)
    .sort((a,b)=>(sourceRank[a.source]??9)-(sourceRank[b.source]??9))
    .slice(0,2)
   const storedHit=await tryCandidates(stored)
   if(storedHit)return storedHit
   if(!stopped()&&others.length){
    const q=((stripParens(row.title)||row.title)+' '+(stripParens(row.artist)||row.artist||'')).trim()
    const list=await searchAll(q,others)
    if(Array.isArray(list)){
     const matched=list.filter(c=>others.includes(c?.source)&&c.sourceId&&matchesFallbackTrack(row,c)&&!tried.has(c.source+':'+c.sourceId))
      .sort((a,b)=>(sourceRank[a.source]??9)-(sourceRank[b.source]??9))
      .slice(0,2)
     const searchHit=await tryCandidates(matched)
     if(searchHit)return searchHit
    }
   }
   return Promise.reject()
  })()
  const winner=await Promise.any([pPrimary,pFallback]).catch(()=>null)
  if(stopped())return {url:null,reason:'skipped'}
  if(winner?.url){
   await saveCache(winner.url,winner.quality)
   return {url:winner.url,src:winner.src}
  }
  if(sawOgg)return rememberFail('ogg')
  if(sawExpired)return rememberFail('expired')
  return rememberFail(missing)
 },()=>{
  if(!prewarm&&generation===cacheGeneration){
   for(const [source,{entry,start}] of activeEntries)sourceHealth.record(source,entry,false,{ms:Date.now()-start,reason:'timeout'})
  }
  return rememberFail('timeout')
 }).finally(()=>{
  if(inflightResolve.get(cacheKey)===work)inflightResolve.delete(cacheKey)
 })

 inflightResolve.set(cacheKey,work)
 return work
}

export async function checkAudio(db,row){
 const result=await resolveWithFallback(db,row,null,{bypassCache:true})
 if(!result.url)return {reason:result.reason}
 let url=result.url
 try{
  const signal=AbortSignal.timeout(8000)
  let res
  for(let hop=0;hop<=3;hop++){
   if(!isSafePublicHttpUrl(url))return {reason:'unavailable'}
   res=await fetch(url,{headers:{Range:'bytes=0-2047'},redirect:'manual',signal})
   if(![301,302,303,307,308].includes(res.status)||!res.headers.has('location')||hop===3)break
   await res.body?.cancel()
   url=new URL(res.headers.get('location'),url).href
  }
  const details=audioDetails(url,res.status,res.headers.get('content-type'))
  const reader=res.body?.getReader()
  try{
   if([403,410].includes(res.status))return {...details,reason:'expired'}
   if(![200,206].includes(res.status)||!reader||!details.contentType)return {...details,reason:'upstream'}
   const {value}=await reader.read()
   const prefix=new TextDecoder().decode(value?.subarray(0,128))
   if(isOggUrl(url,details.contentType)||prefix.startsWith('OggS'))return {...details,reason:'ogg'}
   const ok=!!value?.length&&!/^\s*[<{]/.test(prefix)
   return {...details,ok,reason:ok?'':'upstream'}
  }finally{await reader?.cancel().catch(()=>{})}
 }catch(error){return {url,reason:failure(error)}}
}
