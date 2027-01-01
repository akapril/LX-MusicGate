import {sortPlaylistsByOrder} from '../shared/subscription-store.js'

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

    const lists=sortPlaylistsByOrder(allLists.all(),order.all(username))
    const ids=new Set(extraIds)
    let chars=key.length
    for(const list of lists){
      chars+=list.entries.length+list.comment.length+list.name.length+(list.importKey?.length||0)
      list.entries=JSON.parse(list.entries)
      for(const id of list.entries)ids.add(id)
    }
    const rows=new Map()
    if(ids.size){
      for(const raw of selectedLX.all(JSON.stringify([...ids]))){
        chars+=raw.title.length+raw.artist.length+raw.album.length+(raw.extra?.length||0)
        rows.set(raw.id,readTrack(raw))
      }
    }
    const snapshot={revision,key,lists,rows}
    // Avoid retaining an unbounded copy of large imports for every account.
    cached=chars<=4*1024*1024&&rows.size<=20000&&lists.length<=5000?snapshot:null
    if(cached)mark.run()
    return snapshot
  }
}
