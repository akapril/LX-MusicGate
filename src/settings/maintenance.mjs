import {maintenance} from '../shared/maintenance.js'
import {subscriptionTask} from '../providers/subscriptions.js'

export function nodeMaintenance({dataDir,testing,read,atomic,users,subscriptions,chartCount,poolStatus,refreshPool,refreshCharts}){
 const file=new URL('maintenance.json',dataDir)
 let states={}
 if(!testing)states=JSON.parse(read(file,'{}'))
 const store={
  read:id=>states[id]||{},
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
