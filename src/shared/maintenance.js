import {randomUUID} from 'node:crypto'
import {poolDay} from '../providers/discovery-pool.js'

export const taskActions=['listTasks','runTask','pauseTask','resumeTask']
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
 async function schedule(id,state){
  const prev=state.history?.[0]
  if(id==='charts'){
   const total=await chartCount()
   const due=cloud?(Math.floor(Date.now()/chartInterval)+1)*chartInterval:
    Math.max(Date.now(),Date.parse(prev?.lastRun)+chartInterval||0)
   return {total,due:total?due:null}
  }
  const pool=await poolStatus()
  const previous=Date.parse(pool.updatedAt)||0
  const retry=prev?.status==='error'?Date.parse(prev.lastRun)+1800000:0
  return {pool,due:Math.max(Date.now(),previous+poolDay,retry)}
 }
 async function describe(id){
  const state=await store.read(id)
  const {due,pool,total}=await schedule(id,state)
  const {paused=false,history=[]}=state
  const prev=history[0],active=running(state)
  const lastRun=prev?.lastRun||pool?.updatedAt||null
  const status=active?'running':paused?'paused':prev?.status||'idle'
  return {id,name:titles[id],status,paused,history,lastRun,
   started:active?state.started:null,nextRun:paused||!due?null:iso(due),
   durationMs:prev?.durationMs??null,processed:prev?.processed??pool?.count??0,total:total??null,
   message:active?'正在刷新，完成后可查看结果。':prev?.message||(!due?'没有已启用的榜单或在线音源。':'等待首次执行。')}
 }
 async function execute(id,automatic=false){
  if(automatic){
   const state=await store.read(id)
   if(state.paused||running(state))return
   const {due}=await schedule(id,state)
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
 async function request({action,id}){
  const fail=(status,message)=>({status,body:{ok:false,message}})
  try{
   let message=''
   if(action!=='listTasks'){
    if(typeof id!=='string'||id.length>100)return fail(400,'无效的任务。')
    if(!Object.hasOwn(titles,id)){
     const item=(await subscriptions()).find(item=>item.task.id===id)
     if(!item)return fail(404,'任务已不存在，请刷新列表。')
     const result=await item.control(action)
     if(!result)return fail(409,busy.message)
     message=result.message
    }else if(action==='runTask'){
     const result=await execute(id)
     if(result.busy)return fail(409,busy.message)
     message=result.message
    }else{
     const paused=action==='pauseTask'
     await change(id,state=>({...state,paused}))
     message=paused?'已暂停定时刷新。正在执行的刷新仍会完成。':'已恢复定时刷新。'
    }
   }
   const [charts,pool,rows]=await Promise.all([describe('charts'),describe('pool'),subscriptions()])
   return {status:200,body:{ok:true,tasks:[charts,pool,...rows.map(row=>row.task)],message}}
  }catch{return fail(503,'暂时无法读取或更新任务，请稍后重试。')}
 }
 async function errors(){
  const rows=await Promise.all(Object.keys(titles).map(id=>store.read(id)))
  return rows.filter(row=>!row.paused&&!running(row)&&row.history?.[0]?.status==='error').length
 }
 return {request,execute,errors}
}
