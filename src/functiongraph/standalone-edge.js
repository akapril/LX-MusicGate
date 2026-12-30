import {Buffer} from 'node:buffer'
import {createInvocation,invocationBody} from '../shared/functiongraph-invoke.js'
import {signature,validKey} from '../shared/functiongraph-protocol.js'
import {importAddress} from '../lx/lx-scripts.js'
import {openAudio} from '../cloud/audio-proxy.js'
import {allow,inputHeaders,outputHeaders,maxMessage,readLimited,selectHeaders} from './standalone-wire.js'

const privateHeaders={'cache-control':'private, no-store','referrer-policy':'no-referrer','x-lx-runtime':'FunctionGraph','x-content-type-options':'nosniff'}
const fail=status=>new Response(null,{status,headers:privateHeaders})

async function audio(req,address,send){
 const fetchImpl=async(url,init)=>{
  for(let hop=0;hop<=4;hop++){
   url=importAddress(url)
   const res=await send(url,{...init,redirect:'manual'})
   if(![301,302,303,307,308].includes(res.status)||!res.headers.has('location'))return res
   await res.body?.cancel()
   url=new URL(res.headers.get('location'),url).href
  }
  throw Error('Too many redirects')
 }
 const up=await openAudio(req,address,{fetchImpl})
 if(![200,206,416].includes(up.status))return fail(502)
 const headers={...privateHeaders,...selectHeaders(up.headers,['content-length','content-type','content-range','accept-ranges'])}
 headers['accept-ranges']||='bytes'
 const type=headers['content-type']?.split(';')[0].trim().toLowerCase()
 if(type==='audio/x-flac')headers['content-type']='audio/flac'
 if(type==='audio/x-aac')headers['content-type']='audio/aac'
 if(type==='audio/mp3'||type==='audio/x-mpeg')headers['content-type']='audio/mpeg'
 return new Response(up.body,{status:up.status,headers})
}

async function forward(req,env,send){
 const url=new URL(req.url)
 if(url.protocol!=='https:'||!allow(url,req.method))return fail(404)
 const headers=selectHeaders(req.headers,inputHeaders)
 if(headers.origin&&headers.origin!==url.origin)return fail(403)
 const client=createInvocation(env)
 if(!client||!validKey(env.LX_FG_KEY))return fail(503)
 const payload=req.method==='POST'?(await readLimited(req)).toString('base64'):''
 const body=JSON.stringify({v:1,op:'http',method:req.method,url:url.href,headers,payload})
 const time=String(Date.now())
 const event=JSON.stringify({httpMethod:'POST',isBase64Encoded:false,body,headers:{
  'X-LX-Time':time,'X-LX-Signature':signature(env.LX_FG_KEY,time,body)
 }})
 if(Buffer.byteLength(event)>maxMessage)return fail(413)
 const signal=AbortSignal.any([req.signal,AbortSignal.timeout(49000)])
 for(const delay of [0,240,650,1400,2600,4000]){
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay))
  const response=await send(client.url,{method:'POST',body:event,headers:client.sign(event,String(Date.now())),redirect:'manual',signal})
  // A new IAM grant can take time to reach every FunctionGraph frontend.
  // Retry only explicit admission failures, never a timeout or an application error.
  if(response.status===403){
   const denial=await response.json().catch(()=>null)
   if(denial?.error_code==='FSS.0403'&&denial.error_msg==='user not permitted')continue
   return fail(502)
  }
  if(response.status===429){await response.body?.cancel();continue}
  if(!response.ok||response.redirected||response.headers.get('x-is-func-err')==='true'){
   await response.body?.cancel()
   return fail(502)
  }
  const outer=JSON.parse((await readLimited(response,maxMessage+8192)).toString())
  const reply=invocationBody(outer)
  if(reply?.v!==1||!reply.data)return fail(502)
  const data=reply.data
  if(data.audio){
   if(!/^\/rest\/(?:stream|download)(?:\.view)?$/.test(url.pathname))return fail(502)
   return audio(req,data.audio,send)
  }
  if(!Number.isInteger(data.status)||data.status<200||data.status>599||typeof data.payload!=='string')return fail(502)
  const out=selectHeaders(new Headers(data.headers),outputHeaders)
  if(out.location)out.location=importAddress(out.location)
  const bytes=data.payload&&req.method!=='HEAD'?Buffer.from(data.payload,'base64'):null
  return new Response(bytes,{status:data.status,headers:{...out,...privateHeaders}})
 }
 return fail(503)
}

export async function serve(req,env,send=fetch){
 try{return await forward(req,env,send)}
 catch(e){return fail(e instanceof RangeError?413:e?.name==='TimeoutError'?504:502)}
}
export default {fetch:(req,env)=>serve(req,env)}
