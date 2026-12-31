import {stripParens,matchesTrackMetadata} from '../shared/track-match.js'
import {digest32} from '../shared/track.js'
import {sourceRank,validPlatform} from '../shared/lx-platforms.js'
// Shared anonymous playlist metadata and matching for Node and Workers.
export const defaultHeaders={'User-Agent':'Mozilla/5.0','Referer':'https://music.163.com/'}

export function parseNeteaseInput(input,kind='auto'){
 const text=String(input||'').trim()
 if(!text||text.length>2048)return null
 if(/^\d{1,20}$/.test(text)){
  return {type:kind==='uid'?'uid':'playlist',id:text}
 }
 // Match playlist or user URLs (including hash routes and share text snippets).
 const userMatch=/(?:user\/home|user)\?(?:[^#\s]*&)?id=(\d{1,20})/i.exec(text)
 if(userMatch)return {type:'uid',id:userMatch[1]}
 const plMatch=/playlist(?:\?|\/)(\d{1,20})|(?:playlist\?(?:[^#\s]*&)?id=(\d{1,20}))/i.exec(text)
 if(plMatch)return {type:'playlist',id:plMatch[1]||plMatch[2]}
 const anyId=/[?&]id=(\d{1,20})/i.exec(text)
 if(anyId)return {type:kind==='uid'?'uid':'playlist',id:anyId[1]}
 return null
}

function playlistCover(value){
 if(typeof value!=='string'||value.length>2048||!/^https?:\/\//i.test(value)||/\p{Cc}/u.test(value))return null
 try{
  const url=new URL(value)
  url.protocol='https:'
  return !url.username&&!url.password&&url.href.length<=2048?url.href:null
 }catch{return null}
}

const searchError=code=>Object.assign(Error(code),{code})

export async function searchNeteasePlaylists(query,readJson,limit=15){
 const term=typeof query==='string'?query.trim():''
 if(!term||term.length>100||/\p{Cc}/u.test(query)||!term.isWellFormed())throw searchError('INVALID_QUERY')
 const size=Number.isSafeInteger(limit)?Math.min(30,Math.max(1,limit)):15
 let data
 try{
  data=await readJson('https://music.163.com/api/search/get?s='+encodeURIComponent(term)+'&type=1000&limit='+size+'&offset=0')
 }catch{throw searchError('NETEASE_UNAVAILABLE')}
 const rows=data?.result?.playlists
 if(data?.code!==200||!Array.isArray(rows))throw searchError('NETEASE_UNAVAILABLE')
 const text=value=>typeof value==='string'?value.replace(/\p{Cc}/gu,'').trim().slice(0,120).toWellFormed():''
 const count=value=>Number.isSafeInteger(value)&&value>=0?value:0
 const playlists=[]
 for(const row of rows){
  if(!row||row.privacy)continue
  const id=row.id
  if((typeof id!=='string'&&!Number.isSafeInteger(id))||!/^\d{1,20}$/.test(id))continue
  const name=text(row.name)
  if(!name)continue
  playlists.push({id:String(id),name,creator:text(row.creator?.nickname),
   trackCount:count(row.trackCount),playCount:count(row.playCount),coverUrl:playlistCover(row.coverImgUrl)})
  if(playlists.length===size)break
 }
 return playlists
}

export async function searchNeteaseUsers(query,readJson,limit=10){
 const term=typeof query==='string'?query.trim():''
 if(!term||term.length>100||/\p{Cc}/u.test(query)||!term.isWellFormed())throw searchError('INVALID_QUERY')
 const size=Number.isSafeInteger(limit)?Math.min(20,Math.max(1,limit)):10
 let data
 try{
  data=await readJson('https://music.163.com/api/search/get?s='+encodeURIComponent(term)+'&type=1002&limit='+size+'&offset=0')
 }catch{throw searchError('NETEASE_UNAVAILABLE')}
 const rows=data?.result?.userprofiles
 if(data?.code!==200||!Array.isArray(rows))throw searchError('NETEASE_UNAVAILABLE')
 const text=value=>typeof value==='string'?value.replace(/\p{Cc}/gu,'').trim().slice(0,120).toWellFormed():''
 const users=[]
 for(const row of rows){
  const id=row?.userId
  if((typeof id!=='string'&&!Number.isSafeInteger(id))||!/^\d{1,20}$/.test(id))continue
  const nickname=text(row.nickname)
  if(!nickname)continue
  users.push({id:String(id),nickname,signature:text(row.signature).slice(0,60)})
  if(users.length===size)break
 }
 return users
}

function mapTrack(raw){
 const id=raw?.id
 const title=String(raw?.name||'').trim()
 const artists=Array.isArray(raw?.ar||raw?.artists)?(raw.ar||raw.artists).map(x=>String(x?.name||'').trim()).filter(Boolean).join('、'):''
 if(!id||!title||!artists)return null
 const album=String(raw?.al?.name||raw?.album?.name||'').trim()
 const ms=Number(raw?.dt||raw?.duration)||0
 const rawPic=raw?.al?.picUrl||raw?.album?.picUrl
 const coverUrl=typeof rawPic==='string'&&/^https?:\/\//i.test(rawPic)?rawPic.replace(/^http:\/\//i,'https://'):null
 return {wyId:String(id),title,artist:artists,album,duration:ms>0?Math.round(ms/1000):0,coverUrl}
}

export async function readPlaylistIndex(playlistId,readJson,limit){
 const id=String(playlistId||'').trim()
 if(!/^\d{1,20}$/.test(id))throw Error('INVALID_PLAYLIST')
 const data=await readJson('https://music.163.com/api/v6/playlist/detail?id='+encodeURIComponent(id)+'&n='+limit)
 const pl=data?.playlist
 if(!data||data.code!==200||!pl)throw Error('NETEASE_UNAVAILABLE')
 const tracksById=new Map()
 for(const raw of (pl.tracks||[])){
  const t=mapTrack(raw)
  if(t)tracksById.set(t.wyId,t)
 }
 const declared=Array.isArray(pl.trackIds)?pl.trackIds.map(x=>String(x?.id||'')).filter(x=>/^\d{1,20}$/.test(x)):[]
 const ids=declared.length?declared:[...tracksById.keys()]
 const count=Number(pl.trackCount)
 const total=Math.max(Number.isSafeInteger(count)?count:0,ids.length,Array.isArray(pl.tracks)?pl.tracks.length:0)
 return {
  id:String(pl.id||id),
  name:String(pl.name||'网易云歌单').trim().slice(0,120)||'网易云歌单',
  coverUrl:typeof pl.coverImgUrl==='string'&&/^https?:\/\//i.test(pl.coverImgUrl)?pl.coverImgUrl.replace(/^http:\/\//i,'https://'):null,
  total,ids,tracksById
 }
}

// Only fetch details for the selected positions. Preserve missing and duplicate slots.
export async function readPlaylistTracks(ids,tracksById,readJson){
 const missingIds=[...new Set(ids.filter(tid=>!tracksById.has(tid)))]
 for(let i=0;i<missingIds.length;i+=50){
  const batch=missingIds.slice(i,i+50).map(tid=>({id:Number(tid)}))
  const detail=await readJson('https://music.163.com/api/v3/song/detail?c='+encodeURIComponent(JSON.stringify(batch)))
  for(const raw of (detail?.songs||[])){
   const t=mapTrack(raw)
   if(t)tracksById.set(t.wyId,t)
  }
 }
 return ids.map(tid=>tracksById.get(tid)||null)
}

export async function readNeteasePlaylist(playlistId,readJson,maxTracks=200){
 const limit=Math.max(1,Math.min(200,maxTracks))
 const {ids,tracksById,...info}=await readPlaylistIndex(playlistId,readJson,limit)
 const tracks=await readPlaylistTracks(ids.slice(0,limit),tracksById,readJson)
 return {...info,tracks:tracks.filter(Boolean)}
}

function nativeWyTrack(t){
 const wyId=String(t?.wyId||'').trim()
 if(!/^\d{1,20}$/.test(wyId)||!t?.title||!t?.artist)return null
 return {id:'lx-'+digest32(['wy',wyId]),source:'wy',sourceId:wyId,title:t.title,artist:t.artist,
  album:t.album||'',duration:t.duration||0,refs:{wyId},coverUrl:t.coverUrl||null}
}

export async function matchNeteaseSlots(tracks,search,concurrency,{keepNative=false,searchSources=['kw','tx','kg']}={}){
 const results=new Array(tracks.length).fill(null)
 const sources=[...new Set((Array.isArray(searchSources)?searchSources:['kw','tx','kg']).filter(s=>validPlatform(s)&&s!=='wy'))]
 let next=0
 const worker=async()=>{
  while(next<tracks.length){
   const idx=next++
   const t=tracks[idx]
   if(!t)continue
   let searchFailed=false
   if(sources.length){
    try{
     const q=((stripParens(t.title)||t.title)+' '+(stripParens(t.artist)||t.artist||'')).trim()
     const candidates=await search(q,sources)
     const hits=Array.isArray(candidates)?candidates.filter(c=>matchesTrackMetadata(t,c)):[]
     hits.sort((a,b)=>(sourceRank[a.source]??9)-(sourceRank[b.source]??9))
     if(hits[0])results[idx]={track:hits[0],coverUrl:t.coverUrl}
    }catch{searchFailed=true}
   }
   if(!results[idx]&&keepNative&&!searchFailed){
    const native=nativeWyTrack(t)
    if(native)results[idx]={track:native,coverUrl:t.coverUrl}
   }
  }
 }
 await Promise.all(Array.from({length:Math.min(concurrency,tracks.length)},worker))
 return results
}

export async function matchNeteaseTracks(tracks,search,{concurrency=3,keepNative=false,searchSources}={}){
 if(!search||!Array.isArray(tracks)||!tracks.length)return {matched:[],unmatched:tracks?.length||0}
 const results=await matchNeteaseSlots(tracks,search,concurrency,{keepNative,searchSources})
 const matched=results.filter(Boolean)
 return {matched,unmatched:tracks.length-matched.length}
}

export async function readNeteaseLyrics(row,readJson){
 const id=row.refs?.wyId||row.sourceId
 const data=await readJson('https://music.163.com/api/song/lyric?id='+encodeURIComponent(id)+'&lv=1&tv=-1')
 const lyric=data?.lrc?.lyric
 return typeof lyric==='string'&&lyric.trim()?lyric:null
}

function safeSongId(id){
 return /^\d{1,15}$/.test(id)?Number(id):id
}

export async function readNeteaseCover(row,readJson){
 const id=String(row?.refs?.wyId||row?.sourceId||'').trim()
 if(!/^\d{1,20}$/.test(id))return null
 const data=await readJson('https://music.163.com/api/v3/song/detail?c='+encodeURIComponent(JSON.stringify([{id:safeSongId(id)}])))
 return playlistCover(data?.songs?.[0]?.al?.picUrl||data?.songs?.[0]?.album?.picUrl)
}

export async function readNeteaseCovers(rows,readJson){
 const out=new Map(),ids=[]
 const seen=new Set()
 for(const row of rows||[]){
  if(row?.source!=='wy')continue
  const id=String(row?.refs?.wyId||row?.sourceId||'').trim()
  if(!/^\d{1,20}$/.test(id)||seen.has(id))continue
  seen.add(id)
  ids.push(id)
  if(ids.length>=200)break
 }
 for(let i=0;i<ids.length;i+=50){
  const batch=ids.slice(i,i+50).map(id=>({id:safeSongId(id)}))
  try{
   const data=await readJson('https://music.163.com/api/v3/song/detail?c='+encodeURIComponent(JSON.stringify(batch)))
   for(const song of data?.songs||[]){
    const sid=String(song?.id||'')
    const url=playlistCover(song?.al?.picUrl||song?.album?.picUrl)
    if(/^\d{1,20}$/.test(sid)&&url)out.set(sid,url)
   }
  }catch{}
 }
 return out
}

export function neteaseImageUrl(raw){
 if(typeof raw!=='string'||raw.length>2048)return raw
 try{
  const u=new URL(raw)
  if(!/(?:^|\.)music\.126\.net$/i.test(u.hostname))return raw
  if(u.protocol!=='https:'&&u.protocol!=='http:')return raw
  u.protocol='https:'
  if(!u.searchParams.has('param'))u.searchParams.set('param','300y300')
  return u.href
 }catch{return raw}
}
