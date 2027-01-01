import {DatabaseSync} from 'node:sqlite'
import {lstatSync} from 'node:fs'
import {validName} from '../shared/accounts.js'

// Look up requested IDs only. A cold account may still have the pre-learning
// schema, so never run a migration just to borrow an identifier.
export function fallbackReader(db){
 let statement
 return ids=>{
  if(!statement){
   const learned=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lx_fallbacks'").get()
   statement=db.prepare(`SELECT t.id,t.source,t.sourceId,t.title,t.artist,t.album,t.duration,
    r.extra,${learned?'f.alts':'NULL'} AS learned
    FROM json_each(?) j CROSS JOIN lx_tracks t ON t.id=j.value
    LEFT JOIN lx_identifiers r ON r.id=t.id
    ${learned?'LEFT JOIN lx_fallbacks f ON f.id=t.id':''}
    WHERE ${learned?'f.alts IS NOT NULL OR':''} instr(r.extra,'"_alts"')>0`)
  }
  return statement.all(JSON.stringify(ids))
 }
}

// Reuse the caller's active SQLite connections. Inactive libraries get a
// short-lived, read-only handle with a small page cache and no lock waits.
export function sharedFallbackPool({accounts,allowed,opened,file}){
 const cold=new Map()
 function release(user){
  const entry=cold.get(user)
  if(!entry)return
  cold.delete(user)
  clearTimeout(entry.timer)
  entry.db?.close()
 }
 function reader(user){
  const active=opened(user)
  if(active||!file){
   release(user)
   return active?.readFallbacks
  }
  if(cold.has(user))return cold.get(user).read
  if(cold.size>=16)release(cold.keys().next().value)
  const entry={timer:setTimeout(()=>release(user),60000).unref()}
  cold.set(user,entry)
  const path=file(user)
  if(!lstatSync(path,{throwIfNoEntry:false})?.isFile())return
  entry.db=new DatabaseSync(path,{readOnly:true})
  entry.db.exec('PRAGMA query_only=ON; PRAGMA cache_size=-256; PRAGMA busy_timeout=0')
  entry.read=fallbackReader(entry.db)
  return entry.read
 }
 function forUser(owner){
  return ids=>{
   const result=new Map()
   if(!ids.length||!allowed(owner))return result
   const keys=[...new Set(ids)]
   for(const user of accounts()){
    if(user===owner||!(user==='lx'||validName(user))||!allowed(user))continue
    try{
     for(const row of reader(user)?.(keys)||[]){
      if(!result.has(row.id))result.set(row.id,[])
      result.get(row.id).push(row)
     }
    }catch{
     // A missing, busy or incompatible peer must never block local playback.
    }
   }
   return result
  }
 }
 return {forUser,close(){for(const user of cold.keys())release(user)}}
}
