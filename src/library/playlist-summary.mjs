import {playlistEntries} from '../shared/playlist-entries.js'
import {sortPlaylistsByOrder} from '../shared/subscription-store.js'

// Bound both the text and the number of objects retained per account.
// Repeated IDs cost array slots even when they resolve to a single track.
const maxChars=16*1024*1024,maxRows=65536,maxEntries=250000,maxLists=5000

// Keep one snapshot per open collection. A lease renewal or scrobble needn't
// evict it. TEMP triggers follow local transactions (including rollbacks),
// while data_version catches commits from another connection or import tool.
export function playlistSummaryCache(db,username,allLists,selectedLX,readTrack){
  db.exec('CREATE TEMP TABLE summary_valid (slot INTEGER PRIMARY KEY)')
  for(const table of ['playlists','playlist_order','lx_tracks','lx_identifiers','lx_added']){
    for(const op of ['INSERT','UPDATE','DELETE']){
      db.exec(`CREATE TEMP TRIGGER summary_${table}_${op} AFTER ${op} ON main.${table}
        BEGIN DELETE FROM summary_valid; END`)
    }
  }
  const valid=db.prepare('SELECT slot FROM summary_valid')
  const mark=db.prepare('INSERT OR REPLACE INTO summary_valid VALUES (1)')
  const version=db.prepare('PRAGMA data_version')
  const order=db.prepare('SELECT sourceId,position FROM playlist_order WHERE username=?')
  let cached
  return extraIds=>{
    const revision=version.get().data_version
    const key=JSON.stringify(extraIds)
    if(cached?.revision===revision&&cached.key===key&&valid.get())return cached
    cached=null

    const lists=sortPlaylistsByOrder(allLists.all(),order.all(username))
    const ids=new Set(extraIds)
    let chars=key.length,entries=0
    for(const list of lists){
      chars+=list.id.length+list.created.length+list.changed.length+list.entries.length+
        list.comment.length+list.name.length+(list.importKey?.length||0)
      list.entries=playlistEntries(list.importKey,JSON.parse(list.entries))
      entries+=list.entries.length
      for(const id of list.entries)ids.add(id)
    }
    const rows=new Map()
    if(ids.size){
      for(const raw of selectedLX.all(JSON.stringify([...ids]))){
        // Keep parsed identifiers for bindings and discard the raw JSON.
        const {id,source,sourceId,title,artist,album,duration,refs,alts}=readTrack(raw)
        chars+=id.length+source.length+sourceId.length+title.length+artist.length+album.length+(raw.extra?.length||0)
        rows.set(id,{id,source,sourceId,title,artist,album,duration,refs,alts})
      }
    }
    const snapshot={revision,key,lists,rows}
    if(chars<=maxChars&&rows.size<=maxRows&&entries<=maxEntries&&lists.length<=maxLists){
      mark.run()
      cached=snapshot
    }
    return snapshot
  }
}
