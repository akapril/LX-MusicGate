import {groupTracks,page,asFolder,publicSong} from '../shared/catalog.js'

// One snapshot per account. Keep only ordered song ids, group summaries and
// non-database rows. Fetch current ratings, plays and bookmarks after slicing.
export function createBrowsePages(db){
 db.exec('CREATE TEMP TABLE browse_valid (slot INTEGER PRIMARY KEY)')
 for(const table of ['lx_tracks','lx_identifiers','lx_added']){
  for(const op of ['INSERT','UPDATE','DELETE']){
   db.exec(`CREATE TEMP TRIGGER browse_${table}_${op} AFTER ${op} ON main.${table}
    BEGIN DELETE FROM browse_valid; END`)
  }
 }
 const version=db.prepare('PRAGMA data_version')
 const valid=db.prepare('SELECT slot FROM browse_valid')
 const mark=db.prepare('INSERT OR REPLACE INTO browse_valid VALUES(1)')
 let current
 function find(key){
  if(!current)return
  const prev=current.key
  if(prev.binding!==key.binding||prev.dedupe!==key.dedupe||prev.suffix!==key.suffix||
    prev.local.length!==key.local.length||key.local.some((s,i)=>s!==prev.local[i])||
    prev.charts.length!==key.charts.length||key.charts.some((c,i)=>
     c.tracks!==prev.charts[i].tracks||c.updated!==prev.charts[i].updated||c.id!==prev.charts[i].id)||
    current.version!==version.get().data_version||!valid.get())return
  return current
 }
 function build(key,songs,known){
  const {artists,albums}=groupTracks(songs,false)
  const newest=(a,b)=>(b.created||'').localeCompare(a.created||'')
  const extra=new Map()
  for(const s of songs)if(!known.has(s.id))extra.set(s.id,s)
  const result={artists:[...artists.values()],albums:[...albums.values()].sort(newest),
   ids:songs.slice().sort(newest).map(s=>s.id),extra}
  if(songs.length<=100000){
   mark.run()
   current={...result,version:version.get().data_version,key:{...key,local:key.local.slice(),
    charts:key.charts.map(({tracks,id,updated})=>({tracks,id,updated}))}}
  }else current=null
  return result
 }
 return {find,build}
}

export function browsePage(index,action,get,read){
 const part=(list,key)=>page(list,get(key+'Offset'),get(key+'Count'),20)
 const legacy=action==='search2'
 const ids=part(index.ids,'song')
 const result={
  artist:part(index.artists,'artist').map(a=>({...a})),
  album:part(index.albums,'album').map(a=>legacy?asFolder(a):{...a}),
  song:read(ids,index.extra).map(publicSong)
 }
 return {[legacy?'searchResult2':'searchResult3']:result}
}
