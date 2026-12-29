import {fromStorage} from '../shared/account-backup.js'

export function collectionBackup(db,atomic,clear){
 function read(){
  return atomic(()=>fromStorage({
   tracks:db.prepare(`SELECT t.*,r.extra AS refs,a.added FROM lx_tracks t
    LEFT JOIN lx_identifiers r ON r.id=t.id LEFT JOIN lx_added a ON a.id=t.id ORDER BY t.rowid`).all(),
   playlists:db.prepare('SELECT * FROM playlists ORDER BY rowid').all(),
   stars:db.prepare('SELECT id,at FROM stars ORDER BY rowid').all(),
   stats:db.prepare('SELECT id,plays,lastMs,rating FROM discovery_stats ORDER BY rowid').all(),
   marks:db.prepare('SELECT * FROM discovery_marks ORDER BY rowid').all(),
   queue:db.prepare('SELECT ids,idx,position,changed,changedBy FROM discovery_queue WHERE slot=1').get()
  }))
 }
 function merge(data,applySettings){
  atomic(()=>{
   const track=db.prepare('INSERT OR IGNORE INTO lx_tracks(id,source,sourceId,title,artist,album,duration) VALUES(?,?,?,?,?,?,?)')
   const added=db.prepare('INSERT INTO lx_added(id,added) VALUES(?,?)')
   const refs=db.prepare('INSERT INTO lx_identifiers(id,extra) VALUES(?,?)')
   for(const t of data.tracks){
    if(!track.run(t.id,t.source,t.sourceId,t.title,t.artist,t.album,t.duration).changes)continue
    if(t.added)added.run(t.id,t.added)
    refs.run(t.id,JSON.stringify(t.refs))
   }
   const list=db.prepare(`INSERT OR IGNORE INTO playlists(id,name,comment,shared,created,changed,entries,importKey)
    SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM playlists WHERE importKey GLOB ?)`)
   for(const p of data.playlists){
    const prefix=p.importKey?.startsWith('wy:')?p.importKey.split(':',2).join(':')+':*':null
    list.run(p.id,p.name,p.comment,p.shared,p.created,p.changed,JSON.stringify(p.entries),p.importKey,prefix)
   }
   const star=db.prepare('INSERT OR IGNORE INTO stars(id,at) VALUES(?,?)')
   for(const r of data.stars)star.run(r.id,r.at)
   const stats=db.prepare('INSERT OR IGNORE INTO discovery_stats(id,plays,lastMs,rating) VALUES(?,?,?,?)')
   for(const r of data.stats)stats.run(r.id,r.plays,r.lastMs,r.rating)
   const mark=db.prepare('INSERT OR IGNORE INTO discovery_marks(id,position,comment,created,changed) VALUES(?,?,?,?,?)')
   for(const r of data.marks)mark.run(r.id,r.position,r.comment,r.created,r.changed)
   const q=data.queue
   if(q)db.prepare('INSERT OR IGNORE INTO discovery_queue(slot,ids,idx,position,changed,changedBy) VALUES(1,?,?,?,?,?)')
    .run(JSON.stringify(q.ids),q.idx,q.position,q.changed,q.changedBy)
   applySettings?.()
  })
  clear()
 }
 return {read,merge}
}
