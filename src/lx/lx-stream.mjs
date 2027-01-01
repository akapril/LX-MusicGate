import {stripParens,matchesFallbackTrack,storedFallbackTracks} from '../shared/track-match.js'
import {isIP} from 'node:net'
import {isPublic} from './source-import.mjs'
import {toDirectHttpsUrl} from '../shared/playback-url.js'
import {sourceRank as rank,validPlatform} from '../shared/lx-platforms.js'
import {createHistory,createPlaybackStats,probeTrack,audioDetails,failure} from '../shared/diagnostics.js'
import {createSourceHealth} from '../shared/source-health.js'
import {waitForLookup} from '../shared/playback-policy.js'
import {enabledScripts} from './lx-scripts.js'
import {parsePublicUrl,openPublic,followPublic,maxRedirects,readLimited,isAudioMime,isHtmlLike,isOggStream,pickAudioContentType} from './stream-http.mjs'
import {getHostCircuit,resetHostCircuit} from './stream-port.mjs'
import {createStreamProxy,privateHeaders} from './stream-proxy.mjs'
import {createStreamResolver} from './stream-resolver.mjs'

export {openPublic,followPublic,isAudioMime,pickAudioContentType,getHostCircuit,resetHostCircuit}
export {parsePublicUrl} from './stream-http.mjs'
export {createLXPort} from './stream-port.mjs'
export {transcodeOggToMp3} from './stream-proxy.mjs'

const modes=['proxy','redirect','auto']
const musicCdn=/(?:^|\.)(?:kuwo\.cn|qqmusic\.qq\.com|kugou\.com|music\.126\.net|migu\.cn)$/i

function redirectTarget(req,target,mode){
 if(mode==='proxy'||!['GET','HEAD'].includes(req.method))return
 const https=toDirectHttpsUrl(target)
 if(!https)return
 try{
  const {url,host}=parsePublicUrl(https)
  const family=isIP(host)
  if(family&&!isPublic({address:host,family})||host.endsWith('.')||/\.ts\.net$/i.test(host))return
  if(mode==='auto'){
   // Avoid a speculative CDN connection for ordinary starts. Keep byte probes,
   // seeks, clients sensitive to redirects and custom endpoints on the NAS.
   const range=req.headers.get('range')
   if(req.method!=='GET'||range&&range!=='bytes=0-'||req.headers.has('if-range')||
      /CFNetwork|AVFoundation|iPhone|iPad|iPod|AppleCoreMedia/i.test(req.headers.get('user-agent')||''))return
   if(https!==target||url.port||!musicCdn.test(host)||/\.(ogg|oga|opus)$/i.test(url.pathname))return
  }
  return https
 }catch{return}
}

export function createLXStream({monitorFactory,getConfig,getProfile,enabled=false,mode='proxy',open=openPublic,persist,fallbackSearch,transcodeOgg=true,ffmpegPath,helper}={}){
 let streamMode=modes.includes(mode)?mode:'proxy'
 const history=createHistory()
 const health=createSourceHealth({adaptive:true})
 const {available,canResolve,reset,resolve,warm:preload,queueWarm,cacheStats,evict}=createStreamResolver({getConfig,getProfile,open,history,health,helper})
 const monitor=monitorFactory?.({cache:()=>cacheStats().cache})
 const playback=createPlaybackStats(Date.now,monitor?.record)
 const {proxyOnce,finalizeOgg}=createStreamProxy({open,transcodeOgg,ffmpegPath})
 function playableAlternatives(row){
  return storedFallbackTracks(row).filter(item=>canResolve(item.source))
   .sort((a,b)=>(rank[a.source]??9)-(rank[b.source]??9)).slice(0,2)
 }
 function warm(row){
  if(!enabled||!row||!available())return
  // Never issue a catalog search just for speculative playback.
  const [backup]=playableAlternatives(row)
  if(canResolve(row.source))preload(row,backup)
  else preload(backup)
 }
 function warmNext(rows,user){
  if(!enabled||!available())return
  const upcoming=[],backups=[]
  for(const row of rows.slice(0,5)){
   const [backup]=playableAlternatives(row)
   if(canResolve(row.source)){
    upcoming.push(row)
    if(backup&&upcoming.length<=2)backups.push(backup)
   }else if(backup)upcoming.push(backup)
  }
  // Give the next two songs and their verified alternatives the first slots.
  queueWarm(user,[...upcoming.slice(0,2),...backups,...upcoming.slice(2)])
 }
 function diagnostics(){
  return {circuit:getHostCircuit(),logs:history.read(),cache:cacheStats(),playback:playback.snapshot(),
   health:health.snapshot(enabledScripts(getConfig?.(),getProfile?.()))}
 }
 function state(){
  const ok=available()
  return {lxStreamAvailable:ok,lxStream:ok&&enabled,lxStreamMode:streamMode}
 }
 function set(nextEnabled,nextMode){
  if(typeof nextEnabled!=='boolean')return null
  const normalizedMode=modes.includes(nextMode)?nextMode:streamMode
  if(nextEnabled&&!available())return null
  persist?.({enabled:nextEnabled,mode:normalizedMode})
  enabled=nextEnabled
  streamMode=normalizedMode
  reset()
  return state()
 }

 async function findFallbackRows(row,items){
  if(items.length)return items
  if(!fallbackSearch||!row?.title||!row.artist)return []
  try{
   const cfg=getConfig?.()
   const declared=enabledScripts(cfg,getProfile?.()).flatMap(s=>Object.keys(s.profile?.sources||{}))
   const pool=cfg?.providers||[...new Set(['kw','tx','kg',...declared])]
   const others=pool.filter(s=>validPlatform(s)&&s!==row.source&&canResolve(s))
   if(!others.length)return []
   const q=(stripParens(row.title)||row.title)+' '+(stripParens(row.artist)||row.artist||'')
   const list=await fallbackSearch(q.trim(),others)
   if(!Array.isArray(list))return []
   const matches=list.filter(item=>others.includes(item?.source)&&item.sourceId&&matchesFallbackTrack(row,item))
   // Prefer kw first because it resolves fastest and most reliably.
   matches.sort((a,b)=>(rank[a.source]??9)-(rank[b.source]??9))
   return matches.slice(0,2)
  }catch{return []}
 }

 async function tryPlayRow(req,row,{sample,canRedirect=false,sourceLabel='lx-stream',allowOgg=true,deferOgg=false,finished}){
  let lastUrl,failedScript
  const details={}
  const selected=response=>{
   if(!finished?.()){
    sample.cacheHit=details.cacheHit
    sample.fallback=sourceLabel.startsWith('lx-stream-fallback-')
   }
   return response
  }
  for(let attempt=0;attempt<2;attempt++){
   if(finished?.()||(sample.audioDeadline!=null&&sample.audioDeadline<=Date.now()))return null
   if(req.signal?.aborted)return new Response(null,{status:499,headers:privateHeaders})
   if(attempt){
    if(sample.retried)return null
    sample.retried=true
   }
   const targetUrl=await waitForLookup(req.signal,sample.audioDeadline,()=>
    resolve(row,{details,bypassCache:attempt>0,failedUrl:lastUrl,failedScript}))
   if(req.signal?.aborted)return new Response(null,{status:499,headers:privateHeaders})
   if(!targetUrl||targetUrl===lastUrl||finished?.())return null
   lastUrl=targetUrl
   const directHttps=canRedirect&&redirectTarget(req,targetUrl,streamMode)
   if(directHttps){
    return selected(new Response(null,{status:302,headers:{...privateHeaders,Location:directHttps,'Content-Length':'0','X-LX-Source':sourceLabel}}))
   }
   const started=Date.now()
   try{
    sample.audioDeadline??=started+8000
    const result=await proxyOnce(req,targetUrl,{allowOgg,deferOgg,timeoutMs:sample.audioDeadline-started})
    if(result instanceof Response){
     if(result.headers.get('X-LX-Source')!=='lx-stream-transcode')result.headers.set('X-LX-Source',sourceLabel)
     return selected(result)
    }
    const reason=result?.isOgg||result?.deferredOgg?'ogg':[403,410].includes(result.status)?'expired':'upstream'
    history.record(row,started,{url:targetUrl,mode:'proxy',ok:!!result?.deferredOgg,reason})
    if(result?.deferredOgg)return selected(result)
    if(result?.isOgg)return null
    if(!result.retryable)return null
    failedScript=evict(row,targetUrl)
   }catch(error){
    if(req.signal?.aborted)return new Response(null,{status:499,headers:privateHeaders})
    history.record(row,started,{url:targetUrl,mode:'proxy',ok:false,reason:failure(error)})
    return null
   }
  }
  return null
 }

 async function stream(req,row,{canRedirect=false,onFallback}={}){
  if(!enabled||!available()||!row)return null
  return playback.measure(req,sample=>play(req,row,canRedirect,sample,onFallback))
 }

 async function play(req,row,canRedirect,sample,onFallback){
  sample.audioDeadline??=Date.now()+8000
  const stored=playableAlternatives(row)
  const alternatives=async(signal=req.signal)=>await waitForLookup(signal,sample.audioDeadline,()=>findFallbackRows(row,stored))||[]
  const skipPrimary=!enabledScripts(getConfig(),getProfile?.(),row.source).length
  const range=req.headers.get('range')
  const seek=req.headers.has('if-range')||range&&!/^bytes=0-/i.test(range)
  function remember(alt,res){
   if(!onFallback||stored.length||seek||req.method==='HEAD'||req.signal.aborted||(!res.ok&&res.status!==302))return
   // A redirect confirms resolution only. Never persist the returned URL.
   try{onFallback(alt)}catch{}
  }
  const hedgeFallback=!skipPrimary&&!seek&&req.method!=='HEAD'&&(stored.length>0||!!fallbackSearch)
  if(!hedgeFallback){
   let deferredOgg=null
   const primary=skipPrimary?null:await tryPlayRow(req,row,{sample,canRedirect,sourceLabel:'lx-stream',deferOgg:true})
   if(primary instanceof Response)return primary
   if(primary?.deferredOgg)deferredOgg=primary
   if(req.signal?.aborted){deferredOgg?.res?.destroy?.();return new Response(null,{status:499,headers:privateHeaders})}
   for(const alt of await alternatives()){
    if(req.signal?.aborted){deferredOgg?.res?.destroy?.();return new Response(null,{status:499,headers:privateHeaders})}
    const res=await tryPlayRow(req,alt,{sample,canRedirect,sourceLabel:'lx-stream-fallback-'+alt.source,allowOgg:!deferredOgg}).catch(()=>null)
    if(res instanceof Response){
     deferredOgg?.res?.destroy?.()
     remember(alt,res)
     return res
    }
   }
   if(deferredOgg)return finalizeOgg(req,deferredOgg,Math.max(1,sample.audioDeadline-Date.now()))
   return null
  }
  return await new Promise(done=>{
   let settled=false,deferredOgg=null,primaryDone=false,fallbackStarted=false,fallbackDone=false,hedgeTimer
   // Only abort the losing audio connection and its listener. The resolver
   // coalesces requests across users and may still have other listeners.
   const branch=()=>{
    const stop=new AbortController()
    const signal=AbortSignal.any([req.signal,stop.signal])
    return {stop,signal,method:req.method,headers:req.headers}
   }
   const primary=branch(),backup=branch()
   const finished=()=>settled
   const cleanupDeferred=()=>{try{deferredOgg?.res?.destroy?.()}catch{};deferredOgg=null}
   const finish=(value,winner)=>{
    if(settled)return
    settled=true
    clearTimeout(hedgeTimer)
    if(winner!==primary)primary.stop.abort()
    if(winner!==backup)backup.stop.abort()
    done(value)
   }
   const maybeFinalize=()=>{
    if(settled)return
    if(req.signal?.aborted){cleanupDeferred();finish(new Response(null,{status:499,headers:privateHeaders}));return}
    if(primaryDone&&(!fallbackStarted||fallbackDone)){
     if(deferredOgg){
      const d=deferredOgg;deferredOgg=null
      finalizeOgg(req,d,Math.max(1,sample.audioDeadline-Date.now())).then(res=>finish(res,primary),()=>finish(null))
     }else finish(null)
    }
   }
   const startFallback=()=>{
    if(settled||fallbackStarted)return
    fallbackStarted=true
    clearTimeout(hedgeTimer)
    ;(async()=>{
     try{
      for(const alt of await alternatives(backup.signal)){
       if(settled||req.signal?.aborted)break
       const res=await tryPlayRow(backup,alt,{sample,canRedirect,finished,sourceLabel:'lx-stream-fallback-'+alt.source,allowOgg:!deferredOgg}).catch(()=>null)
       if(res instanceof Response){
        if(!settled){cleanupDeferred();finish(res,backup);remember(alt,res);return}
        res.body?.cancel?.().catch(()=>{})
        return
       }
      }
     }finally{
      fallbackDone=true
      maybeFinalize()
     }
    })()
   }
   // Stored matches need no catalog request. Give fast starts a short window
   // to avoid a speculative search, but never wait after a definitive miss.
   const delay=row.source==='kw'?(stored.length?100:220):(stored.length?0:150)
   hedgeTimer=setTimeout(startFallback,delay)
   tryPlayRow(primary,row,{sample,canRedirect,finished,sourceLabel:'lx-stream',deferOgg:true}).then(result=>{
    primaryDone=true
    if(settled){
     if(result instanceof Response)result.body?.cancel?.().catch(()=>{})
     else if(result?.deferredOgg)result.res?.destroy?.()
     return
    }
    if(result instanceof Response){cleanupDeferred();finish(result,primary);return}
    if(result?.deferredOgg)deferredOgg=result
    if(!fallbackStarted)startFallback()
    else maybeFinalize()
   },()=>{
    primaryDone=true
    if(!fallbackStarted)startFallback()
    else maybeFinalize()
   })
  })
 }

 async function probe(query){
  return probeTrack(query,fallbackSearch,async row=>{
   const details={reason:'unavailable'}
   await test(row,details)
   return details
  },history)
 }
 async function test(row,details={}){
  if(!available())return {ok:false,message:'请先在「自定义 LX」中保存脚本。'}
  if(!row)return {ok:false,message:'没有可供测试的曲目记录。'}
  const start=Date.now()
  try{
   const targetUrl=await resolve(row,{bypassCache:true,details})
   if(!targetUrl)return {ok:false,ready:false,message:'脚本未能解析《'+row.title+'》的播放地址。'}
   details.url=targetUrl
   const {res,finalUrl}=await followPublic(targetUrl,{
    method:'GET',
    headers:{Range:'bytes=0-2047',Accept:'audio/*, application/ogg, application/octet-stream;q=0.9'},
    timeoutMs:8000
   },maxRedirects,open)
   try{
    const buf=await readLimited(res,2048)
    const ok=(res.statusCode===200||res.statusCode===206)&&isAudioMime(res.headers['content-type'])&&!isHtmlLike(buf)&&buf.length>0
    const type=res.headers['content-type']
    const reason=[403,410].includes(res.statusCode)?'expired':!ok?'upstream':isOggStream(type,finalUrl,buf)?'ogg':''
    Object.assign(details,audioDetails(finalUrl,res.statusCode,type),{ok,reason})
    const ms=Date.now()-start
    const host=new URL(finalUrl).hostname
    const total=/\/(\d+)$/.exec(res.headers['content-range']||'')?.[1]||res.headers['content-length']||'未知'
    const sizeText=/^\d+$/.test(total)?(Number(total)/1048576).toFixed(2)+' MiB':total
    const mime=pickAudioContentType(res.headers['content-type'],finalUrl).split(';')[0]
    if(!ok)return {ok:true,ready:false,message:'解析到地址（'+host+'），但音频校验未通过（状态 '+res.statusCode+'，耗时 '+ms+'ms）。'}
    return {ok:true,ready:true,message:'解析成功：《'+row.title+'》（'+mime+'，'+sizeText+'，'+host+'，耗时 '+ms+'ms）。'}
   }finally{res.destroy()}
  }catch(error){
   details.reason=failure(error)
   return {ok:true,ready:false,message:'解析或音频验证超时/失败，请检查网络与脚本状态。'}
  }
 }

 return {
  monitor,state,set,resolve,stream,test,warm,warmNext,diagnostics,probe,clearCache:reset,scriptStats:health.summary,
  reset(){reset();health.reset()},
  resetHostCircuit(){resetHostCircuit();health.reset()},
  get enabled(){return available()&&enabled},
  get mode(){return streamMode},
  restoreMode(next){streamMode=modes.includes(next)?next:'proxy';reset()},
  get configured(){return enabled},
  supports:source=>{
   if(!available()||!enabled)return false
   return source==='wy'||enabledScripts(getConfig(),getProfile?.(),source).length>0
  }
 }
}
