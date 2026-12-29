import {createHash} from 'node:crypto'
import {serviceTransport} from './service-transport.mjs'

const types={mp3:'audio/mpeg',m4a:'audio/mp4',flac:'audio/flac',ogg:'audio/ogg',opus:'audio/ogg',wav:'audio/wav',aac:'audio/aac'}
const hash=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,32)
const requireValid=condition=>{if(!condition)throw Error('CATALOG_INVALID')}
function label(value){
 requireValid(typeof value==='string'&&value.trim()&&value.length<=256&&!/[\u0000-\u001f\u007f\ud800-\udfff\ufffe\uffff]/u.test(value))
 return value.trim()
}
function integer(value,min,max){
 requireValid(Number.isSafeInteger(value)&&value>=min&&value<=max)
 return value
}
const linkKey=({source,sourceId})=>source+':'+sourceId

// A catalogue can describe files, but cannot choose an endpoint or outgoing headers.
export function validateCatalogue(raw){
 requireValid(Array.isArray(raw?.tracks)&&raw.tracks.length<=5000)
 const files=new Set(),bindings=new Set()
 return raw.tracks.map(item=>{
  requireValid(item&&typeof item.id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(item.id)&&!files.has(item.id))
  files.add(item.id)
  requireValid(typeof item.format==='string'&&Object.hasOwn(types,item.format))
  const row={id:item.id,title:label(item.title),artist:label(item.artist),format:item.format,
   size:integer(item.size,1,Number.MAX_SAFE_INTEGER),duration:integer(item.duration,1,86400)}
  if(item.album!==undefined)row.album=label(item.album)
  if(item.year!==undefined)row.year=integer(item.year,1000,9999)
  if(item.bitRate!==undefined)row.bitRate=integer(item.bitRate,1,100000)
  if(item.links!==undefined){
   requireValid(Array.isArray(item.links)&&item.links.length<=10)
   row.links=item.links.map(link=>{
    requireValid(['kw','kg','tx'].includes(link?.source)&&typeof link.sourceId==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(link.sourceId))
    const key=linkKey(link)
    requireValid(!bindings.has(key))
    bindings.add(key)
    return {source:link.source,sourceId:link.sourceId}
   })
  }
  return row
 })
}

export function indexCatalogue(transport,config){
 const {root,tracks,updated}=config
 const files=new Map(),links=new Map()
 const songs=tracks.map(item=>{
  const {title,artist,duration,format,size,year,bitRate}=item
  const album=item.album||'授权曲库'
  const id='svc-'+hash(root,item.id),artistId='svcr-'+hash(root,artist),albumId='svca-'+hash(root,artist,album)
  const song={id,artistId,albumId,parent:albumId,title,displayTitle:title+' 〔授权曲库〕',artist,album,
   duration,size,year,bitRate,suffix:format,contentType:types[format],type:'music',isDir:false,source:'service',created:updated}
  files.set(id,item)
  for(const link of item.links||[])links.set(linkKey(link),song)
  return song
 })
 return {transport,config,songs,files,links,summary:{root,count:songs.length,updated}}
}

export async function probeTrack(transport,item){
 if(!item)return
 const signal=AbortSignal.timeout(9000)
 const request=options=>new Request('https://probe.invalid/',{...options,signal})
 try{
  const head=await transport.stream(request({method:'HEAD'}),item)
  if(head.status!==200||head.body||Number(head.headers.get('Content-Length'))!==item.size)throw Error()
  const bytes=Math.min(item.size,4096)
  const part=await transport.stream(request({headers:{Range:'bytes=0-'+(bytes-1)}}),item)
  if(part.status!==206){await part.body?.cancel();throw Error()}
  if((await part.arrayBuffer()).byteLength!==bytes)throw Error()
 }catch{throw Error('PROBE_FAILED')}
}

// Only a validated, successfully persisted snapshot may replace the active index.
// A later disconnect or replacement invalidates every earlier in-flight refresh.
export function authorizedService({saved,open,persist,remove}){
 let active=null,generation=0
 if(saved){
  try{
   const transport=serviceTransport(saved,open)
   const updated=new Date(saved.updated).toISOString()
   active=indexCatalogue(transport,{root:transport.root,token:saved.token,updated,tracks:validateCatalogue(saved)})
  }catch{/* Keep the other libraries usable when this configuration is damaged. */}
 }
 async function manage(action,service){
  if(action==='disconnectService'){
   generation++
   remove()
   active=null
   return {service:null,message:'已断开授权音乐服务。收藏和歌单记录已保留。'}
  }
  const testing=action==='testService'
  const revision=testing?generation:++generation
  if(action==='refreshService'){
   if(!active)throw Error('NO_SERVICE')
   service=active.config
  }
  const {root,token}=service||{}
  const transport=serviceTransport({root,token},open)
  const tracks=validateCatalogue(await transport.catalog())
  const check=()=>{if(!testing&&generation!==revision)throw Error('SUPERSEDED')}
  check()
  await probeTrack(transport,tracks[0])
  check()
  const info=tracks.length?'共 '+tracks.length+' 首，第一首的文件信息和分段读取通过。':'清单为空，尚未验证音频读取。'
  if(testing)return {message:info+'测试未保存设置。'}
  const config={root:transport.root,token,updated:new Date().toISOString(),tracks}
  const next=indexCatalogue(transport,config)
  persist(config)
  active=next
  return {service:next.summary,message:(action==='refreshService'?'已刷新。':'已连接并启用。')+info}
 }
 async function stream(request,id){
  const item=active?.files.get(id)
  if(!item)return null
  // Subsonic form POST only carries the local login and item ID. Never forward it.
  const range=request.headers.get('Range')
  const req=new Request('https://stream.invalid/',{method:request.method==='HEAD'?'HEAD':'GET',
   headers:range?{Range:range}:{},signal:request.signal})
  try{return await active.transport.stream(req,item)}catch{
   return new Response(null,{status:502,headers:{'Cache-Control':'private, no-store'}})
  }
 }
 return {manage,stream,get summary(){return active?.summary??null},tracks:()=>active?.songs??[],
  match:row=>row&&active?.links.get(linkKey(row))}
}
