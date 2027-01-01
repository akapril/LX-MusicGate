import {groupTracks,page,asFolder,publicSong,indexes,albumList} from '../shared/catalog.js'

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
 const stats=db.prepare('SELECT id FROM discovery_stats WHERE plays>0 OR rating>0')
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
  const extra=new Map(),bySong=new Map()
  let lastModified=0
  for(const song of songs){
   bySong.set(song.id,song.albumId)
   lastModified=Math.max(lastModified,Date.parse(song.created)||0)
  }
  for(const s of songs)if(!known.has(s.id))extra.set(s.id,s)
  const pool=key.charts.length?songs.filter(s=>s.id.startsWith('lx-')&&s.coverArt):[]
  const randomPool=pool.length&&pool.length!==songs.length?[...groupTracks(pool,false).albums.values()]:null
  const result={bySong,randomPool,lastModified,original:[...albums.values()],orders:new Map(),artists:[...artists.values()],albums:[...albums.values()].sort(newest),
   ids:songs.slice().sort(newest).map(s=>s.id),extra}
  if(songs.length<=100000){
   mark.run()
   current=Object.assign(result,{version:version.get().data_version,key:{...key,local:key.local.slice(),
    charts:key.charts.map(({tracks,id,updated})=>({tracks,id,updated}))}})
  }else current=null
  return result
 }
 // A ranked album needs every sibling track for its count and duration.
 // Read only groups that have a rating or play, in original catalog order.
 function rankedIds(index){
  const groups=new Set()
  for(const {id} of stats.all())groups.add(index.bySong.get(id)??id)
  const ids=[]
  if(groups.size)for(const [id,album] of index.bySong)if(groups.has(album))ids.push(id)
  return ids
 }
 return {find,build,rankedIds}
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


export function browseGroups(index,action,get,stars){
 if(action==='getArtists'||action==='getIndexes'){
  index.grouped??=indexes(index.artists)
  const groups={ignoredArticles:'',index:index.grouped.index.map(g=>({name:g.name,artist:g.artist.map(a=>({...a}))}))}
  return action==='getArtists'?{artists:groups}:{indexes:{lastModified:index.lastModified,...groups}}
 }
 const type=get('type')
 let rows=type==='random'&&index.randomPool||index.original
 if(type==='newest')rows=index.albums
 else if(type==='starred')rows=rows.filter(a=>stars.has(a.id)).sort((a,b)=>stars.get(b.id).localeCompare(stars.get(a.id)))
 else if(type==='alphabeticalByName'||type==='alphabeticalByArtist'){
  if(!index.orders.has(type))index.orders.set(type,albumList(rows.slice(),get))
  rows=index.orders.get(type)
 }else rows=albumList(rows.slice(),get)
 rows=page(rows,get('offset'),get('size'),10)
 return action==='getAlbumList'?{albumList:{album:rows.map(asFolder)}}:{albumList2:{album:rows.map(a=>({...a}))}}
}
