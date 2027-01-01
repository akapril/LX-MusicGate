// One serial queue and a durable search allowance shared by all local accounts.
const limit=200,dayMs=86400000
const initial={learn:true,auto:false,paused:false,list:null,added:0,checked:0,errors:0}
export function fallbackJobs({state,save,guard,store,providers,search,now=Date.now}){
 const accounts=new Map(Object.entries(state?.accounts||{}))
 const plans=new Map()
 // Search pressure is shared by this process. Never associate a limit with a
 // particular account, query, track or upstream response body.
 const limits=new Map(Object.entries(state?.limits||{}).filter(([,until])=>Number.isSafeInteger(until)&&until>now()))
 const cooldowns=()=>providers().filter(source=>limits.get(source)>now()).map(source=>({source,until:limits.get(source)}))
 function persist(rows){
  save({day,used,limits:Object.fromEntries(limits),accounts:rows})
 }
 function onLimit(source,until){
  if(!Number.isSafeInteger(until)||until<=now()||limits.get(source)>=until)return
  limits.set(source,until)
  // Persist independently of the task token, even if the user just paused.
  persist(Object.fromEntries(accounts))
 }
 let day=state?.day,used=state?.used||0,active=0,idleAt=0,busy=false,next=0
 const today=()=>Math.floor((now()+8*3600000)/dayMs)
 const get=user=>accounts.get(user)||initial
 function update(user,patch){
  const row={...get(user),...patch}
  persist({...Object.fromEntries(accounts),[user]:row})
  accounts.set(user,row)
 }
 function status(user){
  const {learn,auto,paused,list,added,checked,errors,retryAt}=get(user)
  return {learn,auto,paused,list,added,checked,errors,retryAt,limit,cooldowns:cooldowns(),used:day===today()?used:0,
   available:!!providers().length,waiting:!!active||idleAt>now()}
 }
 function configure(user,{learn,auto}){
  if(typeof learn!=='boolean'||typeof auto!=='boolean')throw Error('invalid settings')
  update(user,{learn,auto})
  plans.delete(user)
 }
 function preview(user,list){
  const plan=store(user).plan(list,providers())
  return plan&&{total:plan.total,covered:plan.covered,pending:plan.ids.filter(id=>!(get(user).misses?.[id]>now())).length}
 }
 function start(user,list){
  if(!list||!providers().length||!preview(user,list)?.pending)return false
  update(user,{list,paused:false,checked:0,added:0,errors:0,retryAt:0})
  plans.delete(user)
  return true
 }
 function pause(user,paused){update(user,{paused})}
 function foreground(){
  active++
  return ()=>{active--;idleAt=now()+30000}
 }
 function remember(user,row,alt){
  if(get(user).learn&&guard(user)())store(user)?.remember(row,alt)
 }
 async function tick(transferring=()=>false){
  if(busy||transferring()||active||idleAt>now()||!accounts.size)return
  if(day!==today()){day=today();used=0;plans.clear()}
  if(used>=limit)return
  const names=[...accounts.keys()]
  for(let i=0;i<names.length;i++){
   next%=names.length
   const user=names[next++],cfg=get(user)
   if(cfg.paused||(!cfg.auto&&!cfg.list)||cfg.retryAt>now())continue
   const access=guard(user)
   if(!access())continue
   const sources=providers().filter(source=>!(limits.get(source)>now()))
   if(!sources.length)return
   const data=store(user)
   if(!data)continue
   const list=cfg.list||''
   let plan=plans.get(user)
   if(!plan||plan.expires<=now()||plan.sources!==sources.join()){
    // Negative matches are held for one week so an outage or a hard-to-match
    // favourite cannot continually displace the rest of a long playlist.
    const ids=(data.plan(list,sources)?.ids||[]).filter(id=>!(cfg.misses?.[id]>now()))
    plan={ids,sources:sources.join(),expires:now()+3600000}
    plans.set(user,plan)
   }
   if(!plan.ids.length){
    if(list&&!cooldowns().length){update(user,{list:null});plans.delete(user)}
    continue
   }
   const id=plan.ids[0]
   // Reserve before sending any request. Crashes can only reduce the allowance.
   used++
   update(user,{})
   const token=get(user)
   const allowed=()=>get(user)===token&&access()&&!transferring()&&!active&&idleAt<=now()&&
    sources.every(source=>providers().includes(source))
   let limited=false
   const report=(source,until)=>{
    if(!sources.includes(source))return
    limited=true
    onLimit(source,until)
   }
   busy=true
   try{
    const result=await data.fill(list,id,(q,src)=>search(q,src,{background:true,allowed,onLimit:report}),sources,allowed)
    if(!allowed())return
    const misses=Object.fromEntries(Object.entries(cfg.misses||{}).filter(([,expiry])=>expiry>now()))
    // Missing results from paused providers are not evidence of a bad match.
    const paused=cooldowns()
    if(result==='unmatched')misses[id]=Math.min(now()+7*dayMs,...paused.map(c=>c.until))
    const finished=list&&plan.ids.length===1&&!paused.length
    update(user,{misses,...(finished?{list:null}:{}),checked:cfg.checked+1,added:cfg.added+Number(result==='added'),retryAt:0})
    if(finished)plans.delete(user)
    else plan.ids.shift()
   }catch{
    if(!limited&&allowed())update(user,{errors:cfg.errors+1,retryAt:now()+60000})
   }finally{busy=false}
   return
  }
 }
 return {status,configure,preview,start,pause,foreground,remember,tick,onLimit}
}
