import {setImmediate as yieldToIO} from 'node:timers/promises'

// Share the request window across accounts: SQLite work blocks the Node thread.
// Never interrupt a claimed batch. A busy player still allows one batch/minute.
export function subscriptionPacing(now=()=>performance.now()){
 let active=0,quietAt=-Infinity,lastBatch=now()
 const busy=()=>active>0||now()<quietAt
 function start(){
  active++
  let done=false
  return ()=>{
   if(done)return
   done=true
   active--
   quietAt=now()+5000
  }
 }
 async function run(scan){
  if(busy()&&now()-lastBatch<60000)return true
  return scan(busy()?1:2,async()=>{
   await yieldToIO()
   if(busy()&&now()-lastBatch<60000)return false
   lastBatch=now()
   return true
  })
 }
 return {start,run,busy}
}
