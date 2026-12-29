// This module is also the entry point of a disposable execution thread.
// QuickJS receives no Node bindings, module loader, files or HTTP client.
import {isMainThread,parentPort,workerData,Worker} from 'node:worker_threads'
import {getQuickJS} from 'quickjs-emscripten'

const approved=new Map([
 ['https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg','live-1910'],
 ['https://upload.wikimedia.org/wikipedia/commons/c/cd/MeekerBallGame.ogg','live']
])
const reject=()=>{throw Error('LX_REJECTED')}
const platforms=['kw','tx','kg']
const qualities=['128k','320k','flac','flac24bit']
export function scriptInfo(script){
 const head=script.slice(0,4096).match(/^\s*\/\*[\s\S]*?\*\//)?.[0].slice(0,-2)||''
 const lines=head.split(/\r?\n/).map(line=>line.replace(/^[\s/*]+/,''))
 const tag=key=>lines.find(line=>line.startsWith('@'+key+' '))?.slice(key.length+2).trim().replace(/[\x00-\x1f\x7f]/g,'').slice(0,256)||''
 return {name:tag('name'),version:tag('version'),author:tag('author'),description:tag('description'),homepage:tag('homepage')}
}
const metadata=['songmid','songId','strMediaMid','id','rid','hash','albumId','albumMid','albumAudioId','albumName','interval','duration','singer','name','localId']
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const own=(v,key)=>v==null?undefined:Object.getOwnPropertyDescriptor(v,key)?.value
function fields(obj,keys){
 const safe={}
 for(const key of keys){
  const v=own(obj,key)
  if((typeof v==='string'&&v.length<=1024)||Number.isFinite(v))safe[key]=v
 }
 return safe
}
function track(source,info){
 const meta=own(info,'meta')
 const top=fields(info,metadata),nested=fields(meta,metadata)
 const list=[],map={}
 const qualityKeys=['size','hash','bitrate','fileSize','strMediaMid']
 for(const obj of [info,meta]){
  const items=own(obj,'qualitys')??own(obj,'types')
  if(Array.isArray(items)){
   if(items.length>32)reject()
   for(const item of items){
    const type=typeof item==='string'?item:own(item,'type')
    if(qualities.includes(type)&&!list.some(q=>q.type===type))list.push({type,...fields(item,qualityKeys)})
   }
  }
  for(const key of ['_qualitys','_types']){
   for(const type of qualities){
    const item=own(own(obj,key),type)
    if(record(item)&&!map[type])map[type]=fields(item,qualityKeys)
   }
  }
 }
 for(const {type,...detail} of list)map[type]={...detail,...map[type]}
 for(const type of Object.keys(map))if(!list.some(q=>q.type===type))list.push({type,...map[type]})
 const aliases={source,qualitys:list,_qualitys:map,types:list,_types:map}
 return {...nested,...top,...aliases,meta:{...top,...nested,...aliases}}
}

// The private driver and its state live entirely inside QuickJS. Timers advance
// virtual time in due order. No guest callbacks cross the host boundary.
const bootstrap=`
((input,metadata)=>{
 'use strict'
 const parse=JSON.parse,encode=JSON.stringify
 const data=parse(input),inspecting=data===null,event=data?.event,canRequest=data?.canRequest,maxRequests=data?.maxRequests||8
 const qualities=`+JSON.stringify(qualities)+`
 const describe=Object.getOwnPropertyDescriptor,isArray=Array.isArray
 const has=Object.hasOwn
 const own=(obj,key)=>{
  const descriptor=obj==null?undefined:describe(obj,key)
  return descriptor&&has(descriptor,'value')?descriptor.value:undefined
 }
 function declares(sources,platform){
  const declaration=own(sources,platform)
  const actions=own(declaration,'actions')
  if(!isArray(actions)||actions.length>128)return 0
  let supported=false
  for(let i=0;i<actions.length;i++)if(own(actions,i)==='musicUrl')supported=true
  if(!supported)return 0
  const values=own(declaration,'qualitys')
  if(values===undefined)return 1
  if(!isArray(values)||values.length>128)return 0
  let mask=0
  for(let i=0;i<values.length;i++){
   const value=own(values,i)
   for(let j=0;j<4;j++)if(value===qualities[j])mask|=1<<j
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
    const mask=declares(sources,'kw')|(declares(sources,'tx')<<4)|(declares(sources,'kg')<<8)
    if(!mask)deny()
    answer=encode(mask)
   }
  },
  request(url,options,callback){
   if(!started||!canRequest||typeof url!=='string'||typeof callback!=='function'||issued>=maxRequests)deny()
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
   const {callback}=queue[completed]
   delete queue[completed]
   const reply=parse(response)
   if(reply===null)callback(new GuestError('LX_REJECTED'))
   else callback(null,reply,reply.body)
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

// Never inspect, dump, log or stringify a guest exception in the host.
function unwrap(result){
 if(result.error){result.error.dispose();reject()}
 return result.value
}

async function runGuest({script,input}){
 const engine=await getQuickJS()
 const rt=engine.newRuntime()
 let ctx,init,arg,step,reply
 try{
  rt.setMemoryLimit(16*1024*1024)
  rt.setMaxStackSize(256*1024)
  let stop=performance.now()+150
  rt.setInterruptHandler(()=>performance.now()>stop)
  ctx=rt.newContext()
  init=unwrap(ctx.evalCode(bootstrap,'driver.js',{type:'global'}))
  arg=ctx.newString(input)
  const metadata=ctx.newString(JSON.stringify({...scriptInfo(script),rawScript:script}))
  try{step=unwrap(ctx.callFunction(init,ctx.undefined,arg,metadata))}
  finally{metadata.dispose()}
  unwrap(ctx.evalCode(script,'source.js',{type:'global'})).dispose()
  for(let i=0;i<256&&performance.now()<stop;i++){
   unwrap(rt.executePendingJobs(32))
   if(rt.hasPendingJob())continue
   const answer=unwrap(ctx.callFunction(step,ctx.undefined,reply??ctx.undefined))
   reply?.dispose()
   reply=undefined
   let text
   try{
    if(ctx.typeof(answer)!=='string')continue
    text=ctx.getString(answer)
   }finally{answer.dispose()}
   if(text[0]!=='Q')return JSON.parse(text)
   if(input==='null'||Buffer.byteLength(text)>32769)reject()
   const start=performance.now()
   const response=await new Promise(resolve=>{
    parentPort.once('message',resolve)
    parentPort.postMessage({request:text.slice(1)})
   })
   stop+=performance.now()-start
   reply=ctx.newString(response)
  }
  reject()
 }finally{
  reply?.dispose()
  step?.dispose()
  arg?.dispose()
  init?.dispose()
  ctx?.dispose()
  rt.dispose()
 }
}

if(!isMainThread&&workerData?.task==='lx-resolve-v1'){
 runGuest(workerData).then(result=>parentPort.postMessage({result}),()=>parentPort.postMessage(null))
}

// The host supplies both authorization policies. Validate structure here and
// leave the connected library's exact origin and resource checks to the host.
function webAddress(value){
 if(typeof value!=='string'||value.length>4096||!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value)||
  /[\s\\\u0000-\u001f\u007f]/.test(value))reject()
 const parsed=new URL(value)
 if(!parsed.hostname||parsed.username||parsed.password)reject()
 return value
}
function checkData(value,depth=0){
 if(depth>10)reject()
 if(value===null||typeof value==='boolean'||typeof value==='string'||Number.isFinite(value))return
 if(typeof value!=='object')reject()
 for(const [key,item] of Object.entries(value)){
  if(['__proto__','prototype','constructor'].includes(key))reject()
  checkData(item,depth+1)
 }
}
function parseRequest(packet){
 const {url,options}=JSON.parse(packet)
 webAddress(url)
 if(!record(options))reject()
 checkData(options)
 for(const key of Object.keys(options))if(!['method','headers','timeout','body','form','formData'].includes(key))reject()
 const method=options.method??'GET'
 if(typeof method!=='string'||!/^(GET|HEAD|POST)$/i.test(method))reject()
 options.method=method.toUpperCase()
 if(options.timeout!==undefined&&(!Number.isInteger(options.timeout)||options.timeout<=0||options.timeout>10000))reject()
 if(options.headers!==undefined){
  if(!record(options.headers)||Object.keys(options.headers).length>32)reject()
  for(const [key,value] of Object.entries(options.headers)){
   if(!/^[a-z0-9-]{1,64}$/i.test(key)||/^(?:host|cookie|authorization|connection|content-length|transfer-encoding|upgrade|te|trailer|forwarded|via|expect|set-cookie|proxy-.*|x-forwarded-.*)$/i.test(key)||
      typeof value!=='string'||value.length>4096||/[\u0000-\u001f\u007f]/.test(value))reject()
  }
 }
 const payload=['body','form','formData'].filter(key=>Object.hasOwn(options,key))
 if(payload.length>1||(payload.length&&options.method!=='POST'))reject()
 for(const key of payload)if(!record(options[key])&&!(key==='body'&&typeof options.body==='string'))reject()
 return {url,options}
}
function serializeResponse(reply){
 const {statusCode,headers={},body}=reply
 if(!Number.isInteger(statusCode)||statusCode<100||statusCode>599||!record(headers))reject()
 const safe={}
 for(const [key,value] of Object.entries(headers)){
  if(/^(content-type|content-length|content-language|date|last-modified|cache-control|accept-ranges|content-range)$/i.test(key)&&typeof value==='string'&&value.length<=4096&&!/[\r\n]/.test(value))safe[key.toLowerCase()]=value
  else if(/^location$/i.test(key)&&typeof value==='string'&&value.length<=4096&&/^https?:\/\//i.test(value)&&!/[\s\u0000-\u001f\u007f]/.test(value))safe.location=value
 }
 const data=JSON.stringify({statusCode,headers:safe,body:body??null})
 if(Buffer.byteLength(data)>256*1024)reject()
 checkData(JSON.parse(data))
 return data
}
async function identify(result,{allowedIds,approveUrl}){
 if(approved.has(result))return approved.get(result)
 const local=typeof result==='string'&&/^library:\/\/track\/(local-[A-Za-z0-9_-]{1,96})$/.exec(result)
 if(local&&Array.isArray(allowedIds)&&allowedIds.includes(local[1]))return local[1]
 if(!approveUrl)reject()
 const id=await approveUrl(webAddress(result))
 if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(id))reject()
 return id
}
let running=0
function isolated(script,input,capabilities){
 // esbuild bundles the server under dist/. The child loads this module alone,
 // never the HTTP server, so it cannot inherit its credentials or open ports.
 const file=new URL(import.meta.url.endsWith('/lx-runtime.mjs')?'./lx-runtime.mjs':'../lx-runtime.mjs',import.meta.url)
 return new Promise(resolve=>{
  const thread=new Worker(file,{
   workerData:{task:'lx-resolve-v1',script,input},execArgv:[],env:{},
   resourceLimits:{maxOldGenerationSizeMb:32,maxYoungGenerationSizeMb:8,stackSizeMb:2},
   stdout:true,stderr:true
  })
  let done=false,waiting=false,workLeft=2000,ioLeft=12000,start=performance.now()
  let timer=setTimeout(()=>finish(null),workLeft)
  function finish(value){
   if(done)return
   done=true
   clearTimeout(timer)
   thread.terminate().then(()=>resolve(value),()=>resolve(null))
  }
  // Account for all host callbacks against one shared I/O deadline. A request
  // never resets the guest's execution budget or the worker's wall clock.
  function switchBudget(toIO){
   const now=performance.now()
   if(waiting)ioLeft-=now-start
   else workLeft-=now-start
   if(ioLeft<=0||workLeft<=0)reject()
   waiting=toIO
   start=now
   clearTimeout(timer)
   timer=setTimeout(()=>finish(null),waiting?ioLeft:workLeft)
  }
  async function receive(message){
   if(done)return
   if(!message||waiting)reject()
   if(input==='null'){
    finish(message.result)
    return
   }
   switchBudget(true)
   if(Object.hasOwn(message,'result')){
    const id=await identify(message.result,capabilities)
    if(performance.now()-start>=ioLeft)reject()
    finish(id)
    return
   }
   if(!capabilities.request)reject()
   const {url,options}=parseRequest(message.request)
   let reply
   try{reply=await capabilities.request(url,options)}
   catch{reply=null}
   if(done)return
   const text=reply===null?'null':serializeResponse(reply)
   switchBudget(false)
   thread.postMessage(text)
  }
  thread.stdout.resume()
  thread.stderr.resume()
  thread.on('message',message=>receive(message).catch(()=>finish(null)))
  thread.once('error',()=>finish(null))
  // The final approval promise may still be running after the worker exits.
  thread.once('exit',code=>{if(code!==0||!waiting)finish(null)})
 })
}

async function execute(script,input,capabilities){
 if(typeof script!=='string'||!script.trim()||Buffer.byteLength(script)>256*1024||script.includes('\0'))reject()
 if(running>=8)reject()
 running++
 try{
  return await isolated(script,input,capabilities)
 }catch{reject()}
 finally{running--}
}

export async function resolveLX(script,options){
 try{
  const {source,musicInfo,allowedIds=[],quality='128k',maxRequests=8}=options
  const request=own(options,'request'),approveUrl=own(options,'approveUrl')
  if((request!==undefined&&typeof request!=='function')||(approveUrl!==undefined&&typeof approveUrl!=='function'))reject()
  if(!Number.isInteger(maxRequests)||maxRequests<1||maxRequests>32)reject()
  if(typeof source!=='string'||!/^[A-Za-z0-9_-]{1,32}$/.test(source)||!record(musicInfo)||!qualities.includes(quality))reject()
  const event={source,action:'musicUrl',info:{type:quality,musicInfo:track(source,musicInfo)}}
  const input=JSON.stringify({event,canRequest:!!request,maxRequests})
  if(Buffer.byteLength(input)>16384)reject()
  const id=await execute(script,input,{request,approveUrl,allowedIds})
  if(typeof id!=='string')reject()
  return {id}
 }catch{reject()}
}

export async function describeLX(script){
 const mask=await execute(script,'null')
 if(!Number.isInteger(mask)||mask<1||mask>4095)reject()
 const result={}
 for(const [i,source] of platforms.entries()){
  const supported=qualities.filter((_,j)=>mask&(1<<(4*i+j)))
  if(supported.length)result[source]=supported
 }
 return result
}

export async function inspectLX(script){
 return Object.keys(await describeLX(script))
}
