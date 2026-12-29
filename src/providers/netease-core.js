import {stripParens,matchesTrackMetadata} from '../shared/track-match.js'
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

export async function matchNeteaseSlots(tracks,search,concurrency){
 const results=new Array(tracks.length).fill(null)
 let next=0
 const rank={kw:0,tx:1,kg:2}
 const worker=async()=>{
  while(next<tracks.length){
   const idx=next++
   const t=tracks[idx]
   if(!t)continue
   try{
    const q=((stripParens(t.title)||t.title)+' '+(stripParens(t.artist)||t.artist||'')).trim()
    const candidates=await search(q,['kw','tx','kg'])
    if(!Array.isArray(candidates)||!candidates.length)continue
    const hits=candidates.filter(c=>matchesTrackMetadata(t,c))
    hits.sort((a,b)=>(rank[a.source]??9)-(rank[b.source]??9))
    if(hits[0])results[idx]={track:hits[0],coverUrl:t.coverUrl}
   }catch{}
  }
 }
 await Promise.all(Array.from({length:Math.min(concurrency,tracks.length)},worker))
 return results
}

export async function matchNeteaseTracks(tracks,search,{concurrency=3}={}){
 if(!search||!Array.isArray(tracks)||!tracks.length)return {matched:[],unmatched:tracks?.length||0}
 const results=await matchNeteaseSlots(tracks,search,concurrency)
 const matched=results.filter(Boolean)
 return {matched,unmatched:tracks.length-matched.length}
}

export async function readNeteaseLyrics(row,readJson){
 const id=row.refs?.wyId||row.sourceId
 const data=await readJson('https://music.163.com/api/song/lyric?id='+encodeURIComponent(id)+'&lv=1&tv=-1')
 const lyric=data?.lrc?.lyric
 return typeof lyric==='string'&&lyric.trim()?lyric:null
}
