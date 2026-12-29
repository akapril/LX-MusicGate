// The user connects a WebDAV directory separately. Guests never receive an
// Authorization header, an arbitrary HTTP client or an unfiltered response.
import {createHash} from 'node:crypto'
import {Readable} from 'node:stream'
import {openHttps,mediaRedirectTarget} from '../lx/source-import.mjs'

const unsupported=()=>{throw Error('LIBRARY_UNAVAILABLE')}
const audioTypes={mp3:'audio/mpeg',m4a:'audio/mp4',aac:'audio/aac',flac:'audio/flac',opus:'audio/ogg',ogg:'audio/ogg',wav:'audio/wav'}
const xml='<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
const mediaType=type=>/^audio\/[a-z0-9.+-]+$/.test(type)||['application/octet-stream','application/ogg'].includes(type)
const localRoot='https://library.invalid'
const urlFor=id=>localRoot+'/audio/'+id
function checked(value){
 if(typeof value!=='string'||value.length>2048||!/^https:\/\/[^/?#@]+\//.test(value)||
    /[\\?#\x00-\x20\x7f]|%(?:2f|5c|25|2e)|(?:^|\/)\.{1,2}(?:\/|$)/i.test(value))unsupported()
 const u=new URL(value)
 if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||u.search||
   /[\x00-\x1f\x7f]/.test(decodeURIComponent(u.pathname)))unsupported()
 return u
}
function normalize(input){
 const {username,password,root}=input??{}
 if(typeof username!=='string'||!username.trim()||username.length>256||username.includes(':')||
    typeof password!=='string'||!password||password.length>2048||/[\r\n\0]/.test(username+password))unsupported()
 const base=checked(root.endsWith('/')?root:root+'/')
 if(base.origin===localRoot)unsupported()
 return {root:base.href,username,password}
}
async function bounded(res,limit){
 if(Number(res.headers['content-length'])>limit){res.destroy();unsupported()}
 const chunks=[]
 let size=0
 for await(const chunk of res){
  if((size+=chunk.length)>limit)unsupported()
  chunks.push(chunk)
 }
 return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
}
export function connectedLibrary(input,open=openHttps){
 const account=input?normalize(input):null
 const base=account&&new URL(account.root)
 const handles=new Map()
 const headers=account?{Authorization:'Basic '+Buffer.from(account.username+':'+account.password).toString('base64')}:{}
 function file(url){
  const u=checked(url)
  if(!base||u.origin!==base.origin||!u.pathname.startsWith(base.pathname)||u.pathname.endsWith('/'))unsupported()
  const suffix=u.pathname.split('.').at(-1).toLowerCase()
  if(!Object.hasOwn(audioTypes,suffix)&&suffix!=='json')unsupported()
  return {url:u.href,type:suffix==='json'?'application/json':audioTypes[suffix]}
 }
 // Only file() can create an item. A guest can name a file under the
 // connected root, never a storage host, a bearer URL or forwarding headers.
 async function openMedia(item,method,accept,range,timeoutMs){
  if(item.type==='application/json'||!account||!['HEAD','GET'].includes(method))unsupported()
  const safe={Accept:accept,...(range?{Range:range}:{})}
  const signal=AbortSignal.timeout(timeoutMs)
  const first=await open(item.url,{method,headers:{...headers,...safe},signal,timeoutMs,allowMediaRedirect:true})
  if(first.statusCode<300||first.statusCode>=400)return first
  let target
  try{target=mediaRedirectTarget(first)}finally{first.destroy()}
  // New request even for same-origin moves. No library credentials, guest
  // headers, cookies, referrer, prior response headers or further redirects.
  try{
   const second=await open(target,{method,headers:safe,signal,timeoutMs})
   if(second.statusCode>=300&&second.statusCode<400){second.destroy();unsupported()}
   return second
  }catch{unsupported()}
 }
 async function connect(){
  if(!account)unsupported()
  const res=await open(base.href,{method:'PROPFIND',headers:{...headers,'Content-Type':'application/xml; charset=utf-8','Content-Length':String(Buffer.byteLength(xml)),Depth:'0'},body:xml,timeoutMs:8000})
  if(res.statusCode!==207||!/^((application|text)\/xml)\b/i.test(res.headers['content-type']||'')){res.destroy();unsupported()}
  const body=await bounded(res,65536)
  if(/<!DOCTYPE|<!ENTITY/i.test(body)||!/<(?:[\w.-]+:)?multistatus\b/i.test(body)||
     !/<(?:[\w.-]+:)?collection\b/i.test(body)||!/>\s*HTTP\/[\d.]+ 200\b/i.test(body))unsupported()
  return account
 }
 function forSong(localId){
  const local=typeof localId==='string'&&/^local-[a-zA-Z0-9_-]+$/.test(localId)?localId:null
  async function approveUrl(url){
   if(local&&url===urlFor(local))return local
   const item=file(url)
   if(item.type==='application/json')unsupported()
   const id='dav-'+createHash('sha256').update(item.url).digest('hex')
   if(handles.size>=512)handles.delete(handles.keys().next().value)
   handles.set(id,item)
   return id
  }
  async function request(url,options={}){
   const method=String(options.method||'GET').toUpperCase()
   if(!['GET','HEAD'].includes(method)||options.body!=null||options.form!=null||options.formData!=null)unsupported()
   if(local&&url===localRoot+'/tracks/'+local&&method==='GET'){
    return {statusCode:200,headers:{'content-type':'application/json'},body:{id:local,url:urlFor(local)}}
   }
   if(local&&url===urlFor(local)&&method==='HEAD')return {statusCode:200,headers:{},body:''}
   const item=file(url)
   if(method!=='HEAD'&&item.type!=='application/json')unsupported()
   const json=item.type==='application/json'
   const res=json?await open(item.url,{method,headers:{...headers,Accept:item.type},timeoutMs:5000}):
    await openMedia(item,method,item.type,null,5000)
   const type=(res.headers['content-type']||'').split(';')[0].toLowerCase()
   if(res.statusCode!==200||(json?type!=='application/json':!mediaType(type))){res.destroy();unsupported()}
   const safe={'content-type':item.type}
   if(/^\d+$/.test(res.headers['content-length']))safe['content-length']=res.headers['content-length']
   if(method==='HEAD'){res.destroy();return {statusCode:200,headers:safe,body:''}}
   return {statusCode:200,headers:safe,body:JSON.parse(await bounded(res,65536))}
  }
  return {approveUrl,request}
 }
 // Resolve a saved handle only within the same connected account. The adapter
 // never stores the user's WebDAV password, a temporary redirect, or a raw URL.
 const scope=account&&createHash('sha256').update(JSON.stringify([account.root,account.username])).digest('hex')
 function reference(id){
  const item=handles.get(id)
  if(!item||!account)return null
  return {scope,path:item.url.slice(account.root.length)}
 }
 async function stream(req,id,reference){
  let item=handles.get(id)
  if(reference){
   if(!account||scope!==reference.scope||typeof reference.path!=='string')return null
   try{item=file(account.root+reference.path)}catch{return null}
   if('dav-'+createHash('sha256').update(item.url).digest('hex')!==id)return null
  }
  if(!item||!account)return null
  const range=req.headers.get('range')
  if(range&&!/^bytes=(?:\d+-\d*|-\d+)$/.test(range))return new Response(null,{status:416})
  const method=req.method==='HEAD'?'HEAD':'GET'
  let res
  try{
   res=await openMedia(item,method,'audio/*,application/ogg,application/octet-stream',range,180000)
   const h=res.headers
   const contentType=(h['content-type']||'').split(';')[0].toLowerCase()
   if(res.statusCode===416){res.destroy();return new Response(null,{status:416})}
   if(res.statusCode!==(range?206:200)||!/^\d+$/.test(h['content-length'])||
     (range&&!/^bytes \d+-\d+\/\d+$/.test(h['content-range']))||
     !mediaType(contentType)){
    res.destroy();return null
   }
   const out={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Type':item.type,
    'Content-Length':h['content-length'],'Accept-Ranges':'bytes'}
   if(range)out['Content-Range']=h['content-range']
   if(method==='HEAD')res.destroy()
   return new Response(method==='HEAD'?null:Readable.toWeb(res),{status:res.statusCode,headers:out})
  }catch{res?.destroy();return null}
 }
 return {connect,forSong,stream,reference,ownsReference:ref=>!!scope&&ref?.scope===scope,summary:account?{root:account.root}:null}
}
