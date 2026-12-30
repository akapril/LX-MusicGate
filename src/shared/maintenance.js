import {randomUUID} from 'node:crypto'

export const taskActions=['listTasks','runTask','pauseTask','resumeTask','getMaintenanceSettings','setMaintenanceSettings']
export const defaultMaintenance=Object.freeze({chartMinutes:0,poolHours:24,subscriptionSync:true,scriptChecks:true})
export const chartOptions=[0,30,60,120,360,720,1440]
export const poolOptions=[6,12,24,48,72]
export function validMaintenance(settings){
 return settings&&Object.keys(settings).length===4&&chartOptions.includes(settings.chartMinutes)&&
  poolOptions.includes(settings.poolHours)&&typeof settings.subscriptionSync==='boolean'&&typeof settings.scriptChecks==='boolean'
}
const titles={charts:'榜单刷新',pool:'发现池刷新'}
const leaseMs=180000
const iso=ms=>new Date(ms).toISOString()
const running=state=>Date.parse(state.started)+leaseMs>Date.now()
const busy={ok:false,busy:true,message:'任务正在执行或状态已变化，请刷新后再试。'}
const failure={ok:false,message:'未能完成刷新，请检查上游服务与存储状态。'}

// Task state contains only operational data. Each mutation compares a version
// so two Worker isolates cannot both own the same refresh.
export function maintenance({store,chartInterval,cloud=false,chartCount,poolStatus,refreshCharts,refreshPool,subscriptions}){
 async function change(id,transform){
  for(let attempt=0;attempt<3;attempt++){
   const before=await store.read(id)
   const next=transform(before)
   if(!next)return null
   const updated={...next,version:randomUUID()}
   if(await store.write(id,before.version,updated))return updated
  }
  throw Error('Task state changed')
 }
 async function settings(){
  const {policy}=await store.read('settings')
  if(policy===undefined)return defaultMaintenance
  if(!validMaintenance(policy))throw Error('Invalid maintenance settings')
  return policy
 }
 async function schedule(id,state,policy){
  const interval=policy.chartMinutes*60000||chartInterval
  const prev=state.history?.[0]
  if(id==='charts'){
   const total=await chartCount()
   const due=cloud?(Math.floor(Date.now()/interval)+1)*interval:
    Math.max(Date.now(),Date.parse(prev?.lastRun)+interval||0)
   return {total,due:total?due:null}
  }
  const pool=await poolStatus()
  const previous=Date.parse(pool.updatedAt)||0
  const retry=prev?.status==='error'?Date.parse(prev.lastRun)+1800000:0
  return {pool,due:Math.max(Date.now(),previous+policy.poolHours*3600000,retry)}
 }
 async function describe(id,policy){
  const state=await store.read(id)
  const {due,pool,total}=await schedule(id,state,policy)
  const {paused=false,history=[]}=state
  const prev=history[0],active=running(state)
  const lastRun=prev?.lastRun||pool?.updatedAt||null
  const status=active?'running':paused?'paused':prev?.status||'idle'
  return {id,name:titles[id],status,paused,history,lastRun,
   started:active?state.started:null,nextRun:paused||!due?null:iso(due),
   durationMs:prev?.durationMs??null,processed:prev?.processed??pool?.count??0,total:total??null,
   message:active?'正在刷新，完成后可查看结果。':prev?.message||(!due?'没有已启用的榜单或在线音源。':'等待首次执行。')}
 }
 async function execute(id,automatic=false,scheduledTime,policy){
  if(automatic){
   policy??=await settings()
   // The Worker wakes at half-hour intervals for catalog work. Select only
   // the configured boundaries, including with older 30-minute cron triggers.
   if(cloud&&id==='charts'&&policy.chartMinutes&&
      Math.floor((scheduledTime??Date.now())/60000)%policy.chartMinutes!==0)return
   const state=await store.read(id)
   if(state.paused||running(state))return
   const {due}=await schedule(id,state,policy)
   if(!due||(!cloud||id==='pool')&&due>Date.now())return
  }
  const started=Date.now(),token=randomUUID()
  const claim=await change(id,state=>{
   if(running(state)||automatic&&state.paused)return
   return {...state,token,started:iso(started)}
  })
  if(!claim)return busy
  let result
  try{
   if(id==='pool'){
    result=await refreshPool()
   }else{
    const total=await chartCount()
    const count=total?await refreshCharts():0
    const message=total?'已刷新 '+count+'/'+total+' 个榜单。'+(count<total?'部分榜单未返回有效数据，已保留可用缓存。':''):
     '请先启用榜单和在线音源。'
    result={ok:total>0&&count===total,count,total,message}
   }
  }catch{result=failure}
  const entry={lastRun:iso(started),automatic,durationMs:Math.max(0,Date.now()-started),
   status:result.ok?'ready':'error',processed:result.count||0,total:result.total??null,message:result.message}
  await change(id,state=>{
   if(state.token!==token)return
   return {paused:!!state.paused,history:[entry,...(state.history||[])].slice(0,10)}
  })
  return result
 }
 async function request({action,id,settings:next}){
  const fail=(status,message)=>({status,body:{ok:false,message}})
  try{
   if(action==='setMaintenanceSettings'){
    if(!validMaintenance(next))return fail(400,'维护设置无效。')
    await change('settings',()=>({policy:next}))
    return {status:200,body:{ok:true,settings:next}}
   }
   const policy=await settings()
   if(action==='getMaintenanceSettings')return {status:200,body:{ok:true,settings:policy}}
   let message='',taskSucceeded
   if(action!=='listTasks'){
    if(typeof id!=='string'||id.length>100)return fail(400,'无效的任务。')
    if(!Object.hasOwn(titles,id)){
     const item=(await subscriptions()).find(item=>item.task.id===id)
     if(!item)return fail(404,'任务已不存在，请刷新列表。')
     const result=await item.control(action)
     if(!result)return fail(409,busy.message)
     if(action==='runTask')taskSucceeded=result.completed===true
     message=result.message
    }else if(action==='runTask'){
     const result=await execute(id)
     if(result.busy)return fail(409,busy.message)
     taskSucceeded=result.ok===true
     message=result.message
    }else{
     const paused=action==='pauseTask'
     await change(id,state=>({...state,paused}))
     message=paused?'已暂停定时刷新。正在执行的刷新仍会完成。':'已恢复定时刷新。'
    }
   }
   const [charts,pool,rows]=await Promise.all([describe('charts',policy),describe('pool',policy),subscriptions()])
   const tasks=rows.map(({task})=>policy.subscriptionSync?task:{...task,nextRun:null,automaticDisabled:true})
   return {status:200,body:{ok:true,tasks:[charts,pool,...tasks],message,taskSucceeded}}
  }catch{return fail(503,'暂时无法读取或更新任务，请稍后重试。')}
 }
 async function errors(){
  const rows=await Promise.all(Object.keys(titles).map(id=>store.read(id)))
  return rows.filter(row=>!row.paused&&!running(row)&&row.history?.[0]?.status==='error').length
 }
 return {request,execute,errors,settings}
}
