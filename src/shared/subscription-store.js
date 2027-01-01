import {randomUUID} from 'node:crypto'
import {refsForStorage} from './track-match.js'

// D1 is shared and Node uses a database per user. Keep the same ownership
// checks and conditional writes on both backends.
export const subscriptionSchema=[
 `CREATE TABLE IF NOT EXISTS playlist_subscriptions (
  username TEXT NOT NULL, sourceId TEXT NOT NULL, revision TEXT NOT NULL,
  dueAt INTEGER, leaseUntil INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL, progress TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (username,sourceId)
 )`,
 `CREATE TABLE IF NOT EXISTS playlist_sync_pending (
  username TEXT NOT NULL, sourceId TEXT NOT NULL, trackId TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY (username,sourceId,trackId),
  FOREIGN KEY (username,sourceId) REFERENCES playlist_subscriptions(username,sourceId) ON DELETE CASCADE
 )`,
 'CREATE INDEX IF NOT EXISTS idx_playlist_sync_due ON playlist_subscriptions(dueAt)',
 `CREATE TABLE IF NOT EXISTS playlist_order (
  username TEXT NOT NULL, sourceId TEXT NOT NULL, position INTEGER NOT NULL,
  PRIMARY KEY (username,sourceId)
 )`
]
export function sortPlaylistsByOrder(rows,orderRows){
 if(!Array.isArray(orderRows)||!orderRows.length)return rows
 const positions=new Map(orderRows.map(r=>[String(r.sourceId),r.position]))
 return rows.map((row,idx)=>{
  const m=typeof row.importKey==='string'&&/^wy:(\d{1,20}):/.exec(row.importKey)
  const pos=m&&positions.has(m[1])?positions.get(m[1]):null
  return {row,idx,pos}
 }).sort((a,b)=>{
  if(a.pos!==null&&b.pos!==null)return a.pos-b.pos||a.idx-b.idx
  if(a.pos!==null)return -1
  if(b.pos!==null)return 1
  return a.idx-b.idx
 }).map(x=>x.row)
}
const owner='username=? AND sourceId=?'
// Invalidate pending writes even if the account is re-enabled before they return.
export const revokeLeases=`UPDATE playlist_subscriptions SET leaseUntil=0,revision=? || ':' || sourceId
 WHERE username=? AND leaseUntil>0`
const ownsRevision='EXISTS(SELECT 1 FROM playlist_subscriptions WHERE '+owner+' AND revision=?)'
const changes=result=>result.meta?.changes??result.changes

export function subscriptionStore(db,user,cloud,identify,allowed=()=>true){
 const lists=cloud?'user_playlists':'playlists'
 const owned=cloud?'username=? AND ':''
 const who=cloud?[user]:[]
 // Scheduled work or a task button may hold a service created before revocation.
 // Node checks current permissions just before SQLite. D1 guards the statement itself.
 const gate=cloud&&user!=='lx'?` AND NOT EXISTS(SELECT 1 FROM account_users WHERE username=?
  AND (state<>'active' OR json_extract(permissions,'$.subscriptions')=0))`:''
 const account=gate?[user]:[]
 const find=id=>db.first('SELECT id,entries,importKey FROM '+lists+' WHERE '+owned+'importKey GLOB ?',
  [...who,'wy:'+id+':*'])
 async function list(){
  const rows=await db.all(`SELECT s.summary,o.position AS sortOrder FROM playlist_subscriptions s
   LEFT JOIN playlist_order o ON o.username=s.username AND o.sourceId=s.sourceId
   WHERE s.username=? ORDER BY CASE WHEN o.position IS NULL THEN 1 ELSE 0 END,o.position ASC,s.rowid DESC`,[user])
  return rows.map(r=>{
   const s=JSON.parse(r.summary)
   return Number.isInteger(r.sortOrder)?{...s,sortOrder:r.sortOrder}:s
  })
 }
 async function add(id){
  const now=Date.now()
  const before=await find(id)
  const summary={id,taskId:randomUUID(),name:'歌单 '+id,playlistId:before?.id||null,matched:0,total:0,processed:0,status:'syncing',
   message:'等待首次同步',lastSync:null,nextSync:new Date(now).toISOString()}
  if(!allowed())return 0
  return changes(await db.run('INSERT OR IGNORE INTO playlist_subscriptions(username,sourceId,revision,dueAt,summary,progress) SELECT ?,?,?,?,?,? WHERE 1'+gate,
   [user,id,randomUUID(),now,JSON.stringify(summary),JSON.stringify({importKey:before?.importKey}),...account]))
 }
 async function remove(id,token){
  if(!allowed())return
  await db.run('DELETE FROM playlist_subscriptions WHERE '+owner+(token?' AND revision=?':'')+gate,
   [user,id,...(token?[token]:[]),...account])
 }
 // Rotate the claim token when pausing. An in-flight match can finish its
 // network requests, but cannot publish or advance the saved checkpoint.
 async function pause(id,paused,revision){
  if(!allowed())return 0
  const now=Date.now()
  const q=`UPDATE playlist_subscriptions SET leaseUntil=0,revision=?,dueAt=?,
   summary=json_set(summary,'$.paused',json(?),'$.nextSync',?,
     '$.taskId',coalesce(json_extract(summary,'$.taskId'),?))
   WHERE ${owner} AND coalesce(json_extract(summary,'$.paused'),0)<>?
    AND json_extract(summary,'$.status')<>'conflict' AND (? IS NULL OR revision=?)`
  return changes(await db.run(q+gate,[randomUUID(),paused?null:now,JSON.stringify(paused),
   paused?null:new Date(now).toISOString(),randomUUID(),user,id,Number(paused),revision??null,revision??null,...account]))
 }
 // A lease covers one bounded network batch. No DB transaction remains
 // open while fetching the catalog, and an expired writer loses its token.
 async function claim(id,scheduled,continuation,revision){
  if(!allowed())return null
  const token=randomUUID(),now=Date.now()
  const guard=scheduled?' AND dueAt<=?':continuation?" AND json_extract(summary,'$.status')='syncing'":''
  const row=await db.first(`UPDATE playlist_subscriptions SET revision=?,leaseUntil=? WHERE ${owner}
   AND leaseUntil<=? AND (? IS NULL OR revision=?) AND coalesce(json_extract(summary,'$.paused'),0)=0${guard}${gate}
   RETURNING summary,progress`,[token,now+90000,user,id,now,revision??null,revision??null,...(scheduled?[now]:[]),...account])
  if(!row)return null
  return {id,token,summary:JSON.parse(row.summary),progress:JSON.parse(row.progress)}
 }

 async function save(job,summary,progress,batch){
  if(!allowed())return false
  const {id,token}=job
  const revision=randomUUID(),guard=[user,id,revision]
  const sql=[]
  const dueAt=summary.nextSync?Date.parse(summary.nextSync):null
  const args=[revision,JSON.stringify(summary),JSON.stringify(progress),dueAt,user,id,token]
  let check=''
  if(batch){
   // Re-check the list at commit time. Only its membership is managed.
   const before=batch.before
   if(before){
    check=' AND EXISTS(SELECT 1 FROM '+lists+' WHERE '+owned+'id=? AND entries=? AND importKey=?)'
    args.push(...who,before.id,before.entries,before.importKey)
   }else{
    check=' AND NOT EXISTS(SELECT 1 FROM '+lists+' WHERE '+owned+'importKey GLOB ?)'
    args.push(...who,'wy:'+id+':*')
   }
  }
  sql.push(['UPDATE playlist_subscriptions SET revision=?,summary=?,progress=?,dueAt=?,leaseUntil=0 WHERE '+owner+' AND revision=?'+check,args])
  if(batch?.tracks.length){
   sql.push([`INSERT OR IGNORE INTO playlist_sync_pending(username,sourceId,trackId,payload)
    SELECT ?,?,json_extract(value,'$.id'),value FROM json_each(?) WHERE ${ownsRevision}`,
    [user,id,JSON.stringify(batch.tracks),...guard]])
  }
  if(batch?.entries){
   const {importKey,entries,before}=batch
   const date=summary.lastSync
   const staged=' FROM playlist_sync_pending WHERE '+owner+' AND '+ownsRevision
   const fields=['source','sourceId','title','artist','album','duration','refs','coverUrl']
    .map(key=>"json_extract(payload,'$."+key+"')")
   if(cloud){
    sql.push([`INSERT OR IGNORE INTO user_tracks(username,id,source,sourceId,title,artist,album,duration,refs,coverUrl,added)
     SELECT ?,trackId,${fields.join(',')},?`+staged,[user,date,user,id,...guard]])
   }else{
    sql.push(['INSERT OR IGNORE INTO lx_tracks(id,source,sourceId,title,artist,album,duration) SELECT trackId,'+
     fields.slice(0,6).join(',')+staged,[user,id,...guard]])
    sql.push(['INSERT OR IGNORE INTO lx_identifiers(id,extra) SELECT trackId,'+fields[6]+staged,[user,id,...guard]])
    sql.push(['INSERT OR IGNORE INTO lx_added(id,added) SELECT trackId,?'+staged,[date,user,id,...guard]])
   }
   if(!before){
    sql.push([`INSERT INTO ${lists}(id,${cloud?'username,':''}name,comment,shared,created,changed,entries,importKey)
     SELECT ?,${cloud?'?,':''}?,'网易云公开歌单订阅',0,?,?,?,? WHERE ${ownsRevision}`,
     [summary.playlistId,...who,summary.name,date,date,entries,importKey,...guard]])
   }else if(entries!==before.entries||importKey!==before.importKey){
    sql.push([`UPDATE ${lists} SET entries=?,importKey=?,changed=? WHERE ${owned}id=? AND ${ownsRevision}`,
     [entries,importKey,date,...who,before.id,...guard]])
   }
   // Publish derived favorites under the same lease and transaction as the list.
   if(db.onPublish)sql.push(...db.onPublish({summary,batch,user,guard,ownsRevision}))
  }
  if(!progress.pending)sql.push(['DELETE FROM playlist_sync_pending WHERE '+owner+' AND '+ownsRevision,[user,id,...guard]])
  const [result]=await db.batch(sql)
  return changes(result)>0
 }

 async function retryFailed(){
  if(!allowed())return 0
  const now=Date.now()
  const earliest=await db.first('SELECT min(dueAt) AS minDue FROM playlist_subscriptions WHERE username=? AND dueAt IS NOT NULL AND dueAt>0 AND dueAt<=?'+gate,[user,now,...account])
  const priorityDue=earliest?.minDue>1?Math.min(now,earliest.minDue-1):now
  const result=await db.run(`UPDATE playlist_subscriptions
   SET dueAt=?,
       summary=json_set(summary,'$.status','syncing','$.nextSync',?,'$.message','等待重试'),
       progress=json_remove(progress,'$.backoff')
   WHERE username=? AND leaseUntil<=?
     AND coalesce(json_extract(summary,'$.paused'),0)=0
     AND json_extract(summary,'$.status')='error'`+gate,
   [priorityDue,new Date(now).toISOString(),user,now,...account])
  return changes(result)
 }
 async function retryUnmatched(){
  if(!allowed())return 0
  const now=Date.now()
  const result=await db.run(`UPDATE playlist_subscriptions
   SET dueAt=?,
       summary=json_set(summary,'$.status','syncing','$.nextSync',?,'$.message','等待重新匹配','$.processed',coalesce(json_extract(summary,'$.matched'),0)),
       progress=json_remove(progress,'$.backoff','$.pending')
   WHERE username=? AND leaseUntil<=?
     AND coalesce(json_extract(summary,'$.paused'),0)=0
     AND json_extract(summary,'$.status')='ready'
     AND json_extract(summary,'$.total')>coalesce(json_extract(summary,'$.matched'),0)`+gate,
   [now,new Date(now).toISOString(),user,now,...account])
  return changes(result)
 }
 async function saveOrder(ids){
  if(!allowed())return 0
  await db.batch([
   ['DELETE FROM playlist_order WHERE username=?'+gate,[user,...account]],
   ['INSERT OR REPLACE INTO playlist_order(username,sourceId,position) SELECT ?,value,key FROM json_each(?) WHERE 1'+gate,[user,JSON.stringify(ids),...account]]
  ])
  return ids.length
 }
 function snapshot({track,coverUrl}){
  return {id:identify(track),source:track.source,sourceId:track.sourceId,title:track.title,artist:track.artist,
   album:track.album||'',duration:track.duration||0,refs:refsForStorage(track),coverUrl:coverUrl||track.coverUrl||null}
 }
 return {list,find,add,remove,pause,retryFailed,retryUnmatched,saveOrder,claim,save,snapshot,
  withAccess:check=>subscriptionStore(db,user,cloud,identify,check),
  revoke:()=>db.run(revokeLeases,[randomUUID(),user]),
  taskRows:()=>db.all('SELECT username,summary,revision,leaseUntil FROM playlist_subscriptions WHERE username=? ORDER BY rowid',[user]),
  has:id=>db.first('SELECT 1 FROM playlist_subscriptions WHERE '+owner,[user,id]),
  due:now=>db.all('SELECT sourceId,dueAt FROM playlist_subscriptions WHERE username=? AND dueAt<=? AND leaseUntil<=? ORDER BY dueAt LIMIT 4',[user,now,now])}
}
