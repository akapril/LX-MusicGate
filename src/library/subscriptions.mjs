import {subscriptionSchema,subscriptionStore} from '../shared/subscription-store.js'

export function collectionSubscriptions(db,username,atomic,trackId,onPublish){
 for(const sql of subscriptionSchema)db.exec(sql)
 const query={
  onPublish,
  first:(sql,args)=>db.prepare(sql).get(...args),
  all:(sql,args)=>db.prepare(sql).all(...args),
  run:(sql,args)=>db.prepare(sql).run(...args),
  batch:statements=>atomic(()=>statements.map(([sql,args])=>db.prepare(sql).run(...args)))
 }
 return subscriptionStore(query,username,false,trackId)
}
