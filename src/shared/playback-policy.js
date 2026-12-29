// Only a new playback URL can help on these responses. Never refresh on 416 or 429.
export const canRefreshUrl=status=>[403,404,410,502,503,504].includes(status)

// Stop waiting for this listener only. Other listeners may still need the lookup.
export async function waitForLookup(signal,deadline,start){
 if(signal.aborted||(deadline!=null&&deadline<=Date.now()))return
 let timer
 const done=Promise.withResolvers()
 const stop=()=>done.resolve()
 signal.addEventListener('abort',stop,{once:true})
 if(deadline!=null)timer=setTimeout(stop,Math.max(0,deadline-Date.now()))
 try{return await Promise.race([start(),done.promise])}
 finally{
  clearTimeout(timer)
  signal.removeEventListener('abort',stop)
 }
}

// One deadline per shared lookup, independent of how many listeners, scripts
// or qualities are involved. Late completions must check signal before caching.
export async function resolveWithinBudget(run,onTimeout){
 const controller=new AbortController()
 let timer
 const timeout=new Promise(resolve=>{
  timer=setTimeout(()=>{
   controller.abort(new DOMException('Resolution timed out','TimeoutError'))
   resolve(onTimeout())
  },6500)
 })
 try{return await Promise.race([run(controller.signal),timeout])}
 finally{
  clearTimeout(timer)
  controller.abort()
 }
}
