import {timingSafeEqual} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {openDatabase} from './standalone-db.mjs'
import {allow,inputHeaders,outputHeaders,maxMessage,readLimited,selectHeaders} from './standalone-wire.js'
import {signature,validKey,playbackAddress} from '../shared/functiongraph-protocol.js'
import {resolveKuwoDirect} from '../lx/stream-port.mjs'

function reply(statusCode,data=null){
 return {statusCode,isBase64Encoded:false,headers:{'Content-Type':'application/json'},body:JSON.stringify({v:1,data})}
}
function verify(headers,key,body){
 const matches=name=>Object.entries(headers||{}).filter(([k])=>k.toLowerCase()===name)
 const times=matches('x-lx-time'),macs=matches('x-lx-signature')
 if(times.length!==1||macs.length!==1)return false
 const time=times[0][1],mac=macs[0][1]
 return typeof time==='string'&&/^\d{13}$/.test(time)&&Math.abs(Date.now()-Number(time))<=60000&&
  typeof mac==='string'&&/^[a-f0-9]{64}$/.test(mac)&&timingSafeEqual(Buffer.from(mac),Buffer.from(signature(key,time,body)))
}
async function builtin(row){
 const track=[row,...(row.alts||[])].find(r=>r.source==='kw')
 if(!track)return null
 const result=playbackAddress(await resolveKuwoDirect(track),'auto')
 return result&&{...result,src:'kw'}
}

export function createService({app,schema,file}){
 let connection
 return async(event,context)=>{
  const read=k=>context?.getUserData?.(k)??process.env[k]
  const key=read('LX_FG_KEY'),pass=read('MUSIC_PASS')
  if(!validKey(key)||!pass)return reply(503)
  if(event?.httpMethod!=='POST'||typeof event.body!=='string')return reply(400)
  if(event.body.length>maxMessage)return reply(413)
  const raw=event.isBase64Encoded?Buffer.from(event.body,'base64').toString('utf8'):event.body
  if(!verify(event.headers,key,raw))return reply(401)
  let req
  try{
   const msg=JSON.parse(raw)
   if(msg?.v!==1)return reply(400)
   if(msg.op==='ping')return reply(200,'pong')
   const url=new URL(msg.url)
   if(msg.op!=='http'||url.protocol!=='https:'||!allow(url,msg.method))return reply(400)
   const headers=selectHeaders(new Headers(msg.headers),inputHeaders)
   if(headers.origin&&headers.origin!==url.origin)return reply(403)
   req=new Request(url,{method:msg.method,headers,body:msg.method==='POST'?Buffer.from(msg.payload,'base64'):undefined})
  }catch{return reply(400)}
  try{
   connection??=openDatabase(file,schema)
   const tasks=[]
   let audio
   const ctx={
    waitUntil(p){tasks.push(Promise.resolve(p).catch(()=>{}))},
    builtin,
    forwardAudio(url){audio=url;return new Response(null)}
   }
   const res=await app.fetch(req,{DB:connection.db,MUSIC_PASS:pass,standalone:true},ctx)
   // Event functions cannot rely on background work after returning.
   while(tasks.length)await Promise.all(tasks.splice(0))
   if(audio)return reply(200,{audio})
   const headers=selectHeaders(res.headers,outputHeaders)
   const bytes=req.method==='HEAD'?null:await readLimited(res)
   return reply(200,{status:res.status,headers,payload:bytes?.toString('base64')||''})
  }catch(error){return reply(error instanceof RangeError?413:502)}
 }
}
