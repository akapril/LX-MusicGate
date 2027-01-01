import {prepareLikedSync,publishLiked} from './liked-sync.js'
import {activeUsers} from './accounts.js'
import {readJson,cloudMatchPolicy} from './netease-import.js'
import {searchAll} from './search.js'
import {evictUserTrack} from './track-store.js'
import {runDueSubscriptions,subscriptionTask} from '../providers/subscriptions.js'
import {subscriptionSchema,subscriptionStore} from '../shared/subscription-store.js'

const ready=new WeakMap()
async function prepare(db){
 if(!ready.has(db)){
  const create=async()=>{
   await prepareLikedSync(db)
   for(const sql of subscriptionSchema)await db.prepare(sql).run()
  }
  ready.set(db,create().catch(err=>{ready.delete(db);throw err}))
 }
 await ready.get(db)
}

function service(db,user){
 const query={
  onPublish:publishLiked,
  first:(sql,args)=>db.prepare(sql).bind(...args).first(),
  all:async(sql,args)=>(await db.prepare(sql).bind(...args).all()).results,
  run:(sql,args)=>db.prepare(sql).bind(...args).run(),
  batch:statements=>db.batch(statements.map(([sql,args])=>db.prepare(sql).bind(...args)))
 }
 return {store:subscriptionStore(query,user,true,t=>t.id),readJson,search:searchAll,
  keepNative:async()=>(await cloudMatchPolicy(db)).keepNative,
  searchSources:async()=>(await cloudMatchPolicy(db)).searchSources,
  published:ids=>{for(const id of new Set(ids))if(id)evictUserTrack(user,id)}}
}
export async function cloudSubscriptions(db,user){
 await prepare(db)
 return service(db,user)
}

export async function syncCloudSubscriptions(env){
 const users=await activeUsers(env,'subscriptions')
 if(!users.length)return
 const db=env.DB
 await prepare(db)
 const now=Date.now()
 const {results}=await db.prepare(`SELECT username,sourceId FROM playlist_subscriptions
  WHERE dueAt<=? AND leaseUntil<=? AND username IN (SELECT value FROM json_each(?))
  ORDER BY dueAt,rowid LIMIT 1`).bind(now,now,JSON.stringify(users)).all()
 await runDueSubscriptions(results,user=>service(db,user))
}

export async function cloudSubscriptionTasks(env){
 const users=await activeUsers(env,'subscriptions')
 const db=env.DB
 await prepare(db)
 const {results}=await db.prepare(`SELECT username,summary,revision,leaseUntil FROM playlist_subscriptions
  WHERE username IN (SELECT value FROM json_each(?)) ORDER BY username,rowid`).bind(JSON.stringify(users)).all()
 return results.map(row=>subscriptionTask(row,service(db,row.username)))
}
