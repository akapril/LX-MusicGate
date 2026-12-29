// Public requests are validated and DNS-pinned independently at every hop.
import http from 'node:http'
import https from 'node:https'
import {isIP} from 'node:net'
import {isPublic,addressFor} from './source-import.mjs'

export const maxRedirects=4
const forbiddenReqHeader=/^(?:host|cookie|authorization|connection|content-length|transfer-encoding|upgrade|te|trailer|forwarded|via|expect|set-cookie|proxy-.*|x-forwarded-.*)$/i
const allowedMethods=new Set(['GET','HEAD','POST'])
const redirectCodes=new Set([301,302,303,307,308])
export const isRedirect=status=>redirectCodes.has(status)

export function parsePublicUrl(value){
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

export function sanitizeHeaders(input={}){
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

// Opens a single hop to a validated public HTTP/HTTPS address. DNS is resolved
// once and pinned in the socket lookup callback to prevent DNS rebinding.
export async function openPublic(value,{method='GET',headers={},body,timeoutMs=10000,signal,streaming=false}={}){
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
 // Audio callers own a single deadline through the first block. A per-hop
 // AbortSignal.timeout would also destroy a healthy song during playback.
 let limit=signal
 if(!streaming||!signal){
  const timeout=AbortSignal.timeout(Math.max(100,Math.min(30000,Math.floor(timeoutMs)||10000)))
  limit=signal?AbortSignal.any([signal,timeout]):timeout
 }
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
  if(isRedirect(res.statusCode)&&typeof loc==='string'&&i<hops){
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

export async function readLimited(res,limit){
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

export function isAudioMime(value){
 const mime=String(value||'').split(';')[0].trim().toLowerCase()
 if(!mime)return false
 if(/html|json|xml|javascript|text\/|image\//.test(mime))return false
 return /^(?:audio\/|application\/ogg$|application\/octet-stream$|binary\/octet-stream$|video\/(?:mp4|webm|ogg)$)/.test(mime)
}

export function isHtmlLike(buf){
 if(!buf?.length)return false
 return /^\s*(?:<!doctype|<html|<head|<\?xml|<script|\{\s*"(?:code|error|msg|message)")/i.test(buf.subarray(0,128).toString('utf8'))
}

export function isOggStream(rawType,url,firstBuf){
 const mime=String(rawType||'').split(';')[0].trim().toLowerCase()
 if(mime==='audio/ogg'||mime==='audio/x-ogg'||mime==='application/ogg')return true
 if(firstBuf?.length>=4&&firstBuf.subarray(0,4).toString('ascii')==='OggS')return true
 try{
  const path=new URL(url).pathname.toLowerCase()
  if(path.endsWith('.ogg')||path.endsWith('.oga'))return true
 }catch{}
 return false
}

export function pickAudioContentType(rawType,url){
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
