import {createHash} from 'node:crypto'
import {createInvocation,invocationBody} from './functiongraph-invoke.js'
import {importAddress} from '../lx/lx-scripts.js'
import {validKey,signature,maxReply,validOperation,playbackAddress} from './functiongraph-protocol.js'

// Only operators supply the HTTPS endpoint. Do not follow redirects or carry
// any headers from the Subsonic request across the service boundary.
function endpoint(value){
 if(typeof value!=='string'||!value.startsWith('https://')||/[?#]/.test(value))return null
 try{
  const url=new URL(importAddress(value))
  if(!/^[a-z0-9.-]+\.[a-z]+$/i.test(url.hostname))return null
  return url.href
 }catch{return null}
}

const noMatch=Symbol('no match')
async function readReply(res,invocation){
 const limit=invocation?maxReply*2+4096:maxReply
 const code=res.headers.get('x-func-err-code')
 const failed=invocation&&((code&&code!=='0')||/^(true|1)$/i.test(res.headers.get('x-is-func-err')))
 const mime=res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
 if(failed||res.status!==200||res.redirected||mime!=='application/json'||!res.body||Number(res.headers.get('content-length'))>limit){
  await res.body?.cancel()
  return null
 }
 const decoder=new TextDecoder('utf8',{fatal:true})
 let text='',size=0
 for await(const chunk of res.body){
  size+=chunk.byteLength
  if(size>limit)return null
  text+=decoder.decode(chunk,{stream:true})
 }
 const raw=JSON.parse(text+decoder.decode())
 const reply=invocation?invocationBody(raw):raw
 if(reply?.v!==1)return null
 return reply.data===null?noMatch:reply.data
}

const label=v=>typeof v==='string'&&v.length<=512&&!/[\x00-\x1f\x7f]/.test(v)?v.trim():''
function chartResult(id,data){
 const source=id.split('-')[1]
 if(data?.id!==id||data.source!==source||!Array.isArray(data.tracks)||data.tracks.length>100||
    typeof data.updated!=='string'||!Number.isFinite(Date.parse(data.updated)))return null
 const updated=new Date(data.updated).toISOString(),tracks=[]
 for(const item of data.tracks){
  const sourceId=item?.sourceId,title=label(item?.title),artist=label(item?.artist)
  if(!title||!artist||item.source!==source||typeof sourceId!=='string'||!/^[a-z0-9]{1,64}$/i.test(sourceId))continue
  const raw=item.refs,refs={}
  if(source==='kw'||source==='wy'){
   if(!/^\d{1,24}$/.test(sourceId))continue
   refs[source==='kw'?'rid':'wyId']=sourceId
  }else if(source==='kg'){
   if(!/^[a-f0-9]{32}$/i.test(raw?.hash))continue
   refs.hash=raw.hash.toUpperCase()
   if(/^\d{1,24}$/.test(raw.albumAudioId))refs.albumAudioId=String(raw.albumAudioId)
  }else{
   refs.mid=sourceId
   if(/^\d{1,24}$/.test(raw?.numericId))refs.numericId=String(raw.numericId)
   if(typeof raw?.mediaMid==='string'&&/^[a-z0-9]{1,64}$/i.test(raw.mediaMid))refs.mediaMid=raw.mediaMid
  }
  const key=createHash('sha256').update(JSON.stringify([source,sourceId])).digest('hex').slice(0,32)
  tracks.push({id:'lx-'+key,source,sourceId,title,artist,album:label(item.album),duration:seconds(item),refs,coverUrl:endpoint(item.coverUrl)})
 }
 return tracks.length?{id,source,updated,comment:updated.slice(0,10)+' 更新',coverUrl:endpoint(data.coverUrl),tracks}:null
}

const seconds=row=>Number.isFinite(row.duration)?Math.max(0,Math.min(604800,Math.round(row.duration))):0
function songId(row){
 const field={kw:'rid',kg:'hash',tx:'mid',wy:'wyId'}[row.source]
 return String(row.refs?.[field]||row.sourceId||'')
}

export function createFunctionGraph(env,fetchImpl=(url,opts)=>fetch(url,opts)){
 const direct=env?.LX_FG_URN||env?.LX_FG_AK||env?.LX_FG_SK
 const invocation=direct?createInvocation(env):null
 const url=direct?invocation?.url:endpoint(env?.LX_FG_URL),key=env?.LX_FG_KEY
 if(!url||!validKey(key))return null
 let requests=0,hits=0,fallbacks=0,failures=0,until=0
 async function request(operation,ms,parse,signal,force=false){
  const input={v:1,...operation}
  if(signal?.aborted||!validOperation(input)||ms<=0||(!force&&until>Date.now()))return null
  const body=JSON.stringify(input),time=String(Date.now())
  const ctl=new AbortController()
  const stop=()=>ctl.abort()
  signal?.addEventListener('abort',stop,{once:true})
  const expired=new Promise(resolve=>ctl.signal.addEventListener('abort',()=>resolve(null),{once:true}))
  const timer=setTimeout(stop,ms)
  requests++
  try{
   const load=async()=>{
    const headers={'Content-Type':'application/json','X-LX-Time':time,'X-LX-Signature':signature(key,time,body)}
    const payload=invocation?JSON.stringify({httpMethod:'POST',isBase64Encoded:false,body,headers}):body
    const response=await fetchImpl(url,{method:'POST',redirect:'manual',signal:ctl.signal,
     body:payload,headers:invocation?invocation.sign(payload,time):headers})
    const data=await readReply(response,invocation)
    if(data===noMatch)return noMatch
    return data!=null&&!ctl.signal.aborted?parse(data):null
   }
   const result=await Promise.race([load().catch(()=>null),expired])
   if(signal?.aborted)return null
   if(result===noMatch){failures=0;fallbacks++;return null}
   if(result!=null){
    hits++
    failures=0
    until=0
    return result
   }
   fallbacks++
   if(++failures>=3){until=Date.now()+30000;failures=0}
   return null
  }finally{
   clearTimeout(timer)
   signal?.removeEventListener('abort',stop)
  }
 }
 return {
  scope:createHash('sha256').update(url).digest('hex').slice(0,16),
  stats:()=>({requests,hits,fallbacks,remainingMs:Math.max(0,until-Date.now())}),
  ping:force=>request({op:'ping'},4000,value=>value==='pong'?value:null,undefined,force),
  search:(source,q,signal,remaining,parse)=>request({op:'search',source,q},Math.floor(remaining/2),data=>{
   if(typeof data!=='string'||new TextEncoder().encode(data).byteLength>512*1024)return null
   const rows=parse(data)
   return rows.length?rows:null
  },signal),
  chart:id=>request({op:'chart',id},2200,data=>chartResult(id,data)),
  lyrics:row=>request({op:'lyrics',source:row.source,id:songId(row),duration:seconds(row)},1500,
   data=>typeof data==='string'&&data.trim()&&data.length<=256*1024&&!/^\s*</.test(data)?data:null),
  resolve:(row,quality,signal)=>request({op:'resolve',source:row.source,id:songId(row),duration:seconds(row),quality},1200,
   data=>playbackAddress(data,quality),signal)
 }
}

export async function probeFunctionGraph(helper){
 const start=Date.now()
 const available=await helper?.ping(true)==='pong'
 return {ok:true,available,ms:Date.now()-start}
}
