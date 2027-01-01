import {isNeteaseLiked} from '../shared/netease-liked.js'

// Node stores one collection per account. The singleton row also records
// completion of the one-time migration for existing collections.
export function likedSyncStore(db,atomic){
 db.exec('CREATE TABLE IF NOT EXISTS liked_sync_settings(slot INTEGER PRIMARY KEY CHECK(slot=1),enabled INTEGER NOT NULL)')
 const read=db.prepare('SELECT enabled FROM liked_sync_settings WHERE slot=1')
 const enabled=()=>!!read.get()?.enabled
 const insert=`INSERT OR IGNORE INTO stars(id,at)
  SELECT t.id,? FROM json_each(?) j JOIN lx_tracks t ON t.id=j.value
  WHERE (SELECT enabled FROM liked_sync_settings WHERE slot=1)=1`
 const add=db.prepare(insert)
 function imported(name,key,entries){
  if(isNeteaseLiked(name,key))add.run(new Date().toISOString(),entries)
 }
 function backfill(){
  const lists=db.prepare(`SELECT name,importKey,entries FROM playlists
   WHERE (importKey GLOB 'wy:*' OR importKey GLOB 'plsearch:wy:*')
    AND (name LIKE '%喜欢的音乐%' OR name LIKE '%喜欢的歌%') AND json_valid(entries)`)
  for(const row of lists.all())imported(row.name,row.importKey,row.entries)
 }
 if(!read.get())atomic(()=>{
  if(db.prepare('INSERT OR IGNORE INTO liked_sync_settings VALUES(1,1)').run().changes)backfill()
 })
 function save(value){
  return atomic(()=>{
   if(value!==enabled()){
    db.prepare('UPDATE liked_sync_settings SET enabled=? WHERE slot=1').run(Number(value))
    if(value)backfill()
   }
   return value
  })
 }
 return {enabled,save,imported}
}
