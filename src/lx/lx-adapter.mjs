import {createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import {indexCatalogue,validateCatalogue,probeTrack} from '../library/authorized-service.mjs'
import {span} from '../library/service-transport.mjs'
import {sourceIndex} from '../library/lx-sources.mjs'
import {describeScript,selectScript,publicId} from './panel-library.mjs'

const mime={mp3:'audio/mpeg',m4a:'audio/mp4',flac:'audio/flac',wav:'audio/wav',ogg:'audio/ogg',opus:'audio/ogg',aac:'audio/aac'}
const safe={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}
const empty=(status,extra)=>new Response(null,{status,headers:{...safe,...extra}})
const digest=value=>createHash('sha256').update(value).digest()
const fail=message=>{throw new Error(message)}
const linkOf=row=>({source:row.source,sourceId:row.sourceId})
const key=row=>row.source+':'+row.sourceId
const itemId=row=>'lx-'+digest(key(row)).toString('hex').slice(0,32)
const root='lx-adapter:v1'
const fields=['auto','128k','320k','flac','flac24bit']

// The guest supplies a track selection, never a response URL or a credential.
// A snapshot contains stable handles only. Re-check each file on playback.
export function createLXAdapter({saved,persist,remove,collections,localLibrary,getLibrary,publicTrack,streamPublic}){
 let active=null,job=null
 async function readFile(req,binding){
  const {id,ref}=binding
  if(id.startsWith('local-'))return localLibrary.stream(req,id)
  if(id.startsWith('dav-')&&ref)return getLibrary().stream(req,id,ref)
  if(id==='live'||id==='live-1910')return streamPublic(req,id)
  return null
 }
 function snapshot(config){
  const {updated,token,fallback,bindings}=config
  if(typeof token!=='string'||!/^[0-9a-f]{64}$/.test(token)||typeof fallback!=='boolean'||!Number.isFinite(Date.parse(updated)))fail('INVALID')
  const tracks=validateCatalogue(config)
  if(!tracks.length||bindings.length!==tracks.length)fail('INVALID')
  if(Buffer.byteLength(JSON.stringify({tracks}))>4194304)fail('CATALOG_INVALID')
  const refs=new Map()
  for(const [i,item] of tracks.entries()){
   const binding=bindings[i]
   if(item.links?.length!==1||itemId(item.links[0])!==item.id||typeof binding?.id!=='string')fail('INVALID')
   refs.set(item.id,binding)
  }
  async function stream(req,item){
   const range=req.headers.get('range'),part=span(range,item.size)
   if(!part)return empty(416,{'Content-Range':'bytes */'+item.size})
   const {first,last}=part,method=req.method==='HEAD'?'HEAD':'GET'
   const expected=range===null?null:'bytes '+first+'-'+last+'/'+item.size
   const length=String(last-first+1)
   const request=new Request('https://library.invalid/stream',{method,signal:req.signal,
    headers:expected?{Range:'bytes='+first+'-'+last}:{}})
   let result
   try{
    result=await readFile(request,refs.get(item.id))
    if(!result)return empty(404)
    const type=result.headers.get('content-type')?.split(';')[0]?.toLowerCase()
    if(result.status!==(expected?206:200)||result.headers.get('content-length')!==length||
       result.headers.get('content-range')!==expected||
       !(type===mime[item.format]||(item.format==='ogg'&&type==='application/ogg'))||
       (method==='GET'&&!result.body)||(method==='HEAD'&&result.body)){
     await result.body?.cancel()
     return empty(502)
    }
    return new Response(result.body,{status:result.status,headers:{...safe,'Content-Type':mime[item.format],
     'Content-Length':length,'Accept-Ranges':'bytes',...(expected?{'Content-Range':expected}:{})}})
   }catch{await result?.body?.cancel().catch(()=>{});return empty(502)}
  }
  // A disconnected or replaced WebDAV account must disappear from the catalog,
  // including linked playlist matches. A fresh login to the same library restores them.
  let cached,owner
  function view(){
   const library=getLibrary()
   if(owner!==library||!cached){
    const visible=tracks.filter(item=>{
     const binding=refs.get(item.id)
     return !binding.id.startsWith('dav-')||library.ownsReference(binding.ref)
    })
    const index=indexCatalogue({stream},{root,tracks:visible,updated})
    cached={index,items:new Map(visible.map(item=>[item.id,item])),json:JSON.stringify({tracks:visible}),
     summary:{count:visible.length,updated,fallback},stream,token}
    owner=library
   }
   return cached
  }
  function publicTarget(id){
   const item=view().index.files.get(id)
   const target=item&&refs.get(item.id)?.id
   return target==='live'||target==='live-1910'?target:null
  }
  return {view,stream,token,publicTarget}
 }
 if(saved)try{active=snapshot(saved)}catch{/* Invalid state must not affect the other libraries. */}

 async function request(req){
  const current=active?.view()
  if(!current)return empty(404)
  const bearer=/^Bearer ([0-9a-f]{64})$/i.exec(req.headers.get('Authorization')||'')
  if(!bearer||!timingSafeEqual(Buffer.from(bearer[1]),Buffer.from(current.token)))return empty(401,{'WWW-Authenticate':'Bearer'})
  const url=new URL(req.url)
  if(url.search)return empty(404)
  if(url.pathname==='/v1/tracks'){
   if(req.method!=='GET')return empty(405,{Allow:'GET'})
   return new Response(current.json,{headers:{...safe,'Content-Type':'application/json; charset=utf-8'}})
  }
  const match=/^\/v1\/tracks\/([A-Za-z0-9_-]{1,100})\/stream$/.exec(url.pathname)
  const item=match&&current.items.get(match[1])
  if(!item)return empty(404)
  if(!['GET','HEAD'].includes(req.method))return empty(405,{Allow:'GET, HEAD'})
  return current.stream(req,item)
 }

 async function convert(row,local,script,profile,quality,fallback,library){
  let target=null
  if(profile.sources[row.source]){
   target=await selectScript(script,row,local?.id,{profile,quality,library})
  }
  let file,ref
  if(target&&target===local?.id)file=local
  else if(target&&target===publicId(row))file=publicTrack(target)
  else if(target?.startsWith('dav-')){
   ref=library.reference(target)
   if(ref){
    const response=await library.stream(new Request('https://library.invalid/stream',{method:'HEAD'}),target,ref)
    if(response?.status===200&&row.duration>0){
     file={id:target,suffix:ref.path.split('.').at(-1).toLowerCase(),duration:row.duration,
      size:Number(response.headers.get('content-length'))}
    }
   }
  }
  const usedFallback=!file&&fallback&&!!local
  if(usedFallback){file=local;ref=null}
  if(!file)return null
  const raw={id:itemId(row),links:[linkOf(row)],title:row.title,artist:row.artist||file.artist||'未知歌手',
   duration:file.duration,size:file.size,format:file.suffix}
  if(row.album||file.album)raw.album=row.album||file.album
  if(file.year>=1000&&file.year<=9999)raw.year=file.year
  if(file.bitRate>=1&&file.bitRate<=100000)raw.bitRate=file.bitRate
  const [track]=validateCatalogue({tracks:[raw]})
  return {track,binding:{id:file.id,...(ref?{ref}:{})},usedFallback}
 }

 async function build(task,{script,quality='auto',fallback=false,action}){
  if(typeof script!=='string'||!script.trim()||Buffer.byteLength(script)>262144||typeof fallback!=='boolean'||!fields.includes(quality))fail('ADAPTER_INPUT')
  const library=getLibrary()
  function check(){
   if(task!==job||getLibrary()!==library||Date.now()-task.lastSeen>60000)fail('SUPERSEDED')
  }
  let profile
  try{profile=await describeScript(script)}catch{fail('ADAPTER_INPUT')}
  const rows=collections?.adapterTracks?.()||[]
  if(!rows.length)fail('ADAPTER_EMPTY')
  if(rows.length>5000)fail('ADAPTER_LIMIT')
  const local=sourceIndex(localLibrary.tracks())
  const tracks=[],bindings=[],counts=new Map()
  for(const row of rows)counts.set(key(row),(counts.get(key(row))||0)+1)
  let matched=0
  task.total=rows.length
  for(const row of rows){
   check()
   // The v1 key cannot distinguish two versions of the same platform ID.
   if(counts.get(key(row))===1){
    const file=local(row)
    let result
    try{result=await convert(row,file,script,profile,quality,fallback,library)}catch{/* Skip unavailable or malformed media. */}
    if(result){
     tracks.push(result.track)
     bindings.push(result.binding)
     if(result.usedFallback)matched++
    }
   }
   task.done++
  }
  check()
  const report='共 '+rows.length+' 条，脚本解析 '+(tracks.length-matched)+' 首，本机回退 '+matched+' 首，未匹配 '+(rows.length-tracks.length)+' 条。'
  if(!tracks.length)return {ok:false,message:report+'没有可用音频，未更改设置。请核对曲库文件和脚本支持的来源。'}
  const config={tracks,bindings,token:active?.token||randomBytes(32).toString('hex'),updated:new Date().toISOString(),fallback}
  const next=snapshot(config)
  await probeTrack(next,tracks[0])
  check()
  if(action==='testAdapter')return {ok:true,message:report+'第一首分段读取通过，未保存。'}
  persist(config)
  active=next
  return {ok:true,adapter:active.view().summary,message:report+'适配器已启用，在音流搜索「授权曲库」。'}
 }

 // Large libraries may take longer than a browser request. Only a client that
 // continues to poll can keep a conversion alive. Never expose script errors.
 const messages={
  ADAPTER_EMPTY:'请先导入洛雪歌单，或将搜索结果加入收藏或歌单。',
  ADAPTER_LIMIT:'已保存的洛雪记录超过 5000 条，无法生成完整清单。',
  ADAPTER_INPUT:'请检查自定义 LX 脚本、平台声明和播放音质。',
  SUPERSEDED:'适配任务已变更，请重新测试。',
  PROBE_FAILED:'第一首的文件信息或分段读取失败，原设置未变。',
  CATALOG_INVALID:'生成的清单超过 4 MiB 或字段无效，原设置未变。'
 }
 function status(task){
  return task.result||{ok:true,pending:task.id,message:'正在适配，已检查 '+task.done+' / '+task.total+' 条。'}
 }
 async function manage(data){
  if(data.action==='disconnectAdapter'){
   job=null
   remove()
   active=null
   return {ok:true,adapter:null,message:'已停用适配器并删除适配清单及令牌。原歌单已保留。'}
  }
  if(data.action==='adapterProgress'){
   if(!job||data.pending!==job.id)return {ok:false,message:messages.SUPERSEDED}
   job.lastSeen=Date.now()
   return status(job)
  }
  const task=job={id:randomBytes(16).toString('hex'),done:0,total:0,lastSeen:Date.now()}
  const work=build(task,data).then(result=>{task.result=result},error=>{
   task.result={ok:false,message:Object.hasOwn(messages,error.message)?messages[error.message]:'适配失败，原设置未变。'}
  })
  let timer
  try{await Promise.race([work,new Promise(resolve=>{timer=setTimeout(resolve,8000)})])}
  finally{clearTimeout(timer)}
  return status(task)
 }
 return {
  manage,request,publicTarget:id=>active?.publicTarget(id),get summary(){return active?.view().summary??null},
  tracks:()=>active?.view().index.songs||[],match:row=>row&&active?.view().index.links.get(key(row)),
  stream(req,id){
   const item=active?.view().index.files.get(id)
   return item?active.stream(req,item):null
  }
 }
}
