import {spawn} from 'node:child_process'
import {ffmpeg} from '../shared/ffmpeg.mjs'
import {canRefreshUrl} from '../shared/playback-policy.js'
import {followPublic,maxRedirects,isAudioMime,isHtmlLike,isOggStream,pickAudioContentType} from './stream-http.mjs'
import {requestedRange,audioInterval,audioBody} from './stream-range.mjs'

let activeTranscodes=0
const maxTranscodes=4
export const privateHeaders={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}

// Pipe already-fetched Ogg bytes through local ffmpeg into streaming MP3.
// Never pass a URL to ffmpeg; kill the subprocess immediately on client cancel.
export function transcodeOggToMp3(upstreamRes,firstBuf,{ffmpegPath=ffmpeg,signal,sourceLabel='lx-stream-transcode',iter}={}){
 if(activeTranscodes>=maxTranscodes){
  upstreamRes?.destroy?.()
  return null
 }
 activeTranscodes++
 let released=false
 const release=()=>{
  if(released)return
  released=true
  activeTranscodes=Math.max(0,activeTranscodes-1)
 }
 const child=spawn(ffmpegPath,[
  '-nostdin','-v','error','-f','ogg','-i','pipe:0',
  '-vn','-c:a','libmp3lame','-b:a','192k','-write_xing','0','-f','mp3','pipe:1'
 ],{stdio:['pipe','pipe','ignore'],env:{LC_ALL:'C'}})
 let closed=false
 const cleanup=()=>{
  if(closed)return
  closed=true
  signal?.removeEventListener('abort',cleanup)
  try{upstreamRes?.destroy?.()}catch{}
  try{child.stdin.destroy()}catch{}
  try{child.kill('SIGKILL')}catch{}
  release()
 }
 signal?.addEventListener('abort',cleanup,{once:true})
 child.once('error',cleanup)
 child.once('close',release)
 child.stdin.on('error',()=>{})
 if(firstBuf?.length)child.stdin.write(firstBuf)
 if(iter){
  (async()=>{
   try{
    while(!closed){
     const next=await iter.next()
     if(next.done)break
     const chunk=Buffer.isBuffer(next.value)?next.value:Buffer.from(next.value)
     if(!child.stdin.write(chunk)){
      await new Promise(r=>child.stdin.once('drain',r))
     }
    }
    if(!closed)child.stdin.end()
   }catch{cleanup()}
  })()
 }else if(upstreamRes){
  upstreamRes.once?.('error',cleanup)
  upstreamRes.pipe(child.stdin)
 }else{
  child.stdin.end()
 }
 const stream=new ReadableStream({
  start(controller){
   child.stdout.on('data',chunk=>{
    try{controller.enqueue(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk))}
    catch{cleanup()}
   })
   child.stdout.on('end',()=>{
    signal?.removeEventListener('abort',cleanup)
    release()
    try{controller.close()}catch{}
   })
   child.stdout.on('error',err=>{
    cleanup()
    try{controller.error(err)}catch{}
   })
  },
  cancel(){cleanup()}
 })
 const headers=new Headers(privateHeaders)
 headers.set('Content-Type','audio/mpeg')
 headers.set('Accept-Ranges','none')
 headers.set('X-LX-Source',sourceLabel)
 return new Response(stream,{status:200,headers})
}

export function createStreamProxy({open,transcodeOgg,ffmpegPath}){
 // Keep client cancellation active after the timer is cleared. This also covers
 // DNS and redirects, without extending the deadline on each hop.
 async function openAudio(req,url,headers,timeoutMs=8000,hops=maxRedirects){
  req.signal.throwIfAborted()
  const timeout=()=>new DOMException('Audio startup timed out','TimeoutError')
  if(timeoutMs<=0)throw timeout()
  const method=req.method==='HEAD'?'HEAD':'GET'
  const deadline=new AbortController()
  const signal=AbortSignal.any([req.signal,deadline.signal])
  const timer=setTimeout(()=>deadline.abort(timeout()),Math.min(8000,timeoutMs))
  let res
  const cancelled=Promise.withResolvers()
  const stop=()=>{res?.destroy();cancelled.reject(signal.reason)}
  signal.addEventListener('abort',stop,{once:true})
  async function start(){
   const opened=await followPublic(url,{method,headers,signal,streaming:true,timeoutMs},hops,open)
   res=opened.res
   if(signal.aborted){res.destroy();throw signal.reason}
   const type=res.headers['content-type']
   if(method==='HEAD'||![200,206].includes(res.statusCode)||(type&&!isAudioMime(type)))return opened
   const iter=res[Symbol.asyncIterator]()
   let first=await iter.next()
   while(!first.done&&!first.value.length)first=await iter.next()
   return {...opened,iter,first}
  }
  try{return await Promise.race([start(),cancelled.promise])}
  finally{clearTimeout(timer);signal.removeEventListener('abort',stop)}
 }

 async function transcodeFromStart(req,url,timeoutMs){
  const {res,iter,first}=await openAudio(req,url,{Accept:'audio/*, application/ogg, */*;q=0.5'},timeoutMs)
  if(!first?.value?.length||isHtmlLike(first.value)){res.destroy();return null}
  return transcodeOggToMp3(res,first.value,{ffmpegPath,signal:req.signal,iter})
 }

 async function proxyOnce(req,targetUrl,{allowOgg=true,deferOgg=false,timeoutMs=8000}={}){
  const range=requestedRange(req.headers)
  if(range===false)return new Response(null,{status:416,headers:privateHeaders})
  const method=req.method==='HEAD'?'HEAD':'GET'
  const reqHeaders={Accept:'audio/*, application/ogg, application/octet-stream;q=0.9, */*;q=0.5'}
  if(range)reqHeaders.Range=range.value
  if(range?.validator)reqHeaders['If-Range']=range.validator
  const end=Date.now()+timeoutMs
  const {res,finalUrl,iter,first}=await openAudio(req,targetUrl,reqHeaders,timeoutMs)
  if(res.statusCode===416){
   const h={...privateHeaders}
   if(res.headers['content-range'])h['Content-Range']=res.headers['content-range']
   res.destroy()
   return new Response(null,{status:416,headers:h})
  }
  if(res.statusCode!==200&&res.statusCode!==206){
   const code=res.statusCode
   res.destroy()
   return {retryable:canRefreshUrl(code),status:code}
  }
  const rawType=res.headers['content-type']
  if(rawType&&!isAudioMime(rawType)){
   res.destroy()
   return {retryable:true,status:502,badMime:true}
  }
  const interval=audioInterval(res,range)
  if(!interval||interval.length!=null&&first?.value?.length>interval.length){
   res.destroy()
   return {retryable:true,status:502}
  }
  const outHeaders=new Headers(privateHeaders)
  const mime=pickAudioContentType(rawType,finalUrl)
  outHeaders.set('Content-Type',mime)
  if(res.statusCode===206){
   outHeaders.set('Accept-Ranges','bytes')
   outHeaders.set('Content-Range',res.headers['content-range'])
  }else if(res.headers['accept-ranges'])outHeaders.set('Accept-Ranges',res.headers['accept-ranges'])
  if(interval.length!=null)outHeaders.set('Content-Length',String(interval.length))
  for(const [k,h] of [['etag','ETag'],['last-modified','Last-Modified']]){
   if(typeof res.headers[k]==='string')outHeaders.set(h,res.headers[k])
  }
  outHeaders.set('X-LX-Source','lx-stream')
  if(method==='HEAD'){
   const ogg=isOggStream(rawType,finalUrl)
   res.destroy()
   if(ogg&&deferOgg)return {deferredOgg:true,head:true,targetUrl,rawStatus:res.statusCode,rawHeaders:outHeaders}
   if(ogg&&transcodeOgg){
    const h=new Headers(privateHeaders)
    h.set('Content-Type','audio/mpeg')
    h.set('Accept-Ranges','none')
    h.set('X-LX-Source','lx-stream-transcode')
    return new Response(null,{status:200,headers:h})
   }
   if(ogg&&!allowOgg)return {retryable:false,status:415,isOgg:true}
   return new Response(null,{status:res.statusCode,headers:outHeaders})
  }
  // Peek first chunk to reject silent HTML/JSON error pages disguised as 200 OK.
  if(first.done){
   res.destroy()
   return {retryable:true,status:502}
  }
  const firstBuf=Buffer.isBuffer(first.value)?first.value:Buffer.from(first.value)
  if(isHtmlLike(firstBuf)){
   res.destroy()
   return {retryable:true,status:502,badMime:true}
  }
  if(isOggStream(rawType,finalUrl,firstBuf)){
   if(deferOgg)return {deferredOgg:true,res,iter,firstBuf,targetUrl,interval,finalUrl,rawStatus:res.statusCode,rawHeaders:outHeaders}
   if(transcodeOgg){
    // Transcoding requires reading from byte 0; reopen without Range if client sent a partial range.
    if(res.statusCode===206&&(interval.start!==0||interval.length!==interval.total)){
     res.destroy()
     return await transcodeFromStart(req,targetUrl,end-Date.now())||{retryable:false,status:502}
    }else{
     const transcoded=transcodeOggToMp3(res,firstBuf,{ffmpegPath,signal:req.signal,iter})
     if(transcoded)return transcoded
    }
   }
   if(!allowOgg){
    res.destroy()
    return {retryable:false,status:415,isOgg:true}
   }
  }
  const stream=audioBody(req,{res,iter,firstBuf,interval,finalUrl},openAudio)
  return new Response(stream,{status:res.statusCode,headers:outHeaders})
 }

 async function finalizeOgg(req,deferred,timeoutMs){
  if(deferred.head){
   if(transcodeOgg){
    const h=new Headers(privateHeaders)
    h.set('Content-Type','audio/mpeg')
    h.set('Accept-Ranges','none')
    h.set('X-LX-Source','lx-stream-transcode')
    return new Response(null,{status:200,headers:h})
   }
   return new Response(null,{status:deferred.rawStatus,headers:deferred.rawHeaders})
  }
  if(transcodeOgg){
   const {interval}=deferred
   if(deferred.rawStatus===206&&(interval.start!==0||interval.length!==interval.total)){
    deferred.res.destroy()
    return transcodeFromStart(req,deferred.targetUrl,timeoutMs)
   }else{
    const transcoded=transcodeOggToMp3(deferred.res,deferred.firstBuf,{ffmpegPath,signal:req.signal,iter:deferred.iter})
    if(transcoded)return transcoded
   }
  }
  const stream=audioBody(req,deferred,openAudio)
  return new Response(stream,{status:deferred.rawStatus,headers:deferred.rawHeaders})
 }

 return {proxyOnce,finalizeOgg}
}
