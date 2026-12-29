import {maintenance} from '../shared/maintenance.js'
import {preferences,poolStatus,refreshPool,refreshChartsInD1,clearChartCache} from './discovery.js'
import {cloudSubscriptionTasks} from './subscriptions.js'

const ready=new WeakMap()
function prepare(db){
 if(!ready.has(db)){
  const init=db.prepare(`CREATE TABLE IF NOT EXISTS maintenance_tasks (
   id TEXT PRIMARY KEY, version TEXT NOT NULL, state TEXT NOT NULL
  )`).run()
  ready.set(db,init.catch(error=>{ready.delete(db);throw error}))
 }
 return ready.get(db)
}
export function cloudMaintenance(env){
 const db=env.DB
 return maintenance({
  store:{
   async read(id){
    await prepare(db)
    const row=await db.prepare('SELECT state FROM maintenance_tasks WHERE id=?').bind(id).first()
    return row?JSON.parse(row.state):{}
   },
   async write(id,version,next){
    const q=version?
     db.prepare('UPDATE maintenance_tasks SET version=?,state=? WHERE id=? AND version=?')
      .bind(next.version,JSON.stringify(next),id,version):
     db.prepare('INSERT OR IGNORE INTO maintenance_tasks(id,version,state) VALUES(?,?,?)')
      .bind(id,next.version,JSON.stringify(next))
    const r=await q.run()
    return (r.meta?.changes??r.changes)>0
   }
  },
  cloud:true,chartInterval:1800000,
  chartCount:async()=>(await preferences(env)).enabledCharts.length,
  poolStatus:()=>poolStatus(db),
  async refreshCharts(){
   const count=await refreshChartsInD1(env)
   clearChartCache()
   return count
  },
  refreshPool:()=>refreshPool(db),
  subscriptions:()=>cloudSubscriptionTasks(env)
 })
}
