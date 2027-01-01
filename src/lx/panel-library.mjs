import {validPlatform} from '../shared/lx-platforms.js'
import {resolveLX,describeLX,scriptInfo} from './lx-runtime.mjs'
import {directSource} from '../providers/direct-source.js'
const stanley="Frank C. Stanley"
const tests=[
 {title:"Auld Lang Syne",artist:stanley,duration:140,source:'kw',sourceId:'325730424'},
 {title:'Take Me Out to the Ball Game',artist:"Edward Meeker",duration:129,source:'kw',sourceId:'0'}
]
const norm=value=>value.normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
export function publicId(row){
 if(!row?.title||!row?.artist)return null
 const match=t=>norm(t.title)===norm(row.title)&&norm(t.artist)===norm(row.artist)&&Math.abs(t.duration-row.duration)<=3
 if(match(tests[0]))return 'live-1910'
 if(match(tests[1]))return 'live'
 return null
}
export async function describeScript(script){
 const sources=await describeLX(script)
 const {name,version}=scriptInfo(script)
 return {name:name.slice(0,60)||'自定义 LX',version:version.slice(0,60),sources}
}
export async function selectScript(script,row,localId,{quality='auto',profile,library,port,signal,maxRequests}={}){
 if(!validPlatform(row?.source))return localId||null
 const permitted=publicId(row)
 const seconds=Math.max(0,Math.floor(row.duration||0))
 const options=profile?.sources?.[row.source]
 if(profile&&!options?.length)return localId||null
 const type=options?.includes(quality)?quality:options?.at(-1)||'128k'
 const refs=row.refs||{}
 const qualities=(options||[type]).map(type=>({type,size:null,...(refs.hash?{hash:refs.hash}:{})}))
 const byType=Object.fromEntries(qualities.map(({type,...extra})=>[type,extra]))
 const meta={songId:row.sourceId,albumName:row.album||'',albumId:refs.albumId,qualitys:qualities,_qualitys:byType,
  ...(refs.wyId?{wyId:refs.wyId}:{}),...(refs.copyrightId?{copyrightId:refs.copyrightId}:{}),
  ...(refs.contentId?{contentId:refs.contentId}:{}),...(refs.rid?{rid:refs.rid}:{}),...(refs.mid?{songmid:refs.mid}:{}),
  ...(refs.numericId?{id:refs.numericId}:{}),...(refs.mediaMid?{strMediaMid:refs.mediaMid}:{}),
  ...(refs.hash?{hash:refs.hash}:{}),...(refs.albumAudioId?{albumAudioId:refs.albumAudioId}:{})}
 const musicInfo={...meta,meta,id:row.source+'_'+row.sourceId,songmid:row.sourceId,source:row.source,
   name:row.title,singer:row.artist,duration:seconds,localId,
   interval:[Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':')}
 try{
  const {id}=await resolveLX(script,{signal,source:row.source,musicInfo,allowedIds:localId?[localId]:[],quality:type,...(maxRequests?{maxRequests}:{}),
    ...(port??directSource.bridge(permitted,library?.forSong(localId)))})
  return id===permitted||id===localId||library&&/^dav-[0-9a-f]{64}$/.test(id)||port&&/^lxurl-[0-9a-f]{24}$/.test(id)?id:null
 }catch{return null}
}
export function sample(localLibrary){
 const rows=localLibrary.tracks()
 const exact=rows.find(x=>publicId(x)==='live-1910')
 return [tests[0],exact?.id]
}
