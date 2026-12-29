import {readFileSync} from 'node:fs'
import {maintenance} from '../shared/maintenance.js'
import {subscriptionTask} from '../providers/subscriptions.js'

export function nodeMaintenance({dataDir,testing,atomic,users,subscriptions,chartCount,poolStatus,refreshPool,refreshCharts}){
 const file=new URL('maintenance.json',dataDir)
 // Keep unreadable state from disabling media playback or silently
 // discarding pause settings. The scheduler retries after a repair.
 let states=testing?{}:null
 function load(){
  if(states)return states
  let data
  try{data=JSON.parse(readFileSync(file,'utf8'))}
  catch(error){
   if(error.code!=='ENOENT')throw error
   data={}
  }
  const object=value=>value&&typeof value==='object'&&!Array.isArray(value)
  if(!object(data)||Object.values(data).some(item=>!object(item)||
    typeof item.version!=='string'||(item.history!=null&&!Array.isArray(item.history))))throw Error('Invalid task state')
  states=data
  return states
 }
 const store={
  read:id=>load()[id]||{},
  write(id,version,next){
   if(states[id]?.version!==version)return false
   const updated={...states,[id]:next}
   if(!testing)atomic(file,updated)
   states=updated
   return true
  }
 }
 const chartInterval=Math.max(300000,Number(process.env.LX_CHART_REFRESH_MS)||1800000)
 return maintenance({store,chartInterval,chartCount,poolStatus,refreshPool,refreshCharts,
  async subscriptions(){
   const tasks=[]
   for(const username of Object.keys(users)){
    try{
     const service=subscriptions(username)
     if(!service)continue
     for(const row of await service.store.taskRows())tasks.push(subscriptionTask(row,service))
    }catch{console.warn('Unable to load subscription tasks for one account')}
   }
   return tasks
  }
 })
}
