// Anonymous NetEase Cloud Music public playlist reader & cross-platform matcher.
// Never requests, accepts or stores NetEase cookies, passwords or tokens.
import {openPublic} from './lx-stream.mjs'

const maxBodyBytes=2*1024*1024
const defaultHeaders={'User-Agent':'Mozilla/5.0','Referer':'https://music.163.com/'}
const stripParens=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/\s+/gu,' ').trim()
const normText=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'').replace(/[()（）【】\[\]·・\-_,.，。!！?？'"“”‘’]/gu,'')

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

async function readJson(url,open=openPublic,timeoutMs=6000){
 const res=await open(url,{method:'GET',headers:{Accept:'application/json',...defaultHeaders},timeoutMs})
 try{
  if(res.statusCode!==200)return null
  const chunks=[]
  let size=0
  for await(const chunk of res){
   const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)
   size+=buf.byteLength
   if(size>maxBodyBytes){res.destroy();return null}
   chunks.push(buf)
  }
  return JSON.parse(Buffer.concat(chunks,size).toString('utf8'))
 }catch{return null}
 finally{res.destroy()}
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

export async function fetchNeteaseUserPlaylists(uid,{open=openPublic}={}){
 const id=String(uid||'').trim()
 if(!/^\d{1,20}$/.test(id))throw Error('INVALID_UID')
 const data=await readJson('https://music.163.com/api/user/playlist/?offset=0&limit=30&uid='+encodeURIComponent(id),open)
 if(!data||data.code!==200||!Array.isArray(data.playlist))throw Error('NETEASE_UNAVAILABLE')
 return data.playlist
  .filter(p=>p&&p.id&&p.name&&!p.privacy)
  .map(p=>({
   id:String(p.id),
   name:String(p.name).trim().slice(0,120),
   trackCount:Number(p.trackCount)||0,
   coverUrl:typeof p.coverImgUrl==='string'&&/^https?:\/\//i.test(p.coverImgUrl)?p.coverImgUrl.replace(/^http:\/\//i,'https://'):null
  }))
}

export async function fetchNeteasePlaylist(playlistId,{open=openPublic,maxTracks=200}={}){
 const id=String(playlistId||'').trim()
 if(!/^\d{1,20}$/.test(id))throw Error('INVALID_PLAYLIST')
 const limit=Math.max(1,Math.min(200,maxTracks))
 const data=await readJson('https://music.163.com/api/v6/playlist/detail?id='+encodeURIComponent(id)+'&n='+limit,open)
 const pl=data?.playlist
 if(!data||data.code!==200||!pl)throw Error('NETEASE_UNAVAILABLE')
 const tracksById=new Map()
 for(const raw of (pl.tracks||[])){
  const t=mapTrack(raw)
  if(t)tracksById.set(t.wyId,t)
 }
 // Fill any truncated tracks via v3/song/detail (up to maxTracks total).
 const allIds=Array.isArray(pl.trackIds)?pl.trackIds.map(x=>String(x?.id||'')).filter(x=>/^\d{1,20}$/.test(x)).slice(0,limit):[]
 const missingIds=allIds.filter(tid=>!tracksById.has(tid))
 for(let i=0;i<missingIds.length;i+=50){
  const batch=missingIds.slice(i,i+50).map(tid=>({id:Number(tid)}))
  const detail=await readJson('https://music.163.com/api/v3/song/detail?c='+encodeURIComponent(JSON.stringify(batch)),open)
  for(const raw of (detail?.songs||[])){
   const t=mapTrack(raw)
   if(t)tracksById.set(t.wyId,t)
  }
 }
 const ordered=allIds.length?allIds.map(tid=>tracksById.get(tid)).filter(Boolean):[...tracksById.values()].slice(0,limit)
 return {
  id:String(pl.id||id),
  name:String(pl.name||'网易云歌单').trim().slice(0,120),
  coverUrl:typeof pl.coverImgUrl==='string'&&/^https?:\/\//i.test(pl.coverImgUrl)?pl.coverImgUrl.replace(/^http:\/\//i,'https://'):null,
  total:Number(pl.trackCount)||ordered.length,
  tracks:ordered
 }
}

function sameSong(target,candidate){
 const tFull=normText(target.title),cFull=normText(candidate.title)
 const tBase=normText(stripParens(target.title)),cBase=normText(stripParens(candidate.title))
 if((!tFull||tFull!==cFull)&&(!tBase||!cBase||tBase!==cBase))return false
 const tArtist=normText(stripParens(target.artist)||target.artist)
 const cArtist=normText(stripParens(candidate.artist)||candidate.artist)
 if(tArtist&&cArtist&&!cArtist.includes(tArtist)&&!tArtist.includes(cArtist))return false
 if(target.duration>0&&candidate.duration>0&&Math.abs(target.duration-candidate.duration)>5)return false
 return true
}

export async function matchNeteaseTracks(tracks,search,{concurrency=5}={}){
 if(!search||!Array.isArray(tracks)||!tracks.length)return {matched:[],unmatched:tracks?.length||0}
 const results=new Array(tracks.length).fill(null)
 let next=0
 const rank={kw:0,tx:1,kg:2}
 const worker=async()=>{
  while(next<tracks.length){
   const idx=next++
   const t=tracks[idx]
   try{
    const q=((stripParens(t.title)||t.title)+' '+(stripParens(t.artist)||t.artist||'')).trim()
    const candidates=await search(q,['kw','tx','kg'])
    if(!Array.isArray(candidates)||!candidates.length)continue
    const hits=candidates.filter(c=>sameSong(t,c))
    hits.sort((a,b)=>(rank[a.source]??9)-(rank[b.source]??9))
    if(hits[0])results[idx]={track:hits[0],coverUrl:t.coverUrl}
   }catch{}
  }
 }
 await Promise.all(Array.from({length:Math.min(concurrency,tracks.length)},worker))
 const matched=results.filter(Boolean)
 return {matched,unmatched:tracks.length-matched.length}
}
