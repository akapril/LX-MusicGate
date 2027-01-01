import {sourceRank} from './lx-platforms.js'

// Pure Subsonic metadata handler. The caller authenticates and serves audio.
const actions = new Set([
  'getMusicFolders','getIndexes','getMusicDirectory','getArtists','getArtist',
  'getStarred','getStarred2','getAlbumList','getAlbumList2','getAlbum','getSong','getGenres','getSongsByGenre',
  'getRandomSongs','search','search2','search3','getScanStatus'
])
const fields = ('id title parent isDir album albumId artist artistId track discNumber '+
  'duration year genre coverArt playCount played userRating averageRating bookmarkPosition size contentType suffix bitRate type created isVideo').split(' ')

export function publicSong(row) {
  const out = {}
  for (const key of fields) {
    const v = row[key]
    if (typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v)) out[key] = v
  }
  if(row.displayTitle)out.title=row.displayTitle
  out.isDir = false
  out.parent = row.albumId
  return out
}

const missing = () => ({error:{code:70,message:'Not found'}})
const norm = value => String(value??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
const playable = song => Boolean(song.fileId||song.onlinePlayable)
function preferred(a,b) {
  const localA=!a.id.startsWith('lx-'),localB=!b.id.startsWith('lx-')
  if(localA!==localB)return localA
  if(playable(a)!==playable(b))return playable(a)
  return (sourceRank[a.source]??Infinity)<(sourceRank[b.source]??Infinity)
}

export function songGroupKey(song){
  return JSON.stringify([norm(song.originalTitle??song.title),norm(song.artist)])
}

export function dedupeSongs(songs) {
  const groups=new Map()
  for(const song of songs){
    const key=songGroupKey(song)
    const previous=groups.get(key)
    if(!previous){groups.set(key,song);continue}
    const best=preferred(song,previous)?song:previous
    // A provider match may have an alias that is absent from the winning row.
    groups.set(key,!best.remoteHit&&(previous.remoteHit||song.remoteHit)?{...best,remoteHit:true}:best)
  }
  return [...groups.values()]
}

const byName = (a,b) => a.name.localeCompare(b.name)
const byTrack = (a,b) => (a.discNumber||1)-(b.discNumber||1) || (a.track||0)-(b.track||0)
export const asFolder = obj => ({...obj,isDir:true,title:obj.name,parent:obj.artistId||'1'})
const randomize = list => {
  for (let i=list.length-1; i>0; i--) {
    const j=Math.floor(Math.random()*(i+1))
    ;[list[i],list[j]]=[list[j],list[i]]
  }
  return list
}
function number(value, fallback) {
  return value!=='' && Number.isSafeInteger(+value) ? Math.max(0,+value) : fallback
}
export function page(list,offset,size,defaultSize) {
  const start=number(offset,0)
  return list.slice(start,start+Math.min(500,number(size,defaultSize)))
}

export function groupTracks(songs,includeTracks=true) {
  const artists=new Map(), albums=new Map(), tracks=new Map(), memberships=new Map()
  for (const song of songs) {
    const {artistId,artist,albumId,album,year,genre,coverArt,created}=song
    if (!artists.has(artistId)) {
      artists.set(artistId,{id:artistId,name:artist,albumCount:0})
      memberships.set(artistId,new Set())
    }
    if(coverArt&&!artists.get(artistId).coverArt)artists.get(artistId).coverArt=coverArt
    const membership=memberships.get(artistId)
    membership.add(albumId)
    artists.get(artistId).albumCount=membership.size
    if (!albums.has(albumId)) {
      const row={id:albumId,name:album,artistId,artist,songCount:0,duration:0}
      for (const [k,v] of Object.entries({year,genre,coverArt,created})) if(v) row[k]=v
      albums.set(albumId,row)
      if(includeTracks)tracks.set(albumId,[])
    }
    const row=albums.get(albumId)
    if(coverArt&&!row.coverArt)row.coverArt=coverArt
    if(created&&(!row.created||created>row.created))row.created=created
    row.songCount++
    row.duration+=Number(song.duration)||0
    if(includeTracks)tracks.get(albumId).push(song)
  }
  return {artists,albums,tracks,memberships}
}

function search(songs,artists,albums,get,legacy,original) {
  const query=get('query').normalize('NFKC').trim()
    .replace(/^[*"“《]+|[*"”》]+$/gu,'').trim()
  const terms=query.split(/\s+/u).map(norm).filter(Boolean)
  const matches = (...values) => {
    const text=norm(values.join(' '))
    return terms.every(t=>text.includes(t))
  }
  const part=(list,key)=>{
    // A client may fetch only the first page when refreshing its offline catalog.
    if(!terms.length&&key!=='artist')list.sort((a,b)=>(b.created||'').localeCompare(a.created||''))
    return page(list,get(key+'Offset'),get(key+'Count'),20)
  }
  const hits=songs.filter(s=>s.remoteHit||matches(s.title,s.displayTitle,s.artist,s.album,s.year,
    s.id==='s1'||s.id==='live'?'棒球 1908':'',s.id==='live'?'在线公版':''))
  if(terms.length)hits.sort((a,b)=>Number(a.id.startsWith('lx-')&&!a.fileId&&!a.onlinePlayable)-Number(b.id.startsWith('lx-')&&!b.fileId&&!b.onlinePlayable))
  if(original){
    const offset=number(get('offset'),0)
    return {searchResult:{offset,totalHits:hits.length,match:page(hits,offset,get('count'),20).map(publicSong)}}
  }
  const result={
    artist:part(artists.filter(a=>matches(a.name)),'artist'),
    album:part(albums.filter(a=>matches(a.name,a.artist,a.year)),'album'),
    song:part(hits,'song').map(publicSong)
  }
  if (legacy) result.album=result.album.map(asFolder)
  return {[legacy?'searchResult2':'searchResult3']:result}
}

export function indexes(artists) {
  const groups=new Map()
  for (const artist of artists.slice().sort(byName)) {
    const initial=[...artist.name.trim()][0]?.toUpperCase()
    const key=initial && /[\p{L}]/u.test(initial)?initial:'#'
    if (!groups.has(key)) groups.set(key,{name:key,artist:[]})
    groups.get(key).artist.push(artist)
  }
  return {ignoredArticles:'',index:[...groups.values()]}
}

function filter(list,get) {
  const from=number(get('fromYear'),0), to=number(get('toYear'),9999)
  const genre=norm(get('genre'))
  return list.filter(row=>(!genre||genre===norm(row.genre)) &&
    (!get('fromYear')&&!get('toYear') ||
     row.year>=Math.min(from,to)&&row.year<=Math.max(from,to)))
}

export function albumList(list,get) {
  switch(get('type')) {
    case 'random': return randomize(list)
    case 'byYear': {
      const dir=+get('fromYear')>+get('toYear')?-1:1
      return filter(list,get).sort((a,b)=>dir*(a.year-b.year))
    }
    case 'byGenre': return filter(list,get).sort(byName)
    case 'alphabeticalByName': return list.sort(byName)
    case 'alphabeticalByArtist': return list.sort((a,b)=>a.artist.localeCompare(b.artist)||byName(a,b))
    case 'newest': return list.sort((a,b)=>(b.created||'').localeCompare(a.created||''))
    case 'starred': case 'frequent': case 'recent': case 'highest': return []
    default: return list
  }
}

export function catalog(songs,action,get,stars=new Map()) {
  if (!actions.has(action)) return null
  if (action==='getMusicFolders') return {musicFolders:{musicFolder:[{id:1,name:'音乐库'}]}}
  if(action==='getScanStatus')return {scanStatus:{scanning:false,count:songs.length}}
  if(!['','0','-1','1'].includes(get('musicFolderId')))songs=[]
  const id=get('id')
  if (action==='getSong') {
    const row=songs.find(s=>s.id===id)
    return row ? {song:publicSong(row)} : missing()
  }
  if (action==='getRandomSongs' || action==='getSongsByGenre') {
    const list=filter(action==='getRandomSongs'?songs.filter(s=>!s.id.startsWith('lx-')||s.fileId):songs,get)
    if(action==='getRandomSongs') return {randomSongs:{song:page(randomize(list),'',get('size'),10).map(publicSong)}}
    return {songsByGenre:{song:page(list,get('offset'),get('count'),10).map(publicSong)}}
  }
  if (action==='getGenres') {
    const groups=new Map()
    for (const s of songs) if (s.genre) {
      if (!groups.has(s.genre)) groups.set(s.genre,{albums:new Set(),songCount:0})
      const group=groups.get(s.genre)
      group.songCount++
      group.albums.add(s.albumId)
    }
    return {genres:{genre:[...groups].map(([value,g])=>({value,albumCount:g.albums.size,songCount:g.songCount}))}}
  }
  const {artists,albums,tracks,memberships}=groupTracks(songs)
  const singers=[...artists.values()], records=[...albums.values()]
  const artistAlbums=()=>[...memberships.get(id)].map(k=>albums.get(k))
  const albumTracks=()=>tracks.get(id).sort(byTrack).map(publicSong)
  function starred(list){
    return list.filter(x=>stars.has(x.id)).sort((a,b)=>stars.get(b.id).localeCompare(stars.get(a.id)))
  }
  switch (action) {
    case 'getStarred':case 'getStarred2':{
      const legacy=action==='getStarred'
      const album=starred(records)
      return {[legacy?'starred':'starred2']:{artist:starred(singers),album:legacy?album.map(asFolder):album,song:starred(songs).map(publicSong)}}
    }
    case 'search': case 'search2': case 'search3': return search(songs,singers,records,get,action==='search2',action==='search')
    case 'getIndexes': {
      const lastModified=songs.reduce((time,song)=>Math.max(time,Date.parse(song.created)||0),0)
      return {indexes:{lastModified,...indexes(singers)}}
    }
    case 'getArtists': return {artists:indexes(singers)}
    case 'getArtist': return artists.has(id)?{artist:{...artists.get(id),album:artistAlbums()}}:missing()
    case 'getAlbum': return albums.has(id)?{album:{...albums.get(id),song:albumTracks()}}:missing()
    case 'getMusicDirectory':
      if (id==='1') return {directory:{id,name:'音乐库',child:singers.map(asFolder)}}
      if (artists.has(id)) return {directory:{id,parent:'1',name:artists.get(id).name,child:artistAlbums().map(asFolder)}}
      if (albums.has(id)) {
        const a=albums.get(id)
        return {directory:{id,parent:a.artistId,name:a.name,child:albumTracks()}}
      }
      return missing()
    case 'getAlbumList': case 'getAlbumList2': {
      const rows=page(get('type')==='starred'?starred(records):albumList(records,get),get('offset'),get('size'),10)
      return action==='getAlbumList'?{albumList:{album:rows.map(asFolder)}}:{albumList2:{album:rows}}
    }
  }
}
