import {fromStorage} from '../shared/account-backup.js'
import {preferences} from './discovery.js'
import {getActiveScript,clearPlaybackCache} from './playback.js'
import {clearTrackCache} from './track-store.js'

// Only these fixed schema names are interpolated. File contents are bound as JSON.
// Keep list order and duplicates and avoid an additional D1 call for each song.
const columns={
 tracks:'id,source,sourceId,title,artist,album,duration,refs,added',
 playlists:'id,name,comment,shared,created,changed,entries,importKey',
 stars:'id,at',
 stats:'id,plays,lastMs,rating',
 marks:'id,position,comment,created,changed',
 queue:'ids,idx,position,changed,changedBy'
}

export function cloudBackup(env,user){
 const db=env.DB
 async function read(){
  const names=Object.keys(columns)
  const results=await db.batch(names.map(name=>
   db.prepare('SELECT '+columns[name]+' FROM user_'+name+' WHERE username=? ORDER BY rowid').bind(user)))
  const rows=Object.fromEntries(names.map((name,i)=>[name,results[i].results]))
  rows.queue=rows.queue[0]
  return fromStorage(rows)
 }
 async function settings(){
  const [display,cfg]=await Promise.all([preferences(env),getActiveScript(db,true)])
  return {display,quality:cfg?.quality||'auto',streamMode:cfg?.streamMode||'redirect'}
 }
 async function merge(data,options){
  const statements=[]
  for(const [name,fields] of Object.entries(columns)){
   let rows=name==='queue'?(data.queue?[data.queue]:[]):data[name]
   if(!rows.length)continue
   if(name==='tracks')rows=rows.map(t=>({...t,added:t.added||''}))
   if(name==='playlists')rows=rows.map(p=>({...p,match:p.importKey?.startsWith('wy:')?
    p.importKey.split(':',2).join(':')+':*':p.importKey}))
   const extract=fields.split(',').map(k=>"json_extract(j.value,'$."+k+"')").join(',')
   const skip=name==='playlists'?` WHERE NOT EXISTS (
    SELECT 1 FROM user_playlists WHERE username=? AND importKey GLOB json_extract(j.value,'$.match'))`:''
   const sql='INSERT OR IGNORE INTO user_'+name+'(username,'+fields+') SELECT ?,'+extract+' FROM json_each(?) AS j'+skip
   for(let i=0;i<rows.length;i+=256){
    const args=[user,JSON.stringify(rows.slice(i,i+256))]
    if(skip)args.push(user)
    statements.push(db.prepare(sql).bind(...args))
   }
  }
  if(options){
   const now=new Date().toISOString()
   statements.push(db.prepare("INSERT OR REPLACE INTO lx_scripts(id,script,updatedAt) VALUES('preferences',?,?)")
    .bind(JSON.stringify(options.display),now))
   statements.push(db.prepare(`INSERT INTO lx_scripts(id,quality,streamMode,updatedAt) VALUES('active',?,?,?)
    ON CONFLICT(id) DO UPDATE SET quality=excluded.quality,streamMode=excluded.streamMode,updatedAt=excluded.updatedAt`)
    .bind(options.quality,options.streamMode,now))
  }
  if(statements.length){
   await db.batch(statements)
   clearTrackCache()
   if(options)clearPlaybackCache()
  }
 }
 return {read,settings,merge}
}
