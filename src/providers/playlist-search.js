import {defaultHeaders,parseNeteaseInput,searchNeteasePlaylists,searchNeteaseUsers,readNeteasePlaylist} from './netease-core.js'
import {neteaseRow,kugouRows} from './chart-tracks.js'
import {decodeHtml,digest32} from '../shared/track.js'
import {platforms} from '../shared/lx-platforms.js'
import {metadataCache} from '../shared/metadata-cache.js'
import {isSafePublicHttpUrl} from '../shared/public-url.js'

const error=code=>Object.assign(Error(code),{code})
const sources=['wy','tx','kg']
const prefix=/^(网易云|网易|wy|qq音乐|qq|酷狗|kg)?歌单(?:\s*[:：]\s*|\s+)(.*)$/iu
const validTerm=value=>typeof value==='string'&&!/\p{Cc}/u.test(value)&&value.isWellFormed()&&value.trim().length>0&&value.trim().length<=100
export function parsePlaylistSearchQuery(rawQuery){
 if(typeof rawQuery!=='string'||/\p{Cc}/u.test(rawQuery))return null
 const m=prefix.exec(rawQuery.trim())
 if(!m||!validTerm(m[2]))return null
 const source=/^qq/i.test(m[1])?'tx':/^(酷狗|kg)$/i.test(m[1])?'kg':'wy'
 return {source,query:m[2].trim()}
}

const userPrefix=/^(?:网易云|网易|wy)?用户(?:歌单)?(?:\s*[:：]\s*|\s+)(.*)$/iu
export function parseUserPlaylistQuery(rawQuery){
 if(typeof rawQuery!=='string'||/\p{Cc}/u.test(rawQuery))return null
 const m=userPrefix.exec(rawQuery.trim())
 if(!m||!validTerm(m[1]))return null
 const parsed=parseNeteaseInput(m[1],'uid')
 return parsed?.type==='uid'?{source:'wy',uid:parsed.id}:{source:'wy',nickname:m[1].trim()}
}

export function parseVirtualPlaylistId(id){
 const m=typeof id==='string'&&/^plsearch-(wy|tx|kg)-([A-Za-z0-9]{1,32})$/.exec(id)
 return m?{source:m[1],id:m[2]}:null
}

export function parseVirtualUserPlaylistId(id){
 const m=typeof id==='string'&&/^plsearch-wyuser-(\d{1,20})$/.exec(id)
 return m?{source:'wy',uid:m[1]}:null
}

export function playlistHeaders(url){
 if(url.startsWith('https://c.y.qq.com/'))return {...defaultHeaders,Referer:'https://y.qq.com/'}
 if(url.startsWith('http://mobilecdn.kugou.com/'))return {'User-Agent':defaultHeaders['User-Agent']}
 return defaultHeaders
}

const numeric=value=>(typeof value==='string'||Number.isSafeInteger(value))&&/^\d{1,20}$/.test(value)?String(value):''
function count(value){
 const n=Number(numeric(value))
 return Number.isSafeInteger(n)?n:0
}
const duration=value=>Math.min(count(value),604800)
const mid=value=>typeof value==='string'&&/^[a-zA-Z0-9]{1,64}$/.test(value)?value:''
function text(value){
 if(typeof value!=='string')return ''
 return decodeHtml(value.replace(/\p{Cc}/gu,'')).replace(/\p{Cc}/gu,'').trim().slice(0,120).toWellFormed()
}
function cover(raw){
 if(typeof raw!=='string'||raw.length>2048)return null
 const url=raw.replace('{size}','240').replace(/^http:/i,'https:')
 return /^https:\/\//i.test(url)&&isSafePublicHttpUrl(url)&&!new URL(url).hostname.startsWith('[')?url:null
}

// Share only anonymous metadata from the same transport. Never cache a Response.
const caches=new WeakMap()
function cache(readJson){
 if(!caches.has(readJson))caches.set(readJson,metadataCache({entries:100,ttl:300000,missTtl:0}))
 return caches.get(readJson)
}
async function load(readJson,key,read){
 const result=await cache(readJson).load(key,read)
 if(!result)throw error('PLAYLIST_SEARCH_UNAVAILABLE')
 return result
}
const keyFor=(source,id)=>'plsearch:'+source+':'+id
export function playlistSummary(source,id,readJson){
 return cache(readJson).get(keyFor(source,id))
}
function check(data,source){
 if(!data||(source==='tx'&&data.code!=null&&data.code!==0)||
    (source==='kg'&&(data.status!=null&&data.status!==1||data.errcode!=null&&data.errcode!==0)))throw error('PLAYLIST_SEARCH_UNAVAILABLE')
}

export async function searchPlaylistsBySource(source,query,readJson,limit=15,cacheReader=readJson){
 if(!sources.includes(source)||!validTerm(query))throw error('INVALID_QUERY')
 const term=query.trim(),n=Number.isSafeInteger(limit)?Math.min(30,Math.max(1,limit)):15
 // Separate short-lived implicit requests from explicit searches, but share their summaries.
 const key=(cacheReader===readJson?'search:':'implicit:')+source+':'+n+':'+term
 const lists=await load(cacheReader,key,async()=>{
  if(source==='wy'){
   const rows=await searchNeteasePlaylists(term,readJson,n)
   return rows.map(row=>({...row,source,coverUrl:cover(row.coverUrl)}))
  }
  const qq=source==='tx',q=encodeURIComponent(term)
  const url=qq?
   'https://c.y.qq.com/soso/fcgi-bin/client_music_search_songlist?page_no=0&num_per_page='+n+'&query='+q+'&format=json':
   'http://mobilecdn.kugou.com/api/v3/search/special?format=json&keyword='+q+'&page=1&pagesize='+n
  let data=await readJson(url)
  // Some QQ gateways require an explicit web client identifier.
  if(qq&&data?.code===-3003)data=await readJson(url+'&platform=yqq.json')
  check(data,source)
  const rows=qq?data.data?.list:data.data?.info
  if(!Array.isArray(rows))throw error('PLAYLIST_SEARCH_UNAVAILABLE')
  const result=[]
  for(const row of rows){
   const id=numeric(qq?row?.dissid:row?.specialid)
   const name=text(qq?row?.dissname:row?.specialname)
   if(!id||!name)continue
   result.push({id,source,name,creator:text(qq?row.creator?.name||row.nickname:row.nickname||row.username),
    trackCount:count(qq?row.song_count??row.songnum:row.songcount),
    playCount:count(qq?row.listennum:row.playcount),coverUrl:cover(row.imgurl)})
   if(result.length===n)break
  }
  return result
 })
 for(const row of lists)cache(cacheReader).put(keyFor(source,row.id),row)
 return lists
}

export async function searchUserPlaylists(uid,readJson,limit=50){
 if(!numeric(uid))throw error('INVALID_QUERY')
 const max=Number.isSafeInteger(limit)?Math.min(100,Math.max(1,limit)):50
 const lists=await load(readJson,'user:wy:'+max+':'+uid,async()=>{
  const out=[],seen=new Set(),pageSize=100,maxOffset=500
  for(let offset=0;offset<maxOffset&&out.length<max;offset+=pageSize){
   const data=await readJson('https://music.163.com/api/user/playlist/?offset='+offset+'&limit='+pageSize+'&uid='+encodeURIComponent(uid))
   if(!data||data.code!==200||!Array.isArray(data.playlist)){
    if(offset===0)throw error('PLAYLIST_SEARCH_UNAVAILABLE')
    break
   }
   for(const row of data.playlist){
    if(!row||row.privacy)continue
    const id=numeric(row.id),name=text(row.name)
    if(!id||!name||seen.has(id))continue
    seen.add(id)
    out.push({id,source:'wy',name,creator:text(row.creator?.nickname),
     trackCount:count(row.trackCount),playCount:count(row.playCount),coverUrl:cover(row.coverImgUrl)})
    if(out.length===max)break
   }
   if(!data.more||data.playlist.length<pageSize)break
  }
  return out
 })
 for(const row of lists)cache(readJson).put(keyFor('wy',row.id),row)
 return lists
}

export async function findNeteaseUsers(nickname,readJson,limit=10){
 return searchNeteaseUsers(nickname,readJson,limit)
}

function qqTrack(song){
 const sourceId=mid(song?.songmid||song?.mid),title=text(song?.songname||song?.name)
 const artist=Array.isArray(song?.singer)?song.singer.map(s=>text(s?.name)).filter(Boolean).join('、').slice(0,120).toWellFormed():''
 if(!sourceId||!title||!artist)return null
 const albumMid=mid(song.albummid||song.album?.mid),refs={mid:sourceId}
 const numericId=numeric(song.songid??song.id),mediaMid=mid(song.strMediaMid||song.file?.media_mid)
 if(numericId)refs.numericId=numericId
 if(mediaMid)refs.mediaMid=mediaMid
 return {id:'lx-'+digest32(['tx',sourceId]),source:'tx',sourceId,title,artist,refs,
  album:text(song.albumname||song.album?.name),duration:duration(song.interval),
  coverUrl:albumMid?'https://y.gtimg.cn/music/photo_new/T002R300x300M000'+albumMid+'.jpg':null}
}

export async function fetchPlaylistTracksBySource(source,id,readJson,limit=100){
 if(!sources.includes(source)||!numeric(id))throw error('INVALID_PLAYLIST')
 const n=Number.isSafeInteger(limit)?Math.max(1,Math.min(200,limit)):100
 return load(readJson,'detail:'+keyFor(source,id)+':'+n,async()=>{
  const summary=playlistSummary(source,id,readJson)
  let name,coverUrl,tracks
  if(source==='wy'){
   const list=await readNeteasePlaylist(id,readJson,n)
   name=text(list.name)
   coverUrl=cover(list.coverUrl)
   tracks=list.tracks.filter(t=>numeric(t.wyId)).map(t=>neteaseRow({...t,title:text(t.title),artist:text(t.artist),
    album:text(t.album),duration:duration(t.duration),coverUrl:cover(t.coverUrl)},digest32))
  }else if(source==='tx'){
   const data=await readJson('https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid='+id+'&format=json')
   check(data,source)
   const list=data.cdlist?.[0]
   if(!Array.isArray(list?.songlist))throw error('PLAYLIST_SEARCH_UNAVAILABLE')
   name=text(list.dissname)
   coverUrl=cover(list.logo||list.imgurl)
   tracks=list.songlist.slice(0,n).map(qqTrack).filter(Boolean)
  }else{
   const data=await readJson('http://mobilecdn.kugou.com/api/v3/special/song?specialid='+id+'&page=1&pagesize='+n+'&format=json')
   check(data,source)
   if(!Array.isArray(data.data?.info))throw error('PLAYLIST_SEARCH_UNAVAILABLE')
   name=text(data.data.specialname)
   coverUrl=cover(data.data.imgurl)
   if(!name&&!summary?.name){
    // A deep link may arrive in a different Worker isolate than the search.
    try{
     const detail=await readJson('http://mobilecdn.kugou.com/api/v3/special/info?specialid='+id+'&format=json')
     check(detail,source)
     name=text(detail.data?.specialname)
     coverUrl=cover(detail.data?.imgurl)||coverUrl
    }catch{/* Track metadata is still usable without the optional summary. */}
   }
   const info=data.data.info.slice(0,n).map(row=>({...row,audio_id:numeric(row?.audio_id),album_audio_id:numeric(row?.album_audio_id)}))
   tracks=kugouRows({data:{info}},digest32,n).map(t=>({...t,title:text(t.title),artist:text(t.artist),
    album:text(t.album),duration:duration(t.duration),coverUrl:cover(t.coverUrl)}))
  }
  tracks=tracks.filter(t=>t.title&&t.artist)
  if(!tracks.length)throw error('PLAYLIST_SEARCH_UNAVAILABLE')
  return {name:name||summary?.name||platforms[source]+'歌单 '+id,coverUrl:coverUrl||summary?.coverUrl||tracks[0].coverUrl,tracks}
 })
}

export async function importSearchedPlaylist(source,id,readJson,save){
 const list=await fetchPlaylistTracksBySource(source,id,readJson)
 if(!await save(keyFor(source,id),list))throw error('IMPORT_DENIED')
 return {ok:true,message:'已将「'+list.name+'」的 '+list.tracks.length+' 首歌曲保存到我的歌单。'}
}
