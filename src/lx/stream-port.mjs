import {randomBytes} from 'node:crypto'
import {circuitSnapshot} from '../shared/diagnostics.js'
import {openPublic,parsePublicUrl,sanitizeHeaders,isRedirect,readLimited,isAudioMime,isOggStream} from './stream-http.mjs'

const maxMetaBytes=256*1024
const maxProbeBytes=64*1024

function encodeBody(options){
 if(options.body!==undefined){
  if(typeof options.body==='string')return {data:Buffer.from(options.body,'utf8')}
  if(Buffer.isBuffer(options.body))return {data:options.body}
  return {data:Buffer.from(JSON.stringify(options.body),'utf8'),type:'application/json'}
 }
 if(options.form&&typeof options.form==='object'){
  const params=new URLSearchParams()
  for(const [k,v] of Object.entries(options.form))if(v!=null)params.append(k,String(v))
  return {data:Buffer.from(params.toString(),'utf8'),type:'application/x-www-form-urlencoded'}
 }
 return null
}

// Host failures are shared by the direct resolver and all script requests.
const hostCircuit=new Map()
export function getHostCircuit(){return circuitSnapshot(hostCircuit)}
export function resetHostCircuit(){hostCircuit.clear()}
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
  hostCircuit.set(host,{fails:3,skipUntil:Date.now()+10*60*1000})
  if(hostCircuit.size>100)hostCircuit.delete(hostCircuit.keys().next().value)
  return
 }
 if(soft){
  const cur=hostCircuit.get(host)||{fails:0,skipUntil:0}
  const fails=cur.fails+1
  hostCircuit.set(host,{fails,skipUntil:fails>=2?Date.now()+3*60*1000:0})
 }
}

export async function resolveKuwoDirect(row,quality='auto',open=openPublic,signal){
 if(row?.source!=='kw')return null
 const rid=row?.refs?.rid||row?.sourceId
 if(!/^\d+$/.test(String(rid||'')))return null
 if(circuitBlocked('nmobi.kuwo.cn'))return null
 const brMap={'128k':['128kmp3'],'320k':['320kmp3'],'flac':['2000kflac'],'flac24bit':['2000kflac'],'auto':['320kmp3','128kmp3']}
 const list=brMap[quality]||brMap.auto
 const fetchBr=async br=>{
  const u='https://nmobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayerhd_ar_1.1.4.5_tianbao_T1A_qirui.apk&type=convert_url_with_sign&rid='+encodeURIComponent(rid)+'&br='+br
  let res
  try{
   res=await open(u,{method:'GET',headers:{'User-Agent':'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36'},timeoutMs:1800,signal})
   if(signal?.aborted)return null
   if(res.statusCode!==200){
    if(res.statusCode>=520&&res.statusCode<=526)recordHostOutcome('nmobi.kuwo.cn',{hard:true})
    else if(res.statusCode>=500)recordHostOutcome('nmobi.kuwo.cn',{soft:true})
    return null
   }
   const buf=await readLimited(res,16*1024)
   const d=JSON.parse(buf.toString('utf8'))
   if(Number(d?.code)===407||(typeof d?.msg==='string'&&/not available in your region/i.test(d.msg))){
    recordHostOutcome('nmobi.kuwo.cn',{hard:true})
    return null
   }
   if(d?.code!=null&&Number(d.code)!==200)return null
   if(d?.data?.rid&&String(d.data.rid)!==String(rid))return null
   if(d?.data?.duration&&Number(d.data.duration)<30&&Number(row.duration)>=45)return null
   const raw=d?.data?.url||d?.url||d?.data?.surl||''
   if(typeof raw!=='string'||isOggStream('',raw))return null
   parsePublicUrl(raw)
   recordHostOutcome('nmobi.kuwo.cn',{ok:true})
   return {url:raw,quality:br==='2000kflac'?'flac':br==='320kmp3'?'320k':'128k'}
  }catch{
   if(!signal?.aborted)recordHostOutcome('nmobi.kuwo.cn',{soft:true})
   return null
  }finally{res?.destroy?.()}
 }
 if(list.length===1)return fetchBr(list[0])
 const p320=fetchBr('320kmp3')
 const p128=fetchBr('128kmp3')
 let t
 const fast320=await Promise.race([p320,new Promise(r=>{t=setTimeout(()=>r('TIMEOUT'),250)})]).finally(()=>clearTimeout(t))
 if(fast320&&fast320!=='TIMEOUT')return fast320
 return await Promise.any([p320,p128].map(p=>p.then(v=>v?v:Promise.reject()))).catch(()=>null)
}

export function createLXPort(open=openPublic,onFailure,signal){
 const tokens=new Map()
 return {
  lookup:id=>tokens.get(id)||null,
  async request(url,options={}){
   signal?.throwIfAborted()
   parsePublicUrl(url)
   const host=new URL(url).hostname.toLowerCase()
   if(open===openPublic&&circuitBlocked(host))throw Error('CIRCUIT_OPEN')
   const method=String(options.method||'GET').toUpperCase()
   const headers=sanitizeHeaders(options.headers)
   const encoded=method==='POST'?encodeBody(options):null
   if(encoded?.type&&!headers['content-type'])headers['content-type']=encoded.type
   const timeoutMs=Math.max(500,Math.min(open===openPublic?3000:10000,Number(options.timeout)||3000))
   let res
   try{
    res=await open(url,{method,headers,body:encoded?.data,timeoutMs,signal})
   }catch(e){
    if(signal?.aborted)throw e
    onFailure?.(e)
    if(open===openPublic)recordHostOutcome(host,{soft:true})
    throw e
   }
   try{
    signal?.throwIfAborted()
    if(open===openPublic){
     if(res.statusCode>=520&&res.statusCode<=526)recordHostOutcome(host,{hard:true})
     else if(res.statusCode>=500)recordHostOutcome(host,{soft:true})
    }
    const safeHeaders={}
    for(const key of ['content-type','content-length','content-language','date','last-modified','cache-control','accept-ranges','content-range']){
     if(typeof res.headers[key]==='string')safeHeaders[key]=res.headers[key]
    }
    if(typeof res.headers.location==='string'){
     try{safeHeaders.location=new URL(res.headers.location,url).href}catch{}
    }
    if(method==='HEAD'||isRedirect(res.statusCode)){
     res.destroy()
     if(open===openPublic&&res.statusCode<400)recordHostOutcome(host,{ok:true})
     return {statusCode:res.statusCode,headers:safeHeaders,body:''}
    }
    const isMedia=isAudioMime(safeHeaders['content-type'])||Boolean(headers.range)
    const buf=await readLimited(res,isMedia?maxProbeBytes:maxMetaBytes)
    if(isMedia){
     // Keep response compact inside the QuickJS JSON bridge while preserving
     // leading bytes so validators can reject HTML or empty payloads.
     if(open===openPublic&&res.statusCode<400)recordHostOutcome(host,{ok:true})
     const text=buf.subarray(0,2048).toString('latin1')
     return {statusCode:res.statusCode,headers:safeHeaders,body:text}
    }
    const raw=buf.toString('utf8')
    const ct=String(safeHeaders['content-type']||'').toLowerCase()
    if(ct.includes('json')){
     try{
      const parsed=JSON.parse(raw)
      if(open===openPublic){
       if(parsed&&typeof parsed==='object'&&(Number(parsed.code)===407||(typeof parsed.msg==='string'&&/not available in your region/i.test(parsed.msg)))){
        recordHostOutcome(host,{hard:true})
       }else if(res.statusCode<400)recordHostOutcome(host,{ok:true})
      }
      return {statusCode:res.statusCode,headers:safeHeaders,body:parsed}
     }catch{}
    }
    if(open===openPublic&&res.statusCode<400)recordHostOutcome(host,{ok:true})
    return {statusCode:res.statusCode,headers:safeHeaders,body:raw}
   }finally{res.destroy()}
  },
  async approveUrl(value){
   parsePublicUrl(value)
   const id='lxurl-'+randomBytes(12).toString('hex')
   tokens.set(id,value)
   return id
  }
 }
}
