import {sourceRank as rank,validPlatform} from '../shared/lx-platforms.js'
import {circuitSnapshot,createHistory,probeTrack,audioDetails,failure} from '../shared/diagnostics.js'
import {enabledScripts} from './lx-scripts.js'
// Generic runtime bridge and SSRF-safe public HTTP/HTTPS proxy for user-saved
// LX custom source scripts. Runs only in the authenticated private service.
import http from 'node:http'
import https from 'node:https'
import {isIP} from 'node:net'
import {createHash,randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {isPublic,addressFor} from './source-import.mjs'
import {selectScript} from './panel-library.mjs'

const defaultFfmpeg='/opt/homebrew/bin/ffmpeg'
let activeTranscodes=0
const maxTranscodes=4

const digest=value=>createHash('sha256').update(value).digest('hex')
const maxRedirects=4
const maxMetaBytes=256*1024
const maxProbeBytes=64*1024
const urlTtlMs=15*60*1000
const failTtlMs=10*1000
const hedgeDelayMs=350
const preferHighGraceMs=250
const maxCacheEntries=200
const privateHeaders={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}
const forbiddenReqHeader=/^(?:host|cookie|authorization|connection|content-length|transfer-encoding|upgrade|te|trailer|forwarded|via|expect|set-cookie|proxy-.*|x-forwarded-.*)$/i
const allowedMethods=new Set(['GET','HEAD','POST'])
const redirectCodes=new Set([301,302,303,307,308])

function parsePublicUrl(value){
 if(typeof value!=='string'||value.length>4096||!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value)||
    /[\s\x00-\x1f\x7f\\]/u.test(value))throw Error('INVALID_URL')
 const url=new URL(value)
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('INVALID_URL')
 url.hash=''
 const port=url.port?Number(url.port):(url.protocol==='https:'?443:80)
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('INVALID_URL')
 const host=url.hostname.replace(/^\[|\]$/g,'')
 if(!isIP(host)&&(!host.includes('.')||host.length>253||
    /\.(?:localhost|local|localdomain|internal|lan|arpa|onion|invalid|test)$/i.test(host)))throw Error('INVALID_URL')
 return {url,host}
}

function sanitizeHeaders(input={}){
 const out=Object.create(null)
 const entries=input instanceof Headers?[...input.entries()]:Object.entries(input||{})
 for(const [rawKey,rawVal] of entries){
  const key=String(rawKey).toLowerCase()
  if(!/^[a-z0-9-]{1,64}$/.test(key)||forbiddenReqHeader.test(key))continue
  if(rawVal==null)continue
  const val=String(rawVal)
  if(val.length>4096||/[\r\n\0]/.test(val))continue
  out[key]=val
 }
 return out
}

function encodeBody(options){
 if(options.body!==undefined){
  if(typeof options.body==='string')return {data:Buffer.from(options.body,'utf8')}
  if(Buffer.isBuffer(options.body))return {data:options.body}
  return {data:Buffer.from(JSON.stringify(options.body),'utf8'),type:'application/json'}
 }
 if(options.form&&typeof options.form==='object'){
  const params=new URLSearchParams()
  for(const [k,v] of Object.entries(options.form))if(v!=null)params.append(k,String(v))
  return {data:Buffer.from(params.toString(),'utf8'),type:'application/x-www-form-urlencoded'}
 }
 return null
}

// Opens a single hop to a validated public HTTP/HTTPS address. DNS is resolved
// once and pinned in the socket lookup callback to prevent DNS rebinding.
export async function openPublic(value,{method='GET',headers={},body,timeoutMs=10000,signal}={}){
 const upper=String(method||'GET').toUpperCase()
 if(!allowedMethods.has(upper))throw Error('INVALID_METHOD')
 const {url,host}=parsePublicUrl(value)
 const out=sanitizeHeaders(headers)
 if(!out['user-agent'])out['user-agent']='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
 if(!out['accept-encoding'])out['accept-encoding']='identity'
 let payload=null
 if(body!==undefined&&body!==null&&upper==='POST'){
  payload=typeof body==='string'?Buffer.from(body,'utf8'):Buffer.isBuffer(body)?body:Buffer.from(body)
  out['content-length']=String(payload.byteLength)
 }
 const timeout=AbortSignal.timeout(Math.max(100,Math.min(30000,Math.floor(timeoutMs)||10000)))
 const limit=signal?AbortSignal.any([signal,timeout]):timeout
 limit.throwIfAborted()
 const {address,family}=await addressFor(host,limit)
 if(!isPublic({address,family}))throw Error('BLOCKED_ADDRESS')
 limit.throwIfAborted()
 const client=url.protocol==='https:'?https:http
 return await new Promise((resolve,reject)=>{
  const req=client.request(url,{
   method:upper,headers:out,agent:false,rejectUnauthorized:true,autoSelectFamily:false,
   signal:limit,family,
   lookup(name,opts,done){
    if(name!==host)return done(Error('UNEXPECTED_HOST'))
    if(opts.all)return done(null,[{address,family}])
    done(null,address,family)
   }
  },res=>resolve(res))
  req.once('error',reject)
  req.once('upgrade',(_,socket)=>{socket.destroy();reject(Error('UPGRADE_REJECTED'))})
  req.end(payload)
 })
}

export async function followPublic(value,options={},hops=maxRedirects,open=openPublic){
 let current=value
 let method=String(options.method||'GET').toUpperCase()
 let body=options.body
 const headers=sanitizeHeaders(options.headers)
 for(let i=0;i<=hops;i++){
  const res=await open(current,{...options,headers,method,body})
  const loc=res.headers.location
  if(redirectCodes.has(res.statusCode)&&typeof loc==='string'&&i<hops){
   res.destroy()
   const next=new URL(loc,current).href
   parsePublicUrl(next)
   if(res.statusCode===303||(res.statusCode===301||res.statusCode===302)&&method==='POST'){
    method='GET';body=undefined
   }
   current=next
   continue
  }
  return {res,finalUrl:current}
 }
 throw Error('TOO_MANY_REDIRECTS')
}

async function readLimited(res,limit){
 const chunks=[]
 let size=0
 for await(const chunk of res){
  const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)
  const remain=limit-size
  if(remain<=0){res.destroy();break}
  if(buf.byteLength>=remain){
   chunks.push(buf.subarray(0,remain))
   size+=remain
   res.destroy()
   break
  }
  chunks.push(buf)
  size+=buf.byteLength
 }
 return Buffer.concat(chunks,size)
}

function isAudioMime(value){
 const mime=String(value||'').split(';')[0].trim().toLowerCase()
 if(!mime)return false
 if(/html|json|xml|javascript|text\/|image\//.test(mime))return false
 return /^(?:audio\/|application\/ogg$|application\/octet-stream$|binary\/octet-stream$|video\/(?:mp4|webm|ogg)$)/.test(mime)
}

function isHtmlLike(buf){
 if(!buf?.length)return false
 return /^\s*(?:<!doctype|<html|<head|<\?xml|<script|\{\s*"(?:code|error|msg|message)")/i.test(buf.subarray(0,128).toString('utf8'))
}

function isOggStream(rawType,url,firstBuf){
 const mime=String(rawType||'').split(';')[0].trim().toLowerCase()
 if(mime==='audio/ogg'||mime==='audio/x-ogg'||mime==='application/ogg')return true
 if(firstBuf?.length>=4&&firstBuf.subarray(0,4).toString('ascii')==='OggS')return true
 try{
  const path=new URL(url).pathname.toLowerCase()
  if(path.endsWith('.ogg')||path.endsWith('.oga'))return true
 }catch{}
 return false
}

// Pipe already-fetched Ogg bytes through local ffmpeg into streaming MP3.
// Never pass a URL to ffmpeg; kill the subprocess immediately on client cancel.
export function transcodeOggToMp3(upstreamRes,firstBuf,{ffmpegPath=defaultFfmpeg,signal,sourceLabel='lx-stream-transcode',iter}={}){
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
function pickAudioContentType(rawType,url){
 const mime=String(rawType||'').split(';')[0].trim().toLowerCase()
 if(mime==='audio/x-flac')return 'audio/flac'
 if(mime==='audio/x-aac')return 'audio/aac'
 if(mime==='audio/x-ogg')return 'audio/ogg'
 if(mime==='audio/mp3'||mime==='audio/x-mpeg')return 'audio/mpeg'
 if(mime&&mime.startsWith('audio/'))return rawType
 if(mime==='application/ogg')return 'audio/ogg'
 try{
  const path=new URL(url).pathname.toLowerCase()
  if(path.endsWith('.flac'))return 'audio/flac'
  if(path.endsWith('.m4a')||path.endsWith('.mp4'))return 'audio/mp4'
  if(path.endsWith('.aac'))return 'audio/aac'
  if(path.endsWith('.ogg')||path.endsWith('.oga'))return 'audio/ogg'
  if(path.endsWith('.opus'))return 'audio/opus'
  if(path.endsWith('.wav'))return 'audio/wav'
  if(path.endsWith('.mp3'))return 'audio/mpeg'
 }catch{}
 return rawType||'audio/mpeg'
}

const hostCircuit=new Map()
export function getHostCircuit(){return circuitSnapshot(hostCircuit)}
export function resetHostCircuit(){hostCircuit.clear()}
function circuitBlocked(host){
 const entry=hostCircuit.get(host)
 if(!entry)return false
 if(entry.skipUntil>Date.now())return true
 if(entry.skipUntil>0)hostCircuit.delete(host)
 return false
}
function recordHostOutcome(host,{hard=false,soft=false,ok=false}={}){
 if(!host)return
 if(ok){hostCircuit.delete(host);return}
 if(hard){
  hostCircuit.set(host,{fails:3,skipUntil:Date.now()+10*60*1000})
  if(hostCircuit.size>100)hostCircuit.delete(hostCircuit.keys().next().value)
  return
 }
 if(soft){
  const cur=hostCircuit.get(host)||{fails:0,skipUntil:0}
  const fails=cur.fails+1
  hostCircuit.set(host,{fails,skipUntil:fails>=2?Date.now()+3*60*1000:0})
 }
}
function toDirectHttpsUrl(rawUrl){
 if(typeof rawUrl!=='string')return null
 if(rawUrl.startsWith('https://'))return rawUrl
 if(!rawUrl.startsWith('http://'))return null
 try{
  const u=new URL(rawUrl)
  if(/(?:^|\.)(?:kuwo\.cn|qqmusic\.qq\.com|kugou\.com|music\.126\.net)$/i.test(u.hostname)){
   u.protocol='https:'
   return u.href
  }
 }catch{}
 return null
}
async function resolveKuwoDirect(row,quality='auto',open=openPublic){
 if(open!==openPublic||row?.source!=='kw')return null
 const rid=row?.refs?.rid||row?.sourceId
 if(!/^\d+$/.test(String(rid||'')))return null
 if(circuitBlocked('nmobi.kuwo.cn'))return null
 const brMap={'128k':['128kmp3'],'320k':['320kmp3'],'flac':['2000kflac'],'flac24bit':['2000kflac'],'auto':['320kmp3','128kmp3']}
 const list=brMap[quality]||brMap.auto
 const fetchBr=async br=>{
  const u='https://nmobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayerhd_ar_1.1.4.5_tianbao_T1A_qirui.apk&type=convert_url_with_sign&rid='+encodeURIComponent(rid)+'&br='+br
  let res
  try{
   res=await open(u,{method:'GET',headers:{'User-Agent':'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36'},timeoutMs:1800})
   if(res.statusCode!==200){
    if(res.statusCode>=520&&res.statusCode<=526)recordHostOutcome('nmobi.kuwo.cn',{hard:true})
    else if(res.statusCode>=500)recordHostOutcome('nmobi.kuwo.cn',{soft:true})
    return null
   }
   const buf=await readLimited(res,16*1024)
   const d=JSON.parse(buf.toString('utf8'))
   if(Number(d?.code)===407||(typeof d?.msg==='string'&&/not available in your region/i.test(d.msg))){
    recordHostOutcome('nmobi.kuwo.cn',{hard:true})
    return null
   }
   if(d?.code!=null&&Number(d.code)!==200)return null
   if(d?.data?.rid&&String(d.data.rid)!==String(rid))return null
   if(d?.data?.duration&&Number(d.data.duration)<30&&Number(row.duration)>=45)return null
   const raw=d?.data?.url||d?.url||d?.data?.surl||''
   if(typeof raw!=='string'||isOggStream('',raw))return null
   parsePublicUrl(raw)
   recordHostOutcome('nmobi.kuwo.cn',{ok:true})
   return {url:raw,quality:br==='2000kflac'?'flac':br==='320kmp3'?'320k':'128k'}
  }catch{
   recordHostOutcome('nmobi.kuwo.cn',{soft:true})
   return null
  }finally{res?.destroy?.()}
 }
 if(list.length===1)return fetchBr(list[0])
 const p320=fetchBr('320kmp3')
 const p128=fetchBr('128kmp3')
 let t
 const fast320=await Promise.race([p320,new Promise(r=>{t=setTimeout(()=>r('TIMEOUT'),250)})]).finally(()=>clearTimeout(t))
 if(fast320&&fast320!=='TIMEOUT')return fast320
 return await Promise.any([p320,p128].map(p=>p.then(v=>v?v:Promise.reject()))).catch(()=>null)
}

export function createLXPort(open=openPublic,onFailure){
 const tokens=new Map()
 return {
  lookup:id=>tokens.get(id)||null,
  async request(url,options={}){
   parsePublicUrl(url)
   const host=new URL(url).hostname.toLowerCase()
   if(open===openPublic&&circuitBlocked(host))throw Error('CIRCUIT_OPEN')
   const method=String(options.method||'GET').toUpperCase()
   const headers=sanitizeHeaders(options.headers)
   const encoded=method==='POST'?encodeBody(options):null
   if(encoded?.type&&!headers['content-type'])headers['content-type']=encoded.type
   const timeoutMs=Math.max(500,Math.min(open===openPublic?3000:10000,Number(options.timeout)||3000))
   let res
   try{
    res=await open(url,{method,headers,body:encoded?.data,timeoutMs})
   }catch(e){
    onFailure?.(e)
    if(open===openPublic)recordHostOutcome(host,{soft:true})
    throw e
   }
   try{
    if(open===openPublic){
     if(res.statusCode>=520&&res.statusCode<=526)recordHostOutcome(host,{hard:true})
     else if(res.statusCode>=500)recordHostOutcome(host,{soft:true})
    }
    const safeHeaders={}
    for(const key of ['content-type','content-length','content-language','date','last-modified','cache-control','accept-ranges','content-range']){
     if(typeof res.headers[key]==='string')safeHeaders[key]=res.headers[key]
    }
    if(typeof res.headers.location==='string'){
     try{safeHeaders.location=new URL(res.headers.location,url).href}catch{}
    }
    if(method==='HEAD'||redirectCodes.has(res.statusCode)){
     res.destroy()
     if(open===openPublic&&res.statusCode<400)recordHostOutcome(host,{ok:true})
     return {statusCode:res.statusCode,headers:safeHeaders,body:''}
    }
    const isMedia=isAudioMime(safeHeaders['content-type'])||Boolean(headers.range)
    const buf=await readLimited(res,isMedia?maxProbeBytes:maxMetaBytes)
    if(isMedia){
     // Keep response compact inside the QuickJS JSON bridge while preserving
     // leading bytes so validators can reject HTML or empty payloads.
     if(open===openPublic&&res.statusCode<400)recordHostOutcome(host,{ok:true})
     const text=buf.subarray(0,2048).toString('latin1')
     return {statusCode:res.statusCode,headers:safeHeaders,body:text}
    }
    const raw=buf.toString('utf8')
    const ct=String(safeHeaders['content-type']||'').toLowerCase()
    if(ct.includes('json')){
     try{
      const parsed=JSON.parse(raw)
      if(open===openPublic){
       if(parsed&&typeof parsed==='object'&&(Number(parsed.code)===407||(typeof parsed.msg==='string'&&/not available in your region/i.test(parsed.msg)))){
        recordHostOutcome(host,{hard:true})
       }else if(res.statusCode<400)recordHostOutcome(host,{ok:true})
      }
      return {statusCode:res.statusCode,headers:safeHeaders,body:parsed}
     }catch{}
    }
    if(open===openPublic&&res.statusCode<400)recordHostOutcome(host,{ok:true})
    return {statusCode:res.statusCode,headers:safeHeaders,body:raw}
   }finally{res.destroy()}
  },
  async approveUrl(value){
   parsePublicUrl(value)
   const id='lxurl-'+randomBytes(12).toString('hex')
   tokens.set(id,value)
   return id
  }
 }
}

function makeRangeHeader(req){
 const raw=req.headers.get('range')
 if(!raw)return null
 const m=/^bytes=(\d*-\d*)$/.exec(raw.trim())
 if(!m||m[1]==='-')return 'INVALID'
 return 'bytes='+m[1]
}

export function createLXStream({getConfig,getProfile,enabled=false,mode='proxy',open=openPublic,persist,fallbackSearch,transcodeOgg=true,ffmpegPath=defaultFfmpeg}={}){
 const cache=new Map(),inflight=new Map(),failCache=new Map(),lastQuality=new Map()
 let epoch=0,lastScript='',scriptHash=''
 let streamMode=mode==='redirect'?'redirect':'proxy'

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
 function state(){
  const ok=available()
  return {lxStreamAvailable:ok,lxStream:ok&&enabled,lxStreamMode:streamMode}
 }
 function reset(){
  cache.clear()
  inflight.clear()
  failCache.clear()
  lastQuality.clear()
  epoch++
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

 function cacheKey(row){
  const cfg=getConfig?.()
  return [currentHash(),cfg?.quality||'auto',row.source,row.sourceId,row.refs?.hash||''].join(':')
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
  const port=createLXPort(open,cfg.onFailure)
  const id=await selectScript(cfg.script,row,undefined,{quality,profile,port,maxRequests:32})
  if(id&&id.startsWith('lxurl-')){
   const url=port.lookup(id)
   if(url)return {quality,url}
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
  const fastMode=fallbackQuality&&fallbackQuality!==firstQuality
  if(!fastMode){
   for(const q of candidates){
    const hit=await resolveSingle(cfg,profile,row,q)
    if(hit)return hit
   }
   return null
  }
  let finished=false,hedgeTimer,graceTimer,deadlineTimer
  const pending=new Map()
  const tryOrder=[firstQuality,fallbackQuality]
  let fallbackWinner=null
  return await new Promise(done=>{
   const settle=value=>{
    if(finished)return
    finished=true
    clearTimeout(hedgeTimer)
    clearTimeout(graceTimer)
    clearTimeout(deadlineTimer)
    done(value)
   }
   deadlineTimer=setTimeout(()=>{cfg.onFailure(Error('timeout'));settle(fallbackWinner)},9500)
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
 }
 const history=createHistory()
 function diagnostics(){
  return {circuit:getHostCircuit(),logs:history.read(),cache:{cache:cache.size,failCache:failCache.size}}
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
   if(options.details)options.details.reason=reason
  }
 }
 async function resolveUrl(row,{bypassCache=false,failedUrl},info){
  if(!row||!available())return null
  const cfg=getConfig()
  const scripts=enabledScripts(cfg,getProfile?.(),row.source)
  if(!scripts.length&&!(row.source==='kw'&&open===openPublic&&enabledScripts(cfg).length>1))return null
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
  // Always coalesce concurrent callers (including stale-URL retries) onto one worker run.
  if(inflight.has(key))return inflight.get(key)
  const gen=epoch
  const work=(async()=>{
   // Domestic fast path for Kuwo (~50-120ms, zero QuickJS worker overhead).
   if(row.source==='kw'&&open===openPublic){
    const fast=await resolveKuwoDirect(row,cfg?.quality||'auto',open)
    if(fast?.url&&gen===epoch){
     failCache.delete(key)
     if((cfg?.quality||'auto')==='auto')lastQuality.set(row.source,fast.quality)
     cache.delete(key)
     if(cache.size>=maxCacheEntries)cache.delete(cache.keys().next().value)
     cache.set(key,{url:fast.url,until:Date.now()+urlTtlMs})
     return fast.url
    }
   }
   const started=Date.now()
   const onFailure=error=>{if(failure(error)==='timeout')info.reason='timeout'}
   let winner=null,ogg=null
   for(const {script,profile} of scripts){
    const candidates=qualityCandidates(cfg,profile,row.source)
    const hit=await resolveWithRace({...cfg,script,onFailure},profile,row,candidates).catch(onFailure)
    if(gen!==epoch)return null
    if(!hit)continue
    if(isOggStream('',hit.url)){
     ogg??=hit
     continue
    }
    winner=hit
    break
   }
   if(winner&&ogg)history.record(row,started,{url:ogg.url,mode:'resolve',reason:'ogg',ok:false})
   winner??=ogg
   if(gen!==epoch)return null
   if(!winner){
    if(failCache.size>=maxCacheEntries)failCache.delete(failCache.keys().next().value)
    failCache.set(key,Date.now()+failTtlMs)
    return null
   }
   failCache.delete(key)
   if((cfg?.quality||'auto')==='auto')lastQuality.set(row.source,winner.quality)
   cache.delete(key)
   if(cache.size>=maxCacheEntries)cache.delete(cache.keys().next().value)
   cache.set(key,{url:winner.url,until:Date.now()+urlTtlMs})
   return winner.url
  })().finally(()=>{if(inflight.get(key)===work)inflight.delete(key)})
  inflight.set(key,work)
  return work
 }
 function warm(row){
  if(!enabled||!available()||!row)return
  const key=cacheKey(row)
  const hit=cache.get(key)
  if((hit&&hit.until>Date.now())||inflight.has(key))return
  const failedUntil=failCache.get(key)
  if(failedUntil&&failedUntil>Date.now())return
  void resolve(row).catch(()=>{})
 }

 async function proxyOnce(req,targetUrl,{allowOgg=true,deferOgg=false}={}){
  const range=makeRangeHeader(req)
  if(range==='INVALID')return new Response(null,{status:416,headers:privateHeaders})
  const method=req.method==='HEAD'?'HEAD':'GET'
  const reqHeaders={Accept:'audio/*, application/ogg, application/octet-stream;q=0.9, */*;q=0.5'}
  if(range)reqHeaders.Range=range
  const {res,finalUrl}=await followPublic(targetUrl,{method,headers:reqHeaders,timeoutMs:12000,signal:req.signal},maxRedirects,open)
  if(res.statusCode===416){
   const h={...privateHeaders}
   if(res.headers['content-range'])h['Content-Range']=res.headers['content-range']
   res.destroy()
   return new Response(null,{status:416,headers:h})
  }
  if(res.statusCode!==200&&res.statusCode!==206){
   const code=res.statusCode
   res.destroy()
   return {retryable:[403,404,410,502,503,504].includes(code),status:code}
  }
  const rawType=res.headers['content-type']
  if(rawType&&!isAudioMime(rawType)){
   res.destroy()
   return {retryable:true,status:502,badMime:true}
  }
  const outHeaders=new Headers(privateHeaders)
  const mime=pickAudioContentType(rawType,finalUrl)
  outHeaders.set('Content-Type',mime)
  outHeaders.set('Accept-Ranges',res.headers['accept-ranges']||'bytes')
  for(const [k,h] of [['content-length','Content-Length'],['content-range','Content-Range'],['etag','ETag'],['last-modified','Last-Modified']]){
   if(typeof res.headers[k]==='string')outHeaders.set(h,res.headers[k])
  }
  outHeaders.set('X-LX-Source','lx-stream')
  if(method==='HEAD'){
   const ogg=isOggStream(rawType,finalUrl)
   res.destroy()
   if(ogg&&deferOgg)return {deferredOgg:true,head:true,targetUrl}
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
  const iter=res[Symbol.asyncIterator]()
  const first=await iter.next()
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
   if(deferOgg)return {deferredOgg:true,res,iter,firstBuf,targetUrl,rawStatus:res.statusCode,rawHeaders:outHeaders}
   if(transcodeOgg){
    // Transcoding requires reading from byte 0; reopen without Range if client sent a partial range.
    if(range&&!/^bytes=0-/.test(range)){
     res.destroy()
     const full=await followPublic(targetUrl,{method:'GET',headers:{Accept:'audio/*, application/ogg, */*;q=0.5'},timeoutMs:12000,signal:req.signal},maxRedirects,open)
     const transcoded=transcodeOggToMp3(full.res,null,{ffmpegPath,signal:req.signal})
     if(transcoded)return transcoded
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
  const stream=new ReadableStream({
   start(controller){controller.enqueue(firstBuf)},
   async pull(controller){
    try{
     const next=await iter.next()
     if(next.done)controller.close()
     else controller.enqueue(Buffer.isBuffer(next.value)?next.value:Buffer.from(next.value))
    }catch(err){controller.error(err)}
   },
   cancel(){res.destroy()}
  })
  return new Response(stream,{status:res.statusCode,headers:outHeaders})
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

 async function finalizeOgg(req,deferred){
  if(deferred.head){
   if(transcodeOgg){
    const h=new Headers(privateHeaders)
    h.set('Content-Type','audio/mpeg')
    h.set('Accept-Ranges','none')
    h.set('X-LX-Source','lx-stream-transcode')
    return new Response(null,{status:200,headers:h})
   }
   return new Response(null,{status:200,headers:{...privateHeaders,'Content-Type':'audio/ogg','Accept-Ranges':'bytes','X-LX-Source':'lx-stream'}})
  }
  if(transcodeOgg){
   const range=makeRangeHeader(req)
   if(range&&!/^bytes=0-/.test(range)){
    deferred.res.destroy()
    const full=await followPublic(deferred.targetUrl,{method:'GET',headers:{Accept:'audio/*, application/ogg, */*;q=0.5'},timeoutMs:12000,signal:req.signal},maxRedirects,open)
    const transcoded=transcodeOggToMp3(full.res,null,{ffmpegPath,signal:req.signal})
    if(transcoded)return transcoded
   }else{
    const transcoded=transcodeOggToMp3(deferred.res,deferred.firstBuf,{ffmpegPath,signal:req.signal,iter:deferred.iter})
    if(transcoded)return transcoded
   }
  }
  const iter=deferred.iter||deferred.res[Symbol.asyncIterator]()
  const stream=new ReadableStream({
   start(controller){controller.enqueue(deferred.firstBuf)},
   async pull(controller){
    try{
     const next=await iter.next()
     if(next.done)controller.close()
     else controller.enqueue(Buffer.isBuffer(next.value)?next.value:Buffer.from(next.value))
    }catch(err){controller.error(err)}
   },
   cancel(){deferred.res.destroy()}
  })
  return new Response(stream,{status:deferred.rawStatus,headers:deferred.rawHeaders})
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
export {parsePublicUrl,isAudioMime,pickAudioContentType}
