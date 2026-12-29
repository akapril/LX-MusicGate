import {span} from '../shared/byte-range.js'
const ua={'User-Agent':'LX-MusicGate/1.0 (public domain audio playback)'}
export function adapter(original){
 const report={source:'none',resolved:false,reason:'No bundled third-party LX source script'}
 return {async probe(){return report},
 async stream(req,{size}){
  const range=req.headers.get('Range')
  const invalid=()=>new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}})
  const wanted=span(range,size)
  if(!wanted)return invalid()
  const {first,last}=wanted
  const contentRange=range?'bytes '+first+'-'+last+'/'+size:null
  // Validate the actual transfer. A separate HEAD doubles startup
  // latency and may refer to different bytes than the client receives.
  let r
  for(let attempt=0;attempt<2;attempt++){
   const controller=new AbortController()
   const timer=setTimeout(()=>controller.abort(),12000)
   try{
    r=await fetch(original,{method:req.method==='HEAD'?'HEAD':'GET',headers:{...ua,...(range?{Range:range}:{})},
     signal:controller.signal,redirect:'manual'})
    break
   }catch{
    if(attempt)return new Response(null,{status:502,headers:{'Cache-Control':'no-store','X-LX-Error':'network'}})
   }finally{clearTimeout(timer)}
  }
  const type=r.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if(r.status!==(range?206:200)||!['application/ogg','audio/ogg'].includes(type)||
     r.headers.get('content-range')!==contentRange||r.headers.get('content-length')!==String(last-first+1)){
   await r.body?.cancel()
   if(r.status===429){
    const raw=r.headers.get('retry-after')||''
    const delay=/^\d{1,8}$/.test(raw)?Number(raw):Math.ceil((Date.parse(raw)-Date.now())/1000)
    const seconds=Number.isFinite(delay)&&delay>0?delay:120
    return new Response(null,{status:429,headers:{'Cache-Control':'no-store','X-LX-Error':'upstream-429','Retry-After':String(seconds)}})
   }
   const reason=[200,206].includes(r.status)?'invalid-audio':'upstream-'+r.status
   return r.status===416?invalid():new Response(null,{status:502,headers:{'Cache-Control':'no-store','X-LX-Error':reason}})
  }
  const headers=new Headers({'Cache-Control':'private,no-store','X-LX-Validated':'yes'})
  for(const k of ['Content-Type','Content-Length','Content-Range','Accept-Ranges'])if(r.headers.has(k))headers.set(k,r.headers.get(k))
  return new Response(r.body,{status:r.status,headers})
 }}
}
