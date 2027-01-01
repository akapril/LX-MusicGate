import {isNeteaseLiked} from '../shared/netease-liked.js'

const ready=new WeakMap()
async function prepareLikedSync(db){
 if(!ready.has(db)){
  const create=async()=>{
   await db.prepare(`CREATE TABLE IF NOT EXISTS user_liked_sync (
    username TEXT PRIMARY KEY, enabled INTEGER NOT NULL
   )`).run()
   return new Set()
  }
  ready.set(db,create().catch(err=>{ready.delete(db);throw err}))
 }
 return ready.get(db)
}

// Check the switch inside each write, including when the user turns it off
// while a playlist is being fetched. Keep the original star date on conflicts.
function insertStars(user,from,args,guard,params){
 return [`INSERT OR IGNORE INTO user_stars(username,id,at)
  SELECT ?,e.value,? FROM ${from}
  WHERE e.type='text' AND ${guard}
   AND EXISTS(SELECT 1 FROM user_tracks WHERE username=? AND id=e.value)
   AND NOT EXISTS(SELECT 1 FROM user_liked_sync WHERE username=? AND enabled=0)`,
  [user,new Date().toISOString(),...args,...params,user,user]]
}

export async function importLiked(db,user,name,key,ids,guard,params){
 if(!isNeteaseLiked(name,key))return []
 await prepareLikedSync(db)
 const [sql,args]=insertStars(user,'json_each(?) e',[JSON.stringify(ids)],guard,params)
 return [db.prepare(sql).bind(...args)]
}

// An absent row means this account still needs the one-time migration.
// Only cache completion. The switch itself always comes from D1.
export async function ensureLikedSync(db,user){
 const done=await prepareLikedSync(db)
 if(!done.has(user))await likedSync(db,user)
}

export async function likedSync(db,user,enabled){
 const done=await prepareLikedSync(db)
 if(enabled===false){
  await db.prepare('INSERT OR REPLACE INTO user_liked_sync(username,enabled) VALUES(?,0)').bind(user).run()
  done.add(user)
  return false
 }
 if(enabled===true){
  done.delete(user)
  await db.prepare('DELETE FROM user_liked_sync WHERE username=? AND enabled=0').bind(user).run()
 }
 const saved=await db.prepare('SELECT enabled FROM user_liked_sync WHERE username=?').bind(user).first()
 if(saved){
  done.add(user)
  return !!saved.enabled
 }
 const {results}=await db.prepare(`SELECT id,name,importKey FROM user_playlists WHERE username=?
  AND (importKey GLOB 'wy:*' OR importKey GLOB 'plsearch:wy:*')
  AND (name LIKE '%喜欢的音乐%' OR name LIKE '%喜欢的歌%') AND json_valid(entries)`).bind(user).all()
 const ids=results.filter(p=>isNeteaseLiked(p.name,p.importKey)).map(p=>p.id)
 const writes=[]
 if(ids.length){
  const [sql,args]=insertStars(user,'user_playlists p CROSS JOIN json_each(p.entries) e',[],
   'p.username=? AND p.id IN (SELECT value FROM json_each(?))',[user,JSON.stringify(ids)])
  writes.push(db.prepare(sql).bind(...args))
 }
 writes.push(db.prepare('INSERT OR IGNORE INTO user_liked_sync(username,enabled) VALUES(?,1)').bind(user))
 await db.batch(writes)
 done.add(user)
 return true
}
