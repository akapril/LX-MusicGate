import {openHttps} from './source-import.mjs'

const maxBytes=4*1024*1024
const types={
 mp3:['audio/mpeg','audio/mp3'],m4a:['audio/mp4','audio/x-m4a','audio/m4a'],
 flac:['audio/flac','audio/x-flac'],ogg:['audio/ogg','application/ogg'],
 opus:['audio/ogg','audio/opus','application/ogg'],wav:['audio/wav','audio/wave','audio/x-wav'],
 aac:['audio/aac','audio/x-aac']
}
const unavailable=()=>{throw Error('SERVICE_UNAVAILABLE')}
const safeHeaders={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes'}

function normalize(input){
 try{
  const {root,token}=input
  if(typeof token!=='string'||token.length>4096||!/^[a-zA-Z0-9._~+/-]+=*$/.test(token)||
     typeof root!=='string'||root.length>2048||!/^https:\/\/[^/@]+(?:\/|$)/i.test(root)||
     /[\s\\?#\x00-\x1f\x7f]|%(?:2f|5c|25|2e)|(?:^|\/)\.{1,2}(?:\/|$)/i.test(root))unavailable()
  const url=new URL(root)
  if(url.protocol!=='https:'||url.port||url.username||url.password||
     /[\x00-\x1f\x7f]/.test(decodeURIComponent(url.pathname))||/\/v1\/tracks\/?$/i.test(url.pathname))unavailable()
  if(!url.pathname.endsWith('/'))url.pathname+='/'
  if(url.href.length>3840)unavailable()
  return {root:url.href,token}
 }catch{unavailable()}
}

function contentType(res){
 const h=res.headers
 if((h['content-encoding']||'identity').toLowerCase()!=='identity'||
    ['content-type','content-range','content-length','content-encoding'].some(k=>res.headersDistinct?.[k]?.length>1))unavailable()
 return (h['content-type']||'').split(';')[0].trim().toLowerCase()
}

// Resolve a single range against the indexed file before contacting the service.
export function span(range,size){
 if(range===null)return {first:0,last:size-1}
 const m=/^bytes=(\d{0,16})-(\d{0,16})$/i.exec(range)
 if(!m||(!m[1]&&!m[2]))return null
 const first=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
 const last=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1
 return first<=last?{first,last}:null
}
function unsatisfied(size){
 return new Response(null,{status:416,headers:{...safeHeaders,'Content-Range':'bytes */'+size,'Content-Length':'0'}})
}

// Read only on demand, never pass raw network errors to the caller, and make
// cancelling a downstream request stop the upstream read immediately.
function audioBody(res,remaining){
 const chunks=res[Symbol.asyncIterator]()
 return new ReadableStream({
  async pull(controller){
   try{
    const {done,value}=await chunks.next()
    if(done){
     if(remaining!==0)unavailable()
     controller.close()
     return
    }
    if(!(value instanceof Uint8Array)||(remaining-=value.byteLength)<0)unavailable()
    controller.enqueue(value)
   }catch{
    res.destroy()
    controller.error(Error('SERVICE_UNAVAILABLE'))
   }
  },
  cancel(){res.destroy()}
 })
}

export function serviceTransport(input,open=openHttps){
 const {root,token}=normalize(input)
 const tracks=root+'v1/tracks'
 // openHttps validates and pins public IPs on every call. No redirects or
 // client credentials, cookies, arbitrary request headers or URLs are allowed.
 const headers=Accept=>({Authorization:'Bearer '+token,Accept})
 async function catalog(){
  let res
  try{
   res=await open(tracks,{method:'GET',headers:headers('application/json'),timeoutMs:10000})
   const size=res.headers['content-length']
   if(res.statusCode!==200||contentType(res)!=='application/json'||
      (size!==undefined&&(!/^\d+$/.test(size)||Number(size)>maxBytes)))unavailable()
   const chunks=[]
   let length=0
   for await(const chunk of res){
    if(!(chunk instanceof Uint8Array)||(length+=chunk.byteLength)>maxBytes)unavailable()
    chunks.push(chunk)
   }
   if(size!==undefined&&Number(size)!==length)unavailable()
   return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  }catch{unavailable()}
  finally{res?.destroy()}
 }
 async function stream(request,item){
  let res,timer
  try{
   const {id,format,size}=item
   const {method,signal}=request
   if(!['GET','HEAD'].includes(method)||typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(id)||
      typeof format!=='string'||!Object.hasOwn(types,format)||!Number.isSafeInteger(size)||size<1)unavailable()
   signal?.throwIfAborted()
   const range=request.headers.get('range')
   const wanted=span(range,size)
   if(!wanted)return unsatisfied(size)
   const {first,last}=wanted
   const accept=types[format]
   const outgoing=headers(accept.join(', '))
   if(range!==null)outgoing.Range=range
   // Restrict connection setup without cutting off a long recording after 10s.
   const started=new AbortController()
   timer=setTimeout(()=>started.abort(),10000)
   res=await open(tracks+'/'+id+'/stream',{method,headers:outgoing,
    signal:signal?AbortSignal.any([signal,started.signal]):started.signal,timeoutMs:86400000})
   res.setTimeout?.(30000,()=>res.destroy())
   const h=res.headers
   if(range!==null&&res.statusCode===416&&h['content-range']==='bytes */'+size){
    res.destroy()
    return unsatisfied(size)
   }
   const status=range===null?200:206
   const contentRange=range===null?undefined:'bytes '+first+'-'+last+'/'+size
   const length=last-first+1
   if(res.statusCode!==status||!accept.includes(contentType(res))||
      h['content-length']!==String(length)||h['content-range']!==contentRange)unavailable()
   const out={...safeHeaders,'Content-Type':accept[0],'Content-Length':String(length)}
   if(contentRange)out['Content-Range']=contentRange
   if(method==='HEAD')res.destroy()
   return new Response(method==='HEAD'?null:audioBody(res,length),{status,headers:out})
  }catch{res?.destroy();unavailable()}
  finally{clearTimeout(timer)}
 }
 return {root,catalog,stream}
}
