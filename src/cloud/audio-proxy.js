const audioType=/^(?:audio\/|application\/ogg$|(?:application|binary)\/octet-stream$|video\/(?:mp4|webm|ogg)$)/i
const errorPage=/^\s*(?:<!doctype|<html|<head|<body|<script|<\?xml|\{\s*["}]|\[\s*[{\]"])/i

// One deadline covers connecting, following redirects and reading the first audio bytes.
export async function openAudio(req,url,{timeoutMs=8000,fetchImpl=fetch}={}){
 const timeout=()=>new DOMException('Audio startup timed out','TimeoutError')
 const cancelled=()=>new DOMException('Client disconnected','AbortError')
 if(req.signal.aborted)throw cancelled()
 if(timeoutMs<=0)throw timeout()
 const method=req.method==='HEAD'?'HEAD':'GET'
 const headers=new Headers({'User-Agent':'Mozilla/5.0'})
 if(req.headers.get('range'))headers.set('Range',req.headers.get('range'))
 const controller=new AbortController()
 const {signal}=controller
 const stopped=Promise.withResolvers()
 let reader,output
 const disconnect=()=>stop(cancelled())
 const detach=()=>req.signal.removeEventListener('abort',disconnect)
 function stop(reason){
  if(signal.aborted)return
  detach()
  stopped.reject(reason)
  controller.abort(reason)
  output?.error(reason)
  reader?.cancel(reason).catch(()=>{})
 }
 async function start(){
  const up=await fetchImpl(url,{method,headers,redirect:'follow',signal})
  const type=up.headers.get('content-type')?.split(';')[0].trim()
  const success=up.status===200||up.status===206
  const invalid=type&&!audioType.test(type)
  if(signal.aborted||!success||invalid||method==='HEAD'){
   up.body?.cancel().catch(()=>{})
   if(signal.aborted)throw signal.reason
   return new Response(null,success&&invalid?{status:502}:up)
  }
  if(!up.body)return new Response(null,{status:502})
  reader=up.body.getReader()
  let first
  do{first=await reader.read()}while(!first.done&&!first.value.byteLength)
  if(signal.aborted)throw signal.reason
  if(first.done||errorPage.test(new TextDecoder().decode(first.value.subarray(0,128)))){
   reader.cancel().catch(()=>{})
   return new Response(null,{status:502})
  }
  // Replay the inspected bytes once, then read only on demand. Client cancellation
  // stays connected after startup without imposing a timeout on the rest of the song.
  const body=new ReadableStream({
   start(c){output=c;c.enqueue(first.value)},
   async pull(c){
    try{
     const {value,done}=await reader.read()
     if(signal.aborted)return
     if(done){detach();c.close()}
     else c.enqueue(value)
    }catch(error){detach();c.error(error)}
   },
   cancel:disconnect
  },{highWaterMark:0})
  return new Response(body,up)
 }
 req.signal.addEventListener('abort',disconnect,{once:true})
 const timer=setTimeout(()=>stop(timeout()),timeoutMs)
 try{return await Promise.race([start(),stopped.promise])}
 finally{clearTimeout(timer);if(!output)detach()}
}
