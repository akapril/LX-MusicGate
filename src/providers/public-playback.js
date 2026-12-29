// A bounded, per-recording cache only for verified public-domain editions.
// A playback request is forwarded immediately. Once a complete stream has
// passed its checksum, short-lived seeks no longer need an upstream request.
import {createHash} from 'node:crypto'
export function cachedRecording(req,bytes){
 const size=bytes.length
 const range=req.headers.get('Range')
 let start=0,end=size-1
 const headers=new Headers({'Cache-Control':'private, no-store','Content-Type':'application/ogg','Accept-Ranges':'bytes',
  'X-LX-Source':'commons-api','X-LX-Validated':'yes','X-LX-Cache':'hit'})
 if(range){
  const m=/^bytes=(\d*)-(\d*)$/.exec(range)
  if(m){
   start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
   if(m[1]&&m[2])end=Math.min(end,Number(m[2]))
  }
  if(!m||start>end||!Number.isSafeInteger(start))return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}})
  headers.set('Content-Range','bytes '+start+'-'+end+'/'+size)
 }
 headers.set('Content-Length',String(end-start+1))
 return new Response(req.method==='HEAD'?null:bytes.subarray(start,end+1),{status:range?206:200,headers})
}
function readWithin(reader,ms){
 let timer
 const stall=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('STREAM_STALLED')),ms)})
 return Promise.race([reader.read(),stall]).finally(()=>clearTimeout(timer))
}
export function relayRecording(req,upstream,file,reopen,onVerified,{timeout=10000}={}){
 if(!upstream.ok||!upstream.body||req.method==='HEAD')return upstream
 const span=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(upstream.headers.get('content-range')||'')
 const start=span?Number(span[1]):0
 const end=span?Number(span[2])+1:file.size
 const size=end-start
 const invalid=()=>{
  upstream.body.cancel().catch(()=>{})
  return new Response(null,{status:502})
 }
 if(upstream.status===206&&(!span||Number(span[3])!==file.size)||size<=0||end>file.size||
    Number(upstream.headers.get('content-length'))!==size)return invalid()
 let reader=upstream.body.getReader(),offset=start,retries=0,closed=false
 const copy=onVerified&&size===file.size?new Uint8Array(file.size):null
 const body=new ReadableStream({
  async pull(controller){
   while(!closed){
    try{
     const {done,value}=await readWithin(reader,timeout)
     if(closed)return
     if(done||!value?.length||offset+value.length>end)throw Error('BAD_LENGTH')
     if(copy)copy.set(value,offset)
     offset+=value.length
     if(offset===end){
      closed=true
      reader.cancel().catch(()=>{})
      if(copy){
       if(createHash('sha1').update(copy).digest('hex')!==file.sha1){controller.error(Error('WRONG_RECORDING'));return}
       onVerified(copy)
      }
     }
     controller.enqueue(value)
     if(closed)controller.close()
     return
    }catch{
     reader.cancel().catch(()=>{})
     if(closed)return
     if(++retries>2){closed=true;controller.error(Error('STREAM_STOPPED'));return}
     const range='bytes='+offset+'-'+(end-1)
     const next=await reopen(new Request('https://localhost/',{headers:{Range:range}})).catch(()=>null)
     if(closed){await next?.body?.cancel();return}
     if(next?.status!==206||!next.body||next.headers.get('content-range')!=='bytes '+offset+'-'+(end-1)+'/'+file.size||
        Number(next.headers.get('content-length'))!==end-offset){
      await next?.body?.cancel()
      closed=true
      controller.error(Error('RESUME_FAILED'))
      return
     }
     reader=next.body.getReader()
    }
   }
  },
  cancel(){closed=true;return reader.cancel().catch(()=>{})}
 })
 const headers=new Headers(upstream.headers)
 headers.set('X-LX-Cache','miss')
 return new Response(body,{status:upstream.status,headers})
}
