import {validPlatform} from '../shared/lx-platforms.js'

// dedupeSongs compares normalized artists even across albums and platforms.
const normalized=artist=>String(artist??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')

function groups(groupIds){
 const byId=new Map(),byArtist=new Map()
 function append(map,key,artist,value){
  const group=map.get(key)
  if(group)group.values.push(value)
  else map.set(key,{artist,values:[value]})
 }
 function add(row,value){
  const {artistId,albumId}=groupIds(row)
  const artist=normalized(row.artist)
  append(byId,artistId,artist,value)
  append(byId,albumId,artist,value)
  append(byArtist,artist,artist,value)
 }
 return {add,find:id=>byId.get(id),related:artist=>byArtist.get(artist)}
}

export function createAlbumIndex(db,query,groupIds,trackId){
 // Keep only row numbers for saved tracks. Re-read the requested metadata,
 // refs and dates so playback bindings and account changes take effect immediately.
 db.exec('CREATE TEMP TABLE album_valid (slot INTEGER PRIMARY KEY)')
 for(const op of ['INSERT','UPDATE','DELETE']){
  db.exec(`CREATE TEMP TRIGGER album_${op} AFTER ${op} ON main.lx_tracks
    BEGIN DELETE FROM album_valid; END`)
 }
 const valid=db.prepare('SELECT slot FROM album_valid')
 const mark=db.prepare('INSERT OR REPLACE INTO album_valid VALUES (1)')
 const version=db.prepare('PRAGMA data_version')
 const entries=db.prepare('SELECT rowid,artist,album FROM lx_tracks ORDER BY rowid')
 const select=db.prepare(query+' WHERE t.rowid IN (SELECT value FROM json_each(?)) ORDER BY t.rowid')
 const first=db.prepare(query+' WHERE t.rowid=?')
 const stored=db.prepare('SELECT 1 FROM lx_tracks WHERE id=?')
 let revision,saved
 function current(){
  const next=version.get().data_version
  if(saved&&revision===next&&valid.get())return saved
  const index=groups(groupIds)
  for(const row of entries.iterate())index.add(row,row.rowid)
  mark.run()
  revision=next
  saved=index
  return saved
 }
 function cover(id){
  const rowid=current().find(id)?.values[0]
  return rowid===undefined?null:first.get(rowid)
 }

 // Charts and the discovery pool replace their track arrays on refresh.
 // Index the last visible combination and keep the first occurrence of an id.
 let snapshot
 function publicIndex(charts){
  if(snapshot&&snapshot.lists.length===charts.length&&charts.every(({tracks,updated},i)=>{
   const prev=snapshot.lists[i]
   return prev.tracks===tracks&&prev.updated===updated&&prev.size===tracks?.length
  }))return snapshot.index
  const index=groups(groupIds),seen=new Set()
  let cacheable=true
  for(const chart of charts){
   for(const row of chart.tracks||[]){
    if(!validPlatform(row?.source)||!row.sourceId||!row.title)continue
    if(!row.id&&row.source==='kg'&&row.refs?.hash)cacheable=false
    const id=row.id||trackId(row)
    if(seen.has(id))continue
    seen.add(id)
    index.add(row,{...row,id,added:row.added||chart.updated})
   }
  }
  const lists=charts.map(({tracks,updated})=>({tracks,updated,size:tracks?.length}))
  snapshot=cacheable?{lists,index}:null
  return index
 }
 function detail(id,selected,charts,dedupe){
  const library=current(),online=publicIndex(charts)
  let key
  if(dedupe){
   key=(library.find(id)??online.find(id))?.artist
   if(key===undefined&&selected.size)key=normalized(selected.values().next().value.artist)
  }
  const matches=index=>(key===undefined?index.find(id):index.related(key))?.values||[]
  const stamp=new Date().toISOString()
  for(const row of matches(online)){
   if(!selected.has(row.id))selected.set(row.id,row.added?row:{...row,added:stamp})
  }
  // A saved song can move to another album in a newer search or chart.
  // Its saved metadata still wins even when it falls outside this group.
  for(const id of selected.keys())if(stored.get(id))selected.delete(id)
  const rowids=matches(library)
  return rowids.length?select.all(JSON.stringify(rowids)):[]
 }
 return {detail,cover}
}
