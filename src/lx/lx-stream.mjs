import {sourceRank as rank,validPlatform} from '../shared/lx-platforms.js'
import {createHistory,probeTrack,audioDetails,failure} from '../shared/diagnostics.js'
import {enabledScripts} from './lx-scripts.js'
import {openPublic,followPublic,maxRedirects,readLimited,isAudioMime,isHtmlLike,isOggStream,pickAudioContentType} from './stream-http.mjs'
import {getHostCircuit,resetHostCircuit} from './stream-port.mjs'
import {createStreamProxy,privateHeaders,toDirectHttpsUrl} from './stream-proxy.mjs'
import {createStreamResolver} from './stream-resolver.mjs'

export {openPublic,followPublic,isAudioMime,pickAudioContentType,getHostCircuit,resetHostCircuit}
export {parsePublicUrl} from './stream-http.mjs'
export {createLXPort} from './stream-port.mjs'
export {transcodeOggToMp3} from './stream-proxy.mjs'

export function createLXStream({getConfig,getProfile,enabled=false,mode='proxy',open=openPublic,persist,fallbackSearch,transcodeOgg=true,ffmpegPath}={}){
 let streamMode=mode==='redirect'?'redirect':'proxy'
 const history=createHistory()
 const {available,reset,resolve,warm:preload,cacheStats}=createStreamResolver({getConfig,getProfile,open,history})
 const {proxyOnce,finalizeOgg}=createStreamProxy({open,transcodeOgg,ffmpegPath})
 function warm(row){
  if(enabled)preload(row)
 }
 function diagnostics(){
  return {circuit:getHostCircuit(),logs:history.read(),cache:cacheStats()}
 }
 function state(){
  const ok=available()
  return {lxStreamAvailable:ok,lxStream:ok&&enabled,lxStreamMode:streamMode}
 }
 function set(nextEnabled,nextMode){
  if(typeof nextEnabled!=='boolean')return null
  const normalizedMode=nextMode==='redirect'?'redirect':nextMode==='proxy'?'proxy':streamMode
  if(nextEnabled&&!available())return null
  enabled=nextEnabled
  streamMode=normalizedMode
  persist?.({enabled,mode:streamMode})
  reset()
  return state()
 }

 const stripParens=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/\s+/gu,' ').trim()
 const normText=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'').replace(/[()（）【】\[\]·・\-_,.，。!！?？'"“”‘’]/gu,'')
 function sameSong(target,candidate){
  if(!target||!candidate||candidate.source===target.source)return false
  const tFull=normText(target.title),cFull=normText(candidate.title)
  const tBase=normText(stripParens(target.title)),cBase=normText(stripParens(candidate.title))
  if((!tFull||tFull!==cFull)&&(!tBase||!cBase||tBase!==cBase))return false
  const tArtist=normText(stripParens(target.artist)||target.artist),cArtist=normText(stripParens(candidate.artist)||candidate.artist)
  if(tArtist&&cArtist&&!cArtist.includes(tArtist)&&!tArtist.includes(cArtist))return false
  if(target.duration>0&&candidate.duration>0&&Math.abs(target.duration-candidate.duration)>5)return false
  return true
 }
 async function findFallbackRows(row){
  const preMerged=Array.isArray(row?.alts)&&row.alts.length?row.alts:(Array.isArray(row?.refs?._alts)?row.refs._alts:[])
  if(preMerged.length){
   const items=preMerged.filter(x=>validPlatform(x?.source)&&x?.sourceId&&x.source!==row.source)
   if(items.length){
    items.sort((a,b)=>(rank[a.source]??9)-(rank[b.source]??9))
    return items.slice(0,2)
   }
  }
  if(!fallbackSearch||!row?.title)return []
  try{
   const cfg=getConfig?.()
   const declared=enabledScripts(cfg,getProfile?.()).flatMap(s=>Object.keys(s.profile?.sources||{}))
   const pool=cfg?.providers||[...new Set(['kw','tx','kg',...declared])]
   const others=pool.filter(s=>validPlatform(s)&&s!==row.source)
   const q=(stripParens(row.title)||row.title)+' '+(stripParens(row.artist)||row.artist||'')
   const list=await fallbackSearch(q.trim(),others)
   if(!Array.isArray(list))return []
   const matches=list.filter(item=>validPlatform(item?.source)&&sameSong(row,item))
   // Prefer kw first because it resolves fastest and most reliably.
   matches.sort((a,b)=>(rank[a.source]??9)-(rank[b.source]??9))
   return matches.slice(0,2)
  }catch{return []}
 }

 async function tryPlayRow(req,row,{canRedirect=false,sourceLabel='lx-stream',allowOgg=true,deferOgg=false}={}){
  let lastUrl
  for(let attempt=0;attempt<2;attempt++){
   if(req.signal?.aborted)return new Response(null,{status:499,headers:privateHeaders})
   const targetUrl=await resolve(row,attempt>0?{bypassCache:true,failedUrl:lastUrl}:{})
   if(!targetUrl)return null
   lastUrl=targetUrl
   const directHttps=toDirectHttpsUrl(targetUrl)
   if(streamMode==='redirect'&&canRedirect&&directHttps){
    return new Response(null,{status:302,headers:{...privateHeaders,Location:directHttps,'Content-Length':'0','X-LX-Source':sourceLabel}})
   }
   const started=Date.now()
   try{
    const result=await proxyOnce(req,targetUrl,{allowOgg,deferOgg})
    if(result instanceof Response){
     if(result.headers.get('X-LX-Source')!=='lx-stream-transcode')result.headers.set('X-LX-Source',sourceLabel)
     return result
    }
    const reason=result?.isOgg||result?.deferredOgg?'ogg':[403,410].includes(result.status)?'expired':'upstream'
    history.record(row,started,{url:targetUrl,mode:'proxy',ok:!!result?.deferredOgg,reason})
    if(result?.deferredOgg)return result
    if(result?.isOgg)return null
    if(!result.retryable)return null
   }catch(error){
    history.record(row,started,{url:targetUrl,mode:'proxy',ok:false,reason:failure(error)})
    if(req.signal?.aborted)return new Response(null,{status:499,headers:privateHeaders})
   }
  }
  return null
 }

 async function stream(req,row,{canRedirect=false}={}){
  if(!enabled||!available()||!row)return null
  // For slower/flakier non-kw platforms, hedge with an exact cross-platform kw
  // match after 1.8s so playback starts fast instead of waiting on a 9.5s timeout.
  const skipPrimary=!enabledScripts(getConfig(),getProfile?.(),row.source).length
  const hedgeFallback=!skipPrimary&&row.source!=='kw'&&!!fallbackSearch
  if(!hedgeFallback){
   let deferredOgg=null
   const primary=skipPrimary?null:await tryPlayRow(req,row,{canRedirect,sourceLabel:'lx-stream',deferOgg:true})
   if(primary instanceof Response)return primary
   if(primary?.deferredOgg)deferredOgg=primary
   if(req.signal?.aborted){deferredOgg?.res?.destroy?.();return new Response(null,{status:499,headers:privateHeaders})}
   const alternatives=await findFallbackRows(row)
   for(const alt of alternatives){
    if(req.signal?.aborted){deferredOgg?.res?.destroy?.();return new Response(null,{status:499,headers:privateHeaders})}
    const res=await tryPlayRow(req,alt,{canRedirect,sourceLabel:'lx-stream-fallback-'+alt.source,allowOgg:!deferredOgg})
    if(res instanceof Response){
     deferredOgg?.res?.destroy?.()
     return res
    }
   }
   if(deferredOgg)return finalizeOgg(req,deferredOgg)
   return null
  }
  return await new Promise(done=>{
   let settled=false,deferredOgg=null,primaryDone=false,fallbackStarted=false,fallbackDone=false,hedgeTimer
   const cleanupDeferred=()=>{try{deferredOgg?.res?.destroy?.()}catch{};deferredOgg=null}
   const finish=value=>{
    if(settled)return
    settled=true
    clearTimeout(hedgeTimer)
    done(value)
   }
   const maybeFinalize=()=>{
    if(settled)return
    if(req.signal?.aborted){cleanupDeferred();finish(new Response(null,{status:499,headers:privateHeaders}));return}
    if(primaryDone&&(!fallbackStarted||fallbackDone)){
     if(deferredOgg){
      const d=deferredOgg;deferredOgg=null
      finalizeOgg(req,d).then(finish,()=>finish(null))
     }else finish(null)
    }
   }
   const startFallback=()=>{
    if(settled||fallbackStarted)return
    fallbackStarted=true
    clearTimeout(hedgeTimer)
    ;(async()=>{
     try{
      const alternatives=await findFallbackRows(row)
      for(const alt of alternatives){
       if(settled||req.signal?.aborted)break
       const res=await tryPlayRow(req,alt,{canRedirect,sourceLabel:'lx-stream-fallback-'+alt.source,allowOgg:false})
       if(res instanceof Response){
        if(!settled){cleanupDeferred();finish(res);return}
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
   hedgeTimer=setTimeout(startFallback,open===openPublic?0:400)
   tryPlayRow(req,row,{canRedirect,sourceLabel:'lx-stream',deferOgg:true}).then(result=>{
    primaryDone=true
    if(settled){
     if(result instanceof Response)result.body?.cancel?.().catch(()=>{})
     else if(result?.deferredOgg)result.res?.destroy?.()
     return
    }
    if(result instanceof Response){cleanupDeferred();finish(result);return}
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
  state,reset,set,resolve,stream,test,warm,diagnostics,probe,resetHostCircuit,clearCache:reset,
  get enabled(){return available()&&enabled},
  get mode(){return streamMode},
  supports:source=>{
   if(!available()||!enabled)return false
   return source==='wy'||enabledScripts(getConfig(),getProfile?.(),source).length>0
  }
 }
}
