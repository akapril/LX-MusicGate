// Anonymous NetEase Cloud Music public playlist reader & cross-platform matcher.
// Never requests, accepts or stores NetEase cookies, passwords or tokens.
import {openPublic} from '../lx/stream-http.mjs'

import {playlistHeaders} from './playlist-search.js'
import {readNeteasePlaylist} from './netease-core.js'
import {importPlaylistBatch} from './netease-batches.js'
export {matchNeteaseTracks,parseNeteaseInput} from './netease-core.js'

const maxBodyBytes=2*1024*1024

export async function readJson(url,open=openPublic,timeoutMs=6000,signal){
 const res=await open(url,{method:'GET',headers:{Accept:'application/json',...playlistHeaders(url)},timeoutMs,signal})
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

export async function fetchNeteaseUserPlaylists(uid,{open=openPublic}={}){
 const id=String(uid||'').trim()
 if(!/^\d{1,20}$/.test(id))throw Error('INVALID_UID')
 const limit=100,maxOffset=500,seen=new Set(),out=[]
 let incomplete=false
 for(let offset=0;offset<maxOffset;offset+=limit){
  const data=await readJson('https://music.163.com/api/user/playlist/?offset='+offset+'&limit='+limit+'&uid='+encodeURIComponent(id),open)
  if(!data||data.code!==200||!Array.isArray(data.playlist)){
   if(offset===0)throw Error('NETEASE_UNAVAILABLE')
   incomplete=true
   break
  }
  for(const p of data.playlist){
   if(!p||!p.id||!p.name||p.privacy)continue
   const pid=String(p.id)
   if(seen.has(pid))continue
   seen.add(pid)
   out.push({
    id:pid,
    name:String(p.name).trim().slice(0,120),
    trackCount:Number(p.trackCount)||0,
    coverUrl:typeof p.coverImgUrl==='string'&&/^https?:\/\//i.test(p.coverImgUrl)?p.coverImgUrl.replace(/^http:\/\//i,'https://'):null
   })
  }
  if(!data.more||data.playlist.length<limit)break
 }
 if(incomplete)Object.defineProperty(out,'incomplete',{value:true})
 return out
}

export async function fetchNeteasePlaylist(playlistId,{open=openPublic,maxTracks=200}={}){
 return readNeteasePlaylist(playlistId,url=>readJson(url,open),maxTracks)
}

export function importNeteasePlaylist(id,next,{open,search,store,keepNative=false,searchSources}){
 return importPlaylistBatch(id,next,{readJson:url=>readJson(url,open),search,store,keepNative,searchSources})
}
