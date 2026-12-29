import dns from 'node:dns/promises'
import https from 'node:https'
import {BlockList,isIP} from 'node:net'

// Treat every IANA special-purpose prefix as non-public, including 198.18/15
// used by local fake-IP proxies. IPv6 must also be in global unicast space.
const reserved=new BlockList()
for(const block of [
 '0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
 '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.31.196.0/24','192.52.193.0/24',
 '192.88.99.0/24','192.168.0.0/16','192.175.48.0/24','198.18.0.0/15',
 '198.51.100.0/24','203.0.113.0/24','224.0.0.0/3',
 '2001::/23','2001:db8::/32','2002::/16','2620:4f:8000::/48','3ffe::/16','3fff::/20'
]){
 const [ip,bits]=block.split('/')
 reserved.addSubnet(ip,Number(bits),ip.includes(':')?'ipv6':'ipv4')
}
export function isPublic({address,family}){
 if(isIP(address)!==family||address.includes('%'))return false
 if(family===4)return !reserved.check(address)
 return family===6&&/^[23][a-f0-9]{3}:/i.test(address)&&!reserved.check(address,'ipv6')
}
const fail=()=>{throw Error('HTTPS_REQUEST_FAILED')}
function endpoint(value){
 const input=value instanceof URL?value.href:value
 if(typeof input!=='string'||input.length>4096||!/^https:\/\/[^/?#@]+(?:[/?]|$)/i.test(input)||
    /[\s\x00-\x1f\x7f\\#]/u.test(input))fail()
 const url=new URL(input)
 if(url.protocol!=='https:'||url.port||url.username||url.password)fail()
 const host=url.hostname.replace(/^\[|\]$/g,'')
 if(!isIP(host)&&(!host.includes('.')||host.length>253||
   /\.(?:localhost|local|localdomain|internal|lan|arpa|onion|invalid|test)$/.test(host)||
   host.split('.').some(s=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))))fail()
 return {url,host}
}

export async function addressFor(host,signal){
 const family=isIP(host)
 if(family){
  if(!isPublic({address:host,family}))fail()
  return {address:host,family}
 }
 // Fail closed on a mixed answer. Never ask DNS again during the TLS handshake.
 let abort
 try{
  const cancelled=new Promise((_,reject)=>{
   abort=()=>reject(Error('CANCELLED'))
   signal.addEventListener('abort',abort,{once:true})
  })
  const results=await Promise.race([dns.lookup(host,{all:true}),cancelled])
  if(!results.length||!results.every(isPublic))fail()
  return results.find(r=>r.family===4)||results[0]
 }finally{signal.removeEventListener('abort',abort)}
}

// A temporary URL must originate from a single unambiguous Location header.
// openHttps revalidates and pins the destination before opening the second hop.
export function mediaRedirectTarget(response){
 try{
  if(![302,303,307].includes(response.statusCode))fail()
  const value=response.headers.location
  const locations=response.headersDistinct?.location
  if(typeof value!=='string'||(locations&&locations.length!==1))fail()
  const {url,host}=endpoint(value)
  const family=isIP(host)
  if(family&&!isPublic({address:host,family}))fail()
  return url.href
 }catch{fail()}
}

// Keep Host, SNI and certificate checks on the original URL. No shared agent,
// ambient proxy, automatic redirect, cookies or second DNS lookup.
export async function openHttps(value,{method='GET',headers={},body,signal,timeoutMs=10000,allowMediaRedirect=false,inspectAudioLocation=false}={}){
 try{
  const {url,host}=endpoint(value)
  if(!['GET','HEAD','PROPFIND'].includes(method)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1)fail()
  if(body!=null&&(method!=='PROPFIND'||typeof body!=='string'&&!Buffer.isBuffer(body)))fail()
  const out=Object.create(null)
  for(const [name,val] of (headers instanceof Headers?headers:Object.entries(headers))){
   const key=name.toLowerCase()
   if(!/^(?:accept|authorization|depth|content-type|content-length|accept-encoding|range|user-agent|if-range|if-modified-since|if-none-match|cache-control)$/.test(key)||
     Object.hasOwn(out,key)||!['string','number'].includes(typeof val))fail()
   if(key==='content-length'&&String(val)!==String(Buffer.byteLength(body??'')))fail()
   out[key]=String(val)
  }
  // A caller inspecting an anonymous media HEAD may check one Location
  // itself. This transport never follows it or sends credentials to it.
  const inspect=inspectAudioLocation===true&&method==='HEAD'&&
   Object.keys(out).length===1&&out.accept?.startsWith('audio/')
  const media=allowMediaRedirect===true&&['GET','HEAD'].includes(method)&&
   !!out.authorization&&out.accept?.startsWith('audio/')&&/\.(?:mp3|m4a|aac|flac|opus|ogg|wav)$/i.test(url.pathname)
  out['accept-encoding']='identity'
  const timeout=AbortSignal.timeout(timeoutMs)
  const limit=signal?AbortSignal.any([signal,timeout]):timeout
  limit.throwIfAborted()
  const {address,family}=await addressFor(host,limit)
  limit.throwIfAborted()
  return await new Promise((resolve,reject)=>{
   const request=https.request(url,{
    method,headers:out,agent:false,rejectUnauthorized:true,autoSelectFamily:false,
    signal:limit,family,
    lookup(name,opts,done){
     if(name!==host)return done(Error('UNEXPECTED_HOST'))
     if(opts.all)return done(null,[{address,family}])
     done(null,address,family)
    }
   },res=>{
    if(res.statusCode>=300&&res.statusCode<400){
     if((media||inspect)&&[302,303,307].includes(res.statusCode))return resolve(res)
     res.destroy()
     reject(Error('REDIRECT_REJECTED'))
    }else resolve(res)
   })
   request.once('error',reject)
   request.once('upgrade',(_,socket)=>{
    socket.destroy()
    reject(Error('UPGRADE_REJECTED'))
   })
   request.end(body)
  })
 }catch(error){
  if(['ECONNRESET','ETIMEDOUT','EPIPE','EAI_AGAIN'].includes(error?.code))
   throw Object.assign(Error('HTTPS_REQUEST_FAILED'),{transient:true})
  fail()
 }
}

const limitBytes=256*1024
const allowedMime=/^(?:text\/(?:javascript|plain|ecmascript)|application\/(?:javascript|x-javascript|ecmascript))$/i
export async function importScript(value){
 let res
 try{
  if(typeof value!=='string')fail()
  const {url}=endpoint(value)
  // Script endpoints may be dynamic or extensionless. Reject recognizable
  // media paths before request and check MIME before consuming any response.
  const path=decodeURIComponent(url.pathname)
  if(/\.(?:mp[234]|m4[abv]|aac|aiff?|ape|alac|flac|oga|ogg|opus|wav|webm|wma|m3u8?)(?:$|[;/])/i.test(path))fail()
  const get=()=>openHttps(url,{headers:{accept:'text/javascript, application/javascript, text/plain'}})
  try{res=await get()}catch(error){
   if(!error.transient)throw error
   // At most one retry, revalidating all public addresses on the new connection.
   res=await get()
  }
  const [type,...params]=(res.headers['content-type']||'').split(';').map(s=>s.trim())
  const size=res.headers['content-length']
  if(res.statusCode!==200||!allowedMime.test(type)||
    params.some(p=>/^charset\s*=/i.test(p)&&!/^charset\s*=\s*"?utf-?8"?$/i.test(p))||
    (size!==undefined&&(!/^\d+$/.test(size)||Number(size)>limitBytes))||
    (res.headers['content-encoding']||'identity').toLowerCase()!=='identity')fail()
  const chunks=[]
  let bytes=0
  for await(const chunk of res){
   bytes+=chunk.byteLength
   if(bytes>limitBytes)fail()
   chunks.push(chunk)
  }
  if(size!==undefined&&Number(size)!==bytes)fail()
  const script=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
  if(script.includes('\0')||/^\s*</u.test(script)||!/\blx\b/u.test(script))fail()
  return script
 }catch{throw Error('SOURCE_IMPORT_FAILED')}
 finally{res?.destroy()}
}
