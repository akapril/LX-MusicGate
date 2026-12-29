// Single-user Subsonic discovery and playback state. Only existing catalog ids
// are stored. No third-party listening history, biographies or charts are used.
import {publicSong} from '../shared/catalog.js'

const writes=new Set(['scrobble','setRating','savePlayQueue','savePlayQueueByIndex','createBookmark','deleteBookmark'])
const actions=new Set([...writes,'getNowPlaying','getTopSongs','getSimilarSongs','getSimilarSongs2',
 'getRandomSongs','getPlayQueue','getPlayQueueByIndex','getBookmarks','getArtistInfo','getArtistInfo2',
 'getAlbumInfo','getAlbumInfo2','getAlbumList','getAlbumList2'])
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
const clean=s=>String(s||'').replace(/[\x00-\x1f\x7f]/g,' ').trim()
const playable=s=>s.playable!==false&&(!s.id.startsWith('lx-')||!!s.fileId||!!s.onlinePlayable)
const iso=n=>new Date(n).toISOString()
function check(value,code=10){
 if(!value)throw Object.assign(new Error(code===70?'Not found':'Invalid or missing parameter'),{apiCode:code})
 return value
}
function integer(value,fallback){
 if((value==null||value==='')&&fallback!==undefined)return fallback
 check(/^\d+$/.test(value)&&Number.isSafeInteger(+value))
 return +value
}
const limited=(value,fallback)=>Math.min(integer(value,fallback),500)
const recording=s=>JSON.stringify([norm(s.artist),norm(s.displayTitle||s.title).replace(/(?:〔[^〕]*〕|\((?:在线公版|mp3)\))$/u,''),s.duration])
const prefer=s=>s.fileId?0:s.suffix==='mp3'?2:1
function unique(songs,seed){
 // A linked imported track and a local track can have different names and
 // album ids. Deduplicate the file first, then the two public encodings.
 const byFile=new Map(),byTitle=new Map()
 for(const s of songs){
  if(!playable(s))continue
  const key=s.fileId||s.id
  if(seed&&key===(seed.fileId||seed.id))continue
  const prev=byFile.get(key)
  if(!prev||prefer(s)>prefer(prev))byFile.set(key,s)
 }
 const skip=seed&&recording(seed)
 for(const s of byFile.values()){
  const key=recording(s)
  if(key===skip)continue
  const prev=byTitle.get(key)
  if(!prev||prefer(s)>prefer(prev))byTitle.set(key,s)
 }
 return [...byTitle.values()]
}

function taste(s,stars){
 return (stars.has(s.id)?3:0)+(stars.has(s.albumId)?1:0)+(stars.has(s.artistId)?1:0)+
  (s.userRating||0)*.6+Math.min(3,Math.log1p(s.playCount||0))
}
function rank(songs,score){
 return songs.map(song=>({song,value:score(song)})).sort((a,b)=>b.value-a.value).map(r=>r.song)
}
function recommend(songs,stars,random){
 const candidates=unique(songs)
 const artists=new Map(),genres=new Map()
 for(const s of songs){
  const affinity=taste(s,stars)
  if(affinity){
   artists.set(s.artist,Math.max(affinity,artists.get(s.artist)||0))
   if(s.genre)genres.set(s.genre,Math.max(affinity,genres.get(s.genre)||0))
  }
 }
 // Weighted sampling without replacement. Keep an exploration component for
 // unheard tracks, and use separate entropy for shuffle and the daily mix.
 return rank(candidates,s=>{
  const weight=1+(!s.playCount?1:0)+taste(s,stars)+(artists.get(s.artist)||0)*.5+(genres.get(s.genre)||0)*.25
  return Math.log(Math.max(Number.EPSILON,random(s.id)))/weight
 })
}
export function daily(songs,stars=new Map()){
 const date=new Date()
 const day=[date.getFullYear(),date.getMonth()+1,date.getDate()].join('-')
 return recommend(songs,stars,id=>{
  // Stable non-secret shuffle per local day, independent of catalog order.
  let n=2166136261
  for(const ch of day+'/'+id)n=Math.imul(n^ch.codePointAt(0),16777619)
  n=Math.imul(n^(n>>>16),0x7feb352d)
  n=Math.imul(n^(n>>>15),0x846ca68b)
  return ((n^(n>>>16))>>>0)/4294967296
 }).slice(0,30)
}
function related(songs,seed,stars){
 const score=s=>(s.albumId===seed.albumId?20:0)+(norm(s.artist)===norm(seed.artist)?15:0)+
  (s.genre&&norm(s.genre)===norm(seed.genre)?8:0)+(Math.abs(s.year-seed.year)<=5?2:0)+taste(s,stars)/4
 return rank(unique(songs,seed),score)
}
function info(action,songs,seed,count,stars){
 const album=action.startsWith('getAlbumInfo')
 if(album){
  const tracks=songs.filter(s=>s.albumId===seed.albumId)
  const seconds=tracks.reduce((sum,s)=>sum+(s.duration||0),0)
  const years=new Set(tracks.map(s=>s.year).filter(Boolean))
  const notes=[seed.album,seed.artist,years.size===1&&[...years][0]+' 年',tracks.length+' 首',Math.floor(seconds/60)+' 分 '+seconds%60+' 秒'].filter(Boolean).join(' · ')
  return {albumInfo:{notes}}
 }
 const own=songs.filter(s=>s.artistId===seed.artistId)
 const albums=new Set(own.map(s=>s.albumId))
 const biography=[seed.artist,'当前曲库收录 '+albums.size+' 张专辑、'+own.length+' 首歌曲'].join(' · ')
 const similar=new Map()
 for(const s of related(songs,seed,stars)){
  if(s.artistId===seed.artistId||norm(s.artist)===norm(seed.artist))continue
  if(!similar.has(s.artistId))similar.set(s.artistId,{id:s.artistId,name:s.artist,albums:new Set()})
  similar.get(s.artistId).albums.add(s.albumId)
 }
 const similarArtist=[...similar.values()].slice(0,count).map(({id,name,albums})=>({id,name,albumCount:albums.size}))
 return {[action==='getArtistInfo2'?'artistInfo2':'artistInfo']:{biography,similarArtist}}
}

function rankedAlbums(songs,type,p,legacy,ratings){
 const albums=new Map()
 for(const s of songs){
  if(!playable(s))continue
  let album=albums.get(s.albumId)
  if(!album){
   const row={id:s.albumId,name:s.album,artist:s.artist,artistId:s.artistId,songCount:0,duration:0,playCount:0}
   for(const key of ['coverArt','year','genre','created'])if(s[key])row[key]=s[key]
   if(legacy)Object.assign(row,{isDir:true,title:s.album,parent:s.artistId})
   if(ratings.has(s.albumId))row.userRating=ratings.get(s.albumId)
   album={row,sum:0,count:0}
   albums.set(s.albumId,album)
  }
  const row=album.row
  row.songCount++
  row.duration+=s.duration||0
  row.playCount+=s.playCount||0
  if(s.played&&(!row.played||row.played<s.played))row.played=s.played
  if(s.userRating){album.sum+=s.userRating;album.count++}
 }
 const rows=[]
 for(const {row,sum,count} of albums.values()){
  if(row.userRating||count)row.averageRating=row.userRating||sum/count
  if(type==='highest'?row.averageRating:row.playCount)rows.push(row)
 }
 const score=type==='highest'?a=>a.averageRating:type==='frequent'?a=>a.playCount:a=>Date.parse(a.played)
 const offset=integer(p.get('offset'),0)
 return {[legacy?'albumList':'albumList2']:{album:rank(rows,score).slice(offset,offset+limited(p.get('size'),10))}}
}

export function discovery(db,username='lx'){
 db.exec(`
  CREATE TABLE IF NOT EXISTS discovery_stats (
   id TEXT PRIMARY KEY, plays INTEGER NOT NULL DEFAULT 0, lastMs INTEGER, rating INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS discovery_now (
   slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL, atMs INTEGER NOT NULL, client TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS discovery_queue (
   slot INTEGER PRIMARY KEY CHECK(slot=1), ids TEXT NOT NULL, idx INTEGER NOT NULL, position INTEGER NOT NULL,
   changed TEXT NOT NULL, changedBy TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS discovery_marks (
   id TEXT PRIMARY KEY, position INTEGER NOT NULL, comment TEXT NOT NULL, created TEXT NOT NULL, changed TEXT NOT NULL);`)
 const stats=db.prepare('SELECT * FROM discovery_stats')
 const ratings=db.prepare('SELECT id,rating FROM discovery_stats WHERE rating>0')
 const marks=db.prepare('SELECT * FROM discovery_marks ORDER BY changed DESC')
 const rate=db.prepare(`INSERT INTO discovery_stats(id,rating) VALUES(?,?)
  ON CONFLICT(id) DO UPDATE SET rating=excluded.rating`)
 const played=db.prepare(`INSERT INTO discovery_stats(id,plays,lastMs) VALUES(?,1,?)
  ON CONFLICT(id) DO UPDATE SET plays=plays+1,lastMs=MAX(COALESCE(lastMs,0),excluded.lastMs)`)
 const nowPlaying=db.prepare('SELECT * FROM discovery_now WHERE slot=1')
 const announce=db.prepare('INSERT OR REPLACE INTO discovery_now VALUES(1,?,?,?)')
 const queue=db.prepare('SELECT * FROM discovery_queue WHERE slot=1')
 const save=db.prepare('INSERT OR REPLACE INTO discovery_queue VALUES(1,?,?,?,?,?)')
 const mark=db.prepare(`INSERT INTO discovery_marks VALUES(?,?,?,?,?) ON CONFLICT(id)
  DO UPDATE SET position=excluded.position,comment=excluded.comment,changed=excluded.changed`)
 const remove=db.prepare('DELETE FROM discovery_marks WHERE id=?')

 function decorate(songs){
  const counts=new Map(stats.all().map(r=>[r.id,r]))
  const positions=new Map(marks.all().map(r=>[r.id,r.position]))
  return songs.map(s=>{
   const row=counts.get(s.id)
   if(!row&&!positions.has(s.id))return s
   const out={...s}
   if(row?.plays){out.playCount=row.plays;out.played=iso(row.lastMs)}
   if(row?.rating){out.userRating=row.rating;out.averageRating=row.rating}
   if(positions.has(s.id))out.bookmarkPosition=positions.get(s.id)
   return out
  })
 }
 function handle(action,p,songs,stars=new Map(),method='GET'){
  if(!actions.has(action))return null
  if(writes.has(action))check(method!=='HEAD')
  const get=k=>p.get(k)||''
  const all=k=>[...p.getAll(k),...p.getAll(k+'[]')]
  const id=get('id'),type=get('type'),time=Date.now()
  const client=clean(get('c')).slice(0,64)||'Subsonic'
  const library=['','0','-1','1'].includes(get('musicFolderId'))?songs:[]
  const indexed=action.endsWith('ByIndex')
  const rows=new Map(songs.map(s=>[s.id,s]))
  const track=k=>check(rows.get(check(k)),70)
  switch(action){
   case 'scrobble':{
    const ids=all('id'),times=all('time'),submission=get('submission').toLowerCase()
    check(ids.length&&ids.length<=50000&&(!times.length||times.length===ids.length))
    check(['','true','false','1','0'].includes(submission))
    const entries=ids.map((k,i)=>{
     track(k)
     const at=integer(times[i],time)
     check(at<=time+300000)
     return [k,at]
    })
    if(submission==='false'||submission==='0'){
     check(ids.length===1)
     announce.run(...entries[0],client)
    }else for(const item of entries)played.run(...item)
    return {}
   }
   case 'getNowPlaying':{
    const now=nowPlaying.get(),song=now&&rows.get(now.id)
    const elapsed=now&&Math.max(0,time-now.atMs)
    const entry=[]
    if(song&&playable(song)&&elapsed<((song.duration||300)+15)*1000)
     entry.push({...publicSong(song),username,playerId:1,playerName:now.client,minutesAgo:Math.floor(elapsed/60000)})
    return {nowPlaying:{entry}}
   }
   case 'setRating':{
    const rating=integer(get('rating'))
    check(id&&rating<=5)
    check(rows.has(id)||songs.some(s=>s.albumId===id||s.artistId===id),70)
    rate.run(id,rating)
    return {}
   }
   case 'getAlbumList':case 'getAlbumList2':
    if(!['highest','frequent','recent'].includes(type))return null
    return rankedAlbums(library,type,p,action==='getAlbumList',new Map(ratings.all().map(r=>[r.id,r.rating])))
   case 'getTopSongs':{
    const artist=norm(get('artist'))
    check(id||artist)
    const cleanArtist=s=>norm(String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,''))
    const artistBase=cleanArtist(get('artist'))
    const candidates=unique(library.filter(s=>{
     if(id)return s.artistId===id
     const n=norm(s.artist),b=cleanArtist(s.artist)
     return n===artist||(artistBase&&(b===artistBase||n.includes(artistBase)||artistBase.includes(b)))
    }))
    const list=rank(candidates,s=>(s.playCount||0)*20+taste(s,stars))
    return {topSongs:{song:list.slice(0,limited(get('count'),50)).map(publicSong)}}
   }
   case 'getSimilarSongs':case 'getSimilarSongs2':case 'getArtistInfo':case 'getArtistInfo2':case 'getAlbumInfo':case 'getAlbumInfo2':{
    check(id)
    const seed=check(rows.get(id)||songs.find(s=>s.albumId===id||(!action.startsWith('getAlbumInfo')&&s.artistId===id)),70)
    if(!action.startsWith('getSimilar'))return info(action,songs,seed,limited(get('count'),20),stars)
    const target=rows.has(id)?seed:{...seed,id:'',fileId:null,title:''}
    const list=related(library,target,stars).slice(0,limited(get('count'),50))
    return {[action==='getSimilarSongs'?'similarSongs':'similarSongs2']:{song:list.map(publicSong)}}
   }
   case 'getRandomSongs':{
    const genre=norm(get('genre')),from=integer(get('fromYear'),0),to=integer(get('toYear'),9999)
    const filtered=library.filter(s=>(!genre||norm(s.genre)===genre)&&
     ((!get('fromYear')&&!get('toYear'))||(s.year>=Math.min(from,to)&&s.year<=Math.max(from,to))))
    return {randomSongs:{song:recommend(filtered,stars,Math.random).slice(0,limited(get('size'),10)).map(publicSong)}}
   }
   case 'savePlayQueue':case 'savePlayQueueByIndex':{
    const ids=all('id')
    check(ids.length<=50000)
    ids.forEach(track)
    const position=integer(get('position'),0)
    let idx=0
    if(ids.length){
     idx=indexed?integer(get('currentIndex')):ids.indexOf(get('current'))
     check(idx>=0&&idx<ids.length)
    }
    save.run(JSON.stringify(ids),idx,ids.length?position:0,iso(time),client)
    return {}
   }
   case 'getPlayQueue':case 'getPlayQueueByIndex':{
    const state=queue.get()
    const entry=[]
    const value={username,position:0,entry}
    if(state){
     value.changed=state.changed
     value.changedBy=state.changedBy
     JSON.parse(state.ids).forEach((k,i)=>{
      const s=rows.get(k)
      if(!s)return
      if(i===state.idx){
       if(indexed)value.currentIndex=entry.length
       else value.current=k
       value.position=state.position
      }
      entry.push(publicSong(s))
     })
     if(entry.length&&value.current===undefined&&value.currentIndex===undefined){
      if(indexed)value.currentIndex=0
      else value.current=entry[0].id
     }
    }
    return {[indexed?'playQueueByIndex':'playQueue']:value}
   }
   case 'createBookmark':{
    track(id)
    const position=integer(get('position')),comment=clean(get('comment'))
    check(comment.length<=4096)
    mark.run(id,position,comment,iso(time),iso(time))
    return {}
   }
   case 'deleteBookmark':
    remove.run(check(id))
    return {}
   case 'getBookmarks':{
    const bookmark=marks.all().filter(r=>rows.has(r.id)).map(({id,...data})=>({
     ...data,username,entry:publicSong(rows.get(id))
    }))
    return {bookmarks:{bookmark}}
   }
  }
  return null
 }
 return {handle,decorate}
}
