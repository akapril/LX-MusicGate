// Optional adapter for a user-supplied LX script. No script is bundled.
// complete its musicUrl flow with the verified edition. No host substitutions.
import {createHash} from 'node:crypto'
import {recording} from './lx-recordings.mjs'
import {selectScript,sample} from './panel-library.mjs'
import {openHttps,mediaRedirectTarget} from './source-import.mjs'

const digest=value=>createHash('sha256').update(value).digest('hex')
const revision='6a967cc7cdccf99c3b9f398a9926ac8fe0a484664c2cbca45918a550a3aa56cc'
// Only the reviewed anonymous HTTPS metadata routes in this revision. Exclude its
// plain HTTP providers, token requests, searches and all arbitrary media URLs.
const routes=new Set(['1dc8a0e4f3b0a3d1661522ccd90a5be2f125aca3e379ebbcefc2983e3d623286',
 '40c3c8ef874afbe263b25ba8ac2a8e524693114046ae57ee44fc86fbffba76f1'])
const qqRoutes=new Set(['3fb2de3818a37713142016f33f247021c81fe9ce29d10a9bcdc4218d06921af0',
 '9330701d0d1061a0be99addaa26e20a80f1088a76a23a48caf22dee876b3c305'])
const approved='https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg'
// The media host is pinned separately from the JSON services. Check only
// the HEAD response. A third-party copy must identify the exact reviewed file.
const mirror='a2efb079a678fa7d67e9a499faa2fbcdf451451af8dab52c7a45527895c58ef8'
// Only this observed HTTPS destination may receive an additional HEAD.
const finalOrigin='e5260fb42ea42ebaf5ded647835dd231f20f093a01edbf864af909e3466ad457'
const originalHash='DSd96WnOApWZI+wy/ZSJemeRzxg/2VQZjV4CFm42+wQ='
export function verifiedEdition(h,canonical=false){
 const type=h['content-type']?.split(';')[0]
 if(!['audio/ogg','application/ogg'].includes(type)||h['content-length']!=='1943425'||
   (h['content-encoding']&&h['content-encoding']!=='identity'))return false
 return canonical||h['content-digest']==='sha-256=:'+originalHash+':'||h.digest==='SHA-256='+originalHash
}
function mediaURL(value,terminal=false){
 if(value===approved)return true
 if(typeof value!=='string'||value.length>2048||/[^!-~]|\\|%0[aAdD]/.test(value))return false
 let u
 try{u=new URL(value)}catch{return false}
 return !u.username&&!u.password&&!u.hash&&u.protocol==='https:'&&u.href===value&&digest(u.origin)===(terminal?finalOrigin:mirror)
}
const [catalogEntry]=sample({tracks:()=>[]})
const fail=()=>{throw Error('LX_RESOLVER_UNAVAILABLE')}
export const supportsAggregate=config=>config?.mode==='lx'&&typeof config.script==='string'&&digest(config.script)===revision
function validRequest(entry,key,p){
 const keys=[...p.keys()].join()
 if(entry.source==='tx')return qqRoutes.has(key)&&keys==='mid,quality'&&
   p.get('mid')===entry.sourceId&&p.get('quality')==='6'
 if(!routes.has(key)||p.get('source')!==entry.source||p.get('songmid')!==entry.sourceId||p.get('quality')!=='128k')return false
 if(entry.source==='kg')return keys==='source,quality,songmid,albumId,mainHash,hash'&&
   p.get('hash')===entry.refs.hash&&p.get('mainHash')===entry.refs.hash&&p.get('albumId')===''
 return entry.source==='kw'&&keys==='source,name,singer,songmid,interval,albumName,quality'&&
   p.get('name')===entry.title&&p.get('singer')===entry.artist&&p.get('albumName')===''&&p.get('interval')==='02:20'
}
const messages={
 ready:'洛雪脚本返回了已核验的公版录音，支持 302 直连。',
 unverified:'洛雪接口返回了地址，但无法核验对应录音，未跳转。',
 unavailable:'本次未取得可用的播放地址，请稍后重试。'
}
const result=status=>({status,id:status==='ready'?'live-1910':null,message:messages[status]})

async function metadata(open,value,source){
 const response=await open(value,{method:'GET',headers:{Accept:'application/json','User-Agent':'LX-Subsonic/0.9 (metadata only)'},timeoutMs:3200})
 try{
  if(response.statusCode!==200||!/^application\/json(?:;|$)/i.test(response.headers['content-type']||'')||
    Number(response.headers['content-length'])>65536)fail()
  const parts=[]
  let size=0
  for await(const part of response){
   size+=part.length
   if(size>65536)fail()
   parts.push(part)
  }
  const data=JSON.parse(Buffer.concat(parts).toString('utf8'))
  if(source!=='tx'&&Number(data?.code)!==200)fail()
  const link=source==='tx'?(data?.data?.music||data?.music||data?.url||data?.data?.url):(data.url||data.data?.url)
  if(typeof link!=='string'||!link)fail()
  return link
 }finally{response.destroy()}
}

async function checkHead(open,value){
 const head=(address,inspectAudioLocation)=>open(address,{method:'HEAD',headers:{Accept:'audio/ogg,application/ogg'},timeoutMs:2650,inspectAudioLocation})
 let final=value,r=await head(value,true)
 try{
  if([302,303,307].includes(r.statusCode)){
   try{final=mediaRedirectTarget(r)}catch{return {reason:'redirect'}}
   if(value===final||!mediaURL(final,true))return {reason:'redirect'}
   r.destroy()
   r=await head(final,false)
  }
  if(r.statusCode!==200)return {reason:'response'}
  if(!verifiedEdition(r.headers,final===approved)){
   return {reason:r.headers['content-type']?.split(';')[0]==='audio/mpeg'?'mp3':'edition'}
  }
  return {final,headers:{'content-type':r.headers['content-type'],'content-length':r.headers['content-length']}}
 }finally{r.destroy()}
}

export async function resolveAggregate(script,row,open=openHttps){
 const entry=recording(row)
 if(!entry||!supportsAggregate({mode:'lx',script}))return null
 const issued=new Set(),checked=new Map(),seen=new Set()
 let unknown=false,selected,reason
 const port={
  async approveUrl(value){
   if(!checked.has(value))fail()
   selected=value
   return 'live-1910'
  },
  async request(value,opts){
  if(issued.has(value)&&opts.method==='HEAD'){
   const verified=await checkHead(open,value)
   if(!verified.final){reason=verified.reason;fail()}
   checked.set(value,verified.final)
   return {statusCode:200,headers:verified.headers,body:''}
  }
  const url=new URL(value),p=url.searchParams,key=digest(url.origin+url.pathname)
  if(opts.method!=='GET'||url.protocol!=='https:'||seen.has(key)||url.password||url.username||url.hash||
    !validRequest(entry,key,p))fail()
  seen.add(key)
  const link=await metadata(open,value,entry.source)
  unknown=true
  if(!mediaURL(link))fail()
  issued.add(link)
  return {statusCode:200,headers:{'content-type':'application/json'},body:{code:200,url:link}}
 }}
 // Pass only the reviewed public metadata. No playlist name, account,
 // local file ID, credentials or user-supplied attributes leave this process.
 const id=await selectScript(script,entry,undefined,{quality:'128k',port})
 const location=checked.get(selected||approved)
 if(id==='live-1910'&&location)return {...result('ready'),location}
 if(reason){
  const failure={...result('unverified'),reason}
  if(reason==='mp3')failure.message='洛雪返回了 MP3，无法确认是已核验的公版录音。'
  if(reason==='redirect')failure.message='洛雪返回了无法核验的跳转地址。'
  return failure
 }
 return result(unknown?'unverified':'unavailable')
}

export function aggregateRedirect({getConfig,open,enabled,persist}){
 const cached=new Map()
 let epoch=0,lastConfig,available=false
 function reset(){cached.clear();epoch++}
 function state(){
  const config=getConfig()
  if(lastConfig!==config){lastConfig=config;available=supportsAggregate(config)}
  return {lxRedirectAvailable:available,lxRedirect:available&&enabled}
 }
 async function lookup(row,test=false){
  const entry=recording(row)
  if(!entry||!(test?state().lxRedirectAvailable:state().lxRedirect))return null
  const gen=epoch,key=entry.source+':'+entry.sourceId
  const previous=cached.get(key)
  if(!test&&previous?.until>Date.now())return previous.work
  const work=resolveAggregate(getConfig().script,entry,open).then(value=>gen===epoch?value:result('unavailable'))
  if(test)return work
  const slot={work,until:Date.now()+25000}
  cached.set(key,slot)
  const value=await work
  if(!value?.id)slot.until=Date.now()+3000
  return value
 }
 function set(value){
  if(typeof value!=='boolean'||value&&!state().lxRedirectAvailable)return null
  persist(value)
  enabled=value
  reset()
  return state()
 }
 return {state,reset,set,lookup,test:()=>lookup(catalogEntry,true)}
}
