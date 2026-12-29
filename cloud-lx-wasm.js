import {circuitSnapshot} from './diagnostics.js'
// QuickJS WASM runtime for Cloudflare Workers (workerd).
// Uses RELEASE_SYNC with a statically bundled .wasm module (no eval/new Function/worker_threads).
import {newQuickJSWASMModule,RELEASE_SYNC,newVariant} from 'quickjs-emscripten'
import wasmModule from './node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm'

let cachedModulePromise=null
function getModule(){
 if(!cachedModulePromise){
  const variant=newVariant(RELEASE_SYNC,{wasmModule})
  cachedModulePromise=newQuickJSWASMModule(variant)
 }
 return cachedModulePromise
}

const qualities=['128k','320k','flac','flac24bit']
const platforms=['kw','tx','kg','wy']
const blockedHost=/^(?:localhost|.*\.local|.*\.internal|0\.\d+\.\d+\.\d+|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|169\.254\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[::1\])$/i

export function isSafePublicHttpUrl(value){
 if(typeof value!=='string'||value.length>4096||!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value))return false
 if(/[\s\u0000-\u001f\u007f\\]/.test(value))return false
 try{
  const u=new URL(value)
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return false
  if(blockedHost.test(u.hostname))return false
  if(!u.hostname.includes('.')&&!u.hostname.startsWith('['))return false
  return true
 }catch{return false}
}

export function scriptInfo(script){
 const head=String(script||'').slice(0,4096).match(/^\s*\/\*[\s\S]*?\*\//)?.[0].slice(0,-2)||''
 const lines=head.split(/\r?\n/).map(line=>line.replace(/^[\s/*]+/,''))
 const tag=key=>lines.find(line=>line.startsWith('@'+key+' '))?.slice(key.length+2).trim().replace(/[\x00-\x1f\x7f]/g,'').slice(0,256)||''
 return {name:tag('name'),version:tag('version'),author:tag('author'),description:tag('description'),homepage:tag('homepage')}
}

const bootstrap=`
((input,metadata)=>{
 'use strict'
 const parse=JSON.parse,encode=JSON.stringify
 const data=parse(input),inspecting=data===null,event=data?.event,maxRequests=data?.maxRequests||24
 const qualities=${JSON.stringify(qualities)}
 const has=Object.hasOwn,isArray=Array.isArray
 const own=(obj,key)=>{const d=obj==null?undefined:Object.getOwnPropertyDescriptor(obj,key);return d&&has(d,'value')?d.value:undefined}
 function declares(sources,platform){
  const decl=own(sources,platform),actions=own(decl,'actions')
  if(!isArray(actions)||actions.length>128)return 0
  let ok=false
  for(let i=0;i<actions.length;i++)if(own(actions,i)==='musicUrl')ok=true
  if(!ok)return 0
  const vals=own(decl,'qualitys')
  if(vals===undefined)return 1
  if(!isArray(vals)||vals.length>128)return 0
  let mask=0
  for(let i=0;i<vals.length;i++){
   const v=own(vals,i)
   for(let j=0;j<4;j++)if(v===qualities[j])mask|=1<<j
  }
  return mask
 }
 const timers=Object.create(null),queue=Object.create(null),GuestError=Error
 let handler,started=false,blocked=false,answer,serial=0,clock=0,issued=0,completed=0
 const deny=()=>{blocked=true;throw null}
 function timer(repeat,fn,delay=0,...args){
  if(typeof fn!=='function'||++serial>256)deny()
  const wait=Math.max(0,+delay||0)
  timers[serial]={fn,args,due:clock+wait,repeat:repeat?Math.max(1,wait):0}
  return serial
 }
 globalThis.setTimeout=timer.bind(null,false)
 globalThis.setInterval=timer.bind(null,true)
 globalThis.clearTimeout=globalThis.clearInterval=id=>{delete timers[id]}
 globalThis.queueMicrotask=fn=>{Promise.resolve().then(fn)}
 globalThis.window=globalThis
 globalThis.console=Object.freeze({log(){},info(){},warn(){},error(){},debug(){}})
 globalThis.lx=Object.freeze({
  env:'desktop',version:'2.0.0',currentScriptInfo:Object.freeze(parse(metadata)),
  EVENT_NAMES:Object.freeze({request:'request',inited:'inited',updateAlert:'updateAlert'}),
  on(type,fn){if(type==='request'&&typeof fn==='function')handler=fn},
  send(type,value){
   if(type!=='inited')return
   if(!value||typeof value!=='object'||(has(value,'status')&&own(value,'status')!==true))deny()
   if(inspecting){
    const sources=own(value,'sources')
    if(answer!==undefined)deny()
    const mask=declares(sources,'kw')|(declares(sources,'tx')<<4)|(declares(sources,'kg')<<8)|(declares(sources,'wy')<<12)
    if(!mask)deny()
    answer=encode(mask)
   }
  },
  request(url,options,callback){
   if(!started||typeof url!=='string'||typeof callback!=='function'||issued>=maxRequests)deny()
   let packet
   try{packet=encode({__proto__:null,url,options:options===undefined?{}:options})}catch{deny()}
   if(packet.length>32768)deny()
   const id=++issued
   queue[id]={packet,callback}
   return ()=>{delete queue[id]}
  }
 })
 async function invoke(){
  try{
   const value=await handler(event)
   if(typeof value!=='string'||value.length>4096)deny()
   answer=encode(value)
  }catch{blocked=true}
 }
 return function step(response){
  if(blocked)throw null
  if(response!==undefined){
   const slot=queue[completed]
   delete queue[completed]
   if(slot){
    const reply=parse(response)
    if(reply===null)slot.callback(new GuestError('LX_REJECTED'))
    else slot.callback(null,reply,reply.body)
   }
   return
  }
  if(answer!==undefined&&handler)return answer
  if(!inspecting&&!started&&handler){started=true;invoke();return}
  while(completed<issued){
   const pending=queue[++completed]
   if(pending)return 'Q'+pending.packet
  }
  let next
  for(const id in timers)if(!next||timers[id].due<timers[next].due)next=id
  if(!next||timers[next].due>1000)throw null
  const t=timers[next]
  clock=t.due
  if(t.repeat)t.due+=t.repeat
  else delete timers[next]
  t.fn(...t.args)
 }
})`

function unwrap(res){
 if(res.error){res.error.dispose();throw Error('LX_WASM_ERROR')}
 return res.value
}

const hostCircuit=new Map()
export function getHostCircuit(){return circuitSnapshot(hostCircuit)}
let onCircuitTrip=null
export function setCircuitTripHandler(fn){onCircuitTrip=typeof fn==='function'?fn:null}
export function hydrateHostCircuit(entries){
 const now=Date.now()
 for(const {host,skipUntil} of (entries||[])){
  if(host&&skipUntil>now)hostCircuit.set(String(host).toLowerCase(),{fails:3,skipUntil:Number(skipUntil)})
 }
}
function circuitBlocked(host){
 const entry=hostCircuit.get(host)
 if(!entry)return false
 if(entry.skipUntil>Date.now())return true
 if(entry.skipUntil>0)hostCircuit.delete(host)
 return false
}
function recordHostOutcome(host,{hard=false,soft=false,ok=false}={}){
 if(!host)return
 if(ok){hostCircuit.delete(host);return}
 if(hard){
  const skipUntil=Date.now()+10*60*1000
  hostCircuit.set(host,{fails:3,skipUntil})
  if(hostCircuit.size>100)hostCircuit.delete(hostCircuit.keys().next().value)
  if(onCircuitTrip)try{onCircuitTrip(host,skipUntil)}catch{}
  return
 }
 if(soft){
  const cur=hostCircuit.get(host)||{fails:0,skipUntil:0}
  const fails=cur.fails+1
  hostCircuit.set(host,{fails,skipUntil:fails>=2?Date.now()+3*60*1000:0})
 }
}
export function resetHostCircuit(){hostCircuit.clear()}

async function performHostRequest(packet,{fetchImpl=fetch,timeoutMs=2500}={}){
 const {url,options={}}=JSON.parse(packet)
 if(!isSafePublicHttpUrl(url))return null
 const host=new URL(url).hostname.toLowerCase()
 if(circuitBlocked(host))return {__circuitOpen:true}
 const method=String(options.method||'GET').toUpperCase()
 if(!['GET','HEAD','POST'].includes(method))return null
 const headers=new Headers()
 if(options.headers&&typeof options.headers==='object'){
  for(const [k,v] of Object.entries(options.headers)){
   if(typeof v==='string'&&!/^(?:host|cookie|authorization|content-length|connection|origin|referer)$/i.test(k))headers.set(k,v)
   else if(/^referer$/i.test(k)&&typeof v==='string'&&/^https?:\/\//i.test(v))headers.set('referer',v)
  }
 }
 if(!headers.has('user-agent'))headers.set('user-agent','Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
 let body
 if(method==='POST'){
  if(typeof options.body==='string')body=options.body
  else if(options.body&&typeof options.body==='object'){
   body=JSON.stringify(options.body)
   if(!headers.has('content-type'))headers.set('content-type','application/json')
  }else if(options.form&&typeof options.form==='object'){
   body=new URLSearchParams(Object.entries(options.form).map(([k,v])=>[k,String(v??'')])).toString()
   if(!headers.has('content-type'))headers.set('content-type','application/x-www-form-urlencoded')
  }
 }
 const t=Math.max(300,Math.min(5000,Number(options.timeout)||timeoutMs))
 let res
 try{
  res=await fetchImpl(url,{method,headers,body,redirect:'manual',signal:AbortSignal.timeout(t)})
 }catch(e){
  recordHostOutcome(host,{soft:true})
  throw e
 }
 if(res.status>=520&&res.status<=526)recordHostOutcome(host,{hard:true})
 else if(res.status>=500)recordHostOutcome(host,{soft:true})
 const safeHeaders={}
 for(const k of ['content-type','content-length','accept-ranges','content-range','location']){
  const val=res.headers.get(k)
  if(val&&(k!=='location'||isSafePublicHttpUrl(new URL(val,url).href))){
   safeHeaders[k]=k==='location'?new URL(val,url).href:val
  }
 }
 if(method==='HEAD'||(res.status>=300&&res.status<400)){
  await res.body?.cancel().catch(()=>{})
  if(res.status<400)recordHostOutcome(host,{ok:true})
  return {statusCode:res.status,headers:safeHeaders,body:''}
 }
 const ct=(safeHeaders['content-type']||'').toLowerCase()
 const isMedia=/^(?:audio\/|application\/ogg|application\/octet-stream|binary\/octet-stream)/.test(ct)||headers.has('range')
 if(isMedia){
  const reader=res.body?.getReader()
  if(!reader)return {statusCode:res.status,headers:safeHeaders,body:''}
  const chunks=[]
  let total=0
  while(total<256){
   const {done,value}=await reader.read()
   if(done)break
   const slice=value.subarray(0,256-total)
   chunks.push(slice)
   total+=slice.byteLength
  }
  await reader.cancel().catch(()=>{})
  const merged=new Uint8Array(total)
  let off=0
  for(const c of chunks){merged.set(c,off);off+=c.byteLength}
  let bin=''
  for(let i=0;i<merged.length;i++)bin+=String.fromCharCode(merged[i])
  if(res.status<400)recordHostOutcome(host,{ok:true})
  return {statusCode:res.status,headers:safeHeaders,body:bin}
 }
 const text=(await res.text()).slice(0,256*1024)
 let parsed=text
 if(ct.includes('json')){try{parsed=JSON.parse(text)}catch{}}
 if(parsed&&typeof parsed==='object'&&(Number(parsed.code)===407||(typeof parsed.msg==='string'&&/not available in your region/i.test(parsed.msg)))){
  recordHostOutcome(host,{hard:true})
 }else if(res.status<400){
  recordHostOutcome(host,{ok:true})
 }
 return {statusCode:res.status,headers:safeHeaders,body:parsed}
}

function buildMusicInfo(row){
 const seconds=Math.max(0,Math.floor(row.duration||0))
 const refs=row.refs||{}
 const meta={
  songId:row.sourceId,albumName:row.album||'',albumId:refs.albumId,
  ...(refs.rid?{rid:refs.rid}:{}),...(refs.mid?{songmid:refs.mid}:{}),
  ...(refs.numericId?{id:refs.numericId}:{}),...(refs.mediaMid?{strMediaMid:refs.mediaMid}:{}),
  ...(refs.hash?{hash:refs.hash}:{}),...(refs.albumAudioId?{albumAudioId:refs.albumAudioId}:{})
 }
 return {
  ...meta,meta,id:row.source+'_'+row.sourceId,songmid:row.sourceId,source:row.source,
  name:row.title,singer:row.artist,duration:seconds,
  interval:[Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':')
 }
}

export async function describeWasmLX(script){
 if(typeof script!=='string'||!script.trim()||script.length>262144)throw Error('INVALID_SCRIPT')
 const QuickJS=await getModule()
 const rt=QuickJS.newRuntime()
 let ctx,init,arg,step
 try{
  rt.setMemoryLimit(16*1024*1024)
  rt.setMaxStackSize(256*1024)
  const stop=Date.now()+2000
  rt.setInterruptHandler(()=>Date.now()>stop)
  ctx=rt.newContext()
  init=unwrap(ctx.evalCode(bootstrap,'driver.js',{type:'global'}))
  arg=ctx.newString('null')
  const meta=ctx.newString(JSON.stringify({...scriptInfo(script),rawScript:script}))
  try{step=unwrap(ctx.callFunction(init,ctx.undefined,arg,meta))}finally{meta.dispose()}
  unwrap(ctx.evalCode(script,'source.js',{type:'global'})).dispose()
  for(let i=0;i<128&&Date.now()<stop;i++){
   unwrap(rt.executePendingJobs(32))
   if(rt.hasPendingJob())continue
   const out=unwrap(ctx.callFunction(step,ctx.undefined))
   let text
   try{
    if(ctx.typeof(out)!=='string')continue
    text=ctx.getString(out)
   }finally{out.dispose()}
   const mask=JSON.parse(text)
   if(!Number.isInteger(mask)||mask<1||mask>65535)throw Error('INVALID_MASK')
   const sources={}
   for(const [idx,source] of platforms.entries()){
    const q=qualities.filter((_,j)=>mask&(1<<(4*idx+j)))
    if(q.length)sources[source]=q
   }
   const info=scriptInfo(script)
   return {name:info.name||'自定义 LX',version:info.version,sources}
  }
  throw Error('INIT_TIMEOUT')
 }finally{
  step?.dispose();arg?.dispose();init?.dispose();ctx?.dispose();rt.dispose()
 }
}

export async function resolveWasmLX(script,row,{quality='128k',fetchImpl=fetch,maxRequests=24,onTrace=null,timeoutMs=2500}={}){
 if(typeof script!=='string'||!script.trim()||!row?.source||!row?.sourceId)return null
 const QuickJS=await getModule()
 const rt=QuickJS.newRuntime()
 let ctx,init,arg,step,reply
 try{
  rt.setMemoryLimit(16*1024*1024)
  rt.setMaxStackSize(256*1024)
  let deadline=Date.now()+2500
  rt.setInterruptHandler(()=>Date.now()>deadline)
  ctx=rt.newContext()
  const event={source:row.source,action:'musicUrl',info:{type:quality,musicInfo:buildMusicInfo(row)}}
  init=unwrap(ctx.evalCode(bootstrap,'driver.js',{type:'global'}))
  arg=ctx.newString(JSON.stringify({event,maxRequests}))
  const meta=ctx.newString(JSON.stringify({...scriptInfo(script),rawScript:script}))
  try{step=unwrap(ctx.callFunction(init,ctx.undefined,arg,meta))}finally{meta.dispose()}
  unwrap(ctx.evalCode(script,'source.js',{type:'global'})).dispose()
  const wallEnd=Date.now()+9000
  for(let i=0;i<256&&Date.now()<wallEnd;i++){
   unwrap(rt.executePendingJobs(32))
   if(rt.hasPendingJob())continue
   const out=unwrap(ctx.callFunction(step,ctx.undefined,reply??ctx.undefined))
   reply?.dispose();reply=undefined
   let text
   try{
    if(ctx.typeof(out)!=='string')continue
    text=ctx.getString(out)
   }finally{out.dispose()}
   if(text[0]!=='Q'){
    const url=JSON.parse(text)
    return isSafePublicHttpUrl(url)?url:null
   }
   const start=Date.now()
   let hostReply=null,traceErr=null,traceHost='',traceMethod='GET'
   try{
    const pkt=JSON.parse(text.slice(1))
    traceHost=new URL(pkt.url).hostname
    traceMethod=String(pkt.options?.method||'GET').toUpperCase()
   }catch{}
   try{
    const raw=await performHostRequest(text.slice(1),{fetchImpl,timeoutMs})
    if(raw?.__circuitOpen){hostReply=null;traceErr='CIRCUIT_OPEN'}
    else hostReply=raw
   }catch(e){hostReply=null;traceErr=e?.name||e?.message||'ERR'}
   const elapsed=Date.now()-start
   if(onTrace)onTrace({host:traceHost,method:traceMethod,status:hostReply?.statusCode??null,ms:elapsed,ct:hostReply?.headers?.['content-type']||null,err:traceErr})
   deadline+=elapsed
   reply=ctx.newString(JSON.stringify(hostReply))
  }
  return null
 }catch{return null}
 finally{
  reply?.dispose();step?.dispose();arg?.dispose();init?.dispose();ctx?.dispose();rt.dispose()
 }
}
