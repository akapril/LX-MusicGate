// Anonymous NetEase Cloud Music public playlist reader & cross-platform matcher.
// Never requests, accepts or stores NetEase cookies, passwords or tokens.
import {openPublic} from '../lx/lx-stream.mjs'

import {defaultHeaders,readNeteasePlaylist} from './netease-core.js'
export {matchNeteaseTracks} from './netease-core.js'

const maxBodyBytes=2*1024*1024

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
 return readNeteasePlaylist(playlistId,url=>readJson(url,open),maxTracks)
}
