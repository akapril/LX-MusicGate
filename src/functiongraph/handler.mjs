// The same event shape is used by InvokeFunction and an HTTPS APIG trigger.
import {timingSafeEqual} from 'node:crypto'
import {validKey,signature,maxReply,validOperation,playbackAddress} from '../shared/functiongraph-protocol.js'
import {readProviderText,collect} from '../providers/provider-search.mjs'
import {createLXCharts} from '../providers/lx-charts.mjs'
import {createLXExtras} from '../lx/lx-extras.mjs'
import {openPublic} from '../lx/stream-http.mjs'
import {resolveKuwoDirect} from '../lx/stream-port.mjs'

function reply(statusCode,data){
 const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'}
 const body=JSON.stringify({v:1,data:data??null})
 if(Buffer.byteLength(body)>maxReply)return reply(502)
 return {statusCode,headers,isBase64Encoded:false,body}
}

async function execute({op,source,q,id,duration,quality},open,fetchImpl){
 if(op==='ping')return 'pong'
 if(op==='search'){
  const raw=await readProviderText(source,q,fetchImpl,AbortSignal.timeout(1200))
  return collect(source,raw).length?raw:null
 }
 if(op==='chart'){
  const covers=new Map()
  const chart=await createLXCharts({open,primeCover:(row,url)=>covers.set(row.id,url)}).getChart(id)
  if(!chart)return null
  return {id,source:chart.source,updated:chart.updated,coverUrl:chart.coverUrl,
   tracks:chart.tracks.map(row=>({...row,coverUrl:covers.get(row.id)||row.coverUrl||null}))}
 }
 const row={source,sourceId:id,duration,refs:source==='kg'?{hash:id}:{}}
 if(op==='lyrics')return createLXExtras({open}).getLyricText(row)
 if(op==='resolve')return playbackAddress(await resolveKuwoDirect(row,quality,open),quality)
}

export function createHandler({open=openPublic,fetchImpl=globalThis.fetch}={}){
 return async(event,context)=>{
  const key=context?.getUserData?.('LX_FG_KEY')??process.env.LX_FG_KEY
  if(!validKey(key))return reply(503)
  if(event?.httpMethod!=='POST')return reply(405)
  if(typeof event.body!=='string')return reply(400)
  if(event.body.length>8192)return reply(413)
  const body=event.isBase64Encoded?Buffer.from(event.body,'base64').toString('utf8'):event.body
  if(Buffer.byteLength(body)>4096)return reply(413)
  // Ignore unrelated HTTP headers. Duplicated or non-string credentials fail closed.
  const fields=Object.entries(event.headers||{})
  const get=name=>{
   const matches=fields.filter(([key])=>key.toLowerCase()===name)
   if(matches.length===1&&typeof matches[0][1]==='string')return matches[0][1]
  }
  const time=get('x-lx-time'),mac=get('x-lx-signature')
  if(!/^\d{13}$/.test(time)||Math.abs(Date.now()-Number(time))>60000||
   !/^[a-f0-9]{64}$/.test(mac)||!timingSafeEqual(Buffer.from(mac),Buffer.from(signature(key,time,body))))return reply(401)
  let operation
  try{
   operation=JSON.parse(body)
   if(!validOperation(operation))return reply(400)
  }catch{return reply(400)}
  try{
   const signal=AbortSignal.timeout(3500)
   const data=await execute(operation,(url,opts)=>open(url,{...opts,signal}),fetchImpl)
   // Empty search results and missing lyrics are ordinary provider misses.
   const miss=operation.op==='search'||operation.op==='lyrics'
   return reply(data||miss?200:502,data)
  }catch{return reply(502)}
 }
}

export const handler=createHandler()
