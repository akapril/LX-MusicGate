// Only project known fields. Never retain raw resolver errors, URLs or headers.
export function label(value){
 if(typeof value!=='string'||/[<>=?@\\/\r\n]|\b(?:token|cookie|pass(?:word)?|bearer|authorization|https?)\b|\w+\.\w{2,}\b/i.test(value))return ''
 return value.slice(0,120)
}
function hostname(url){
 try{return new URL(url).hostname}catch{return ''}
}
export function failure(error){
 return /timeout|timed out|abort/i.test([error?.name,error?.code,error?.message].join(' '))?'timeout':'unavailable'
}
export function circuitSnapshot(map){
 const now=Date.now(),items=[]
 for(const [host,{fails,skipUntil}] of map){
  if(skipUntil&&skipUntil<=now){map.delete(host);continue}
  if(hostname('https://'+host)===host)items.push({host,fails,remainingMs:Math.max(0,skipUntil-now)})
 }
 return items
}
export function createHistory(){
 const logs=[]
 function record(row,start,{url,mode,reason='',ok=!!url}){
  const at=Date.now()
  const entry={at,title:label(row?.title),source:label(row?.source),ok,mode:label(mode),reason:label(reason),host:hostname(url),ms:at-start}
  logs.unshift(entry)
  if(logs.length>50)logs.pop()
  return entry
 }
 return {record,read:()=>logs.slice()}
}

// One bounded, anonymous sample per LX stream start, regardless of resolver fan-out.
export function createPlaybackStats(now=Date.now){
 const limit=200,samples=[]
 async function measure(req,play){
  const sample={}
  const range=req.headers.get('range')
  if(req.method==='HEAD'||!new URL(req.url).pathname.match(/\/stream(?:\.view)?$/)||
     (range&&!/^bytes=0-\d*$/i.test(range.trim())))return play(sample)
  const start=now()
  let response
  try{
   response=await play(sample)
   return response
  }finally{
   const status=response?.status
   if(!req.signal.aborted&&status!==499&&status!==416){
    const redirect=status===302,ok=redirect||status===200||status===206
    samples.push({ms:Math.max(0,now()-start),ok,redirect,cache:ok&&!!sample.cacheHit,
     fallback:ok&&!!sample.fallback,retried:!!sample.retried})
    if(samples.length>limit)samples.shift()
   }
  }
 }
 function snapshot(){
  const total=samples.length,times=samples.map(s=>s.ms).sort((a,b)=>a-b)
  const count=key=>samples.filter(s=>s[key]).length
  const successes=count('ok')
  return {limit,total,successes,failures:total-successes,redirects:count('redirect'),
   cacheHits:count('cache'),fallbacks:count('fallback'),retries:count('retried'),
   avgMs:total?Math.round(times.reduce((sum,ms)=>sum+ms,0)/total):null,
   p95Ms:times[Math.ceil(total*.95)-1]??null}
 }
 return {measure,snapshot}
}
export function audioDetails(url,status,type){
 const path=new URL(url).pathname
 const ext=/\.(mp3|mp4|m4a|aac|flac|wav|opus|ogg|oga|ape|wma)$/i.exec(path)?.[1]?.toLowerCase()||''
 const mime=String(type||'').split(';')[0].trim().toLowerCase()
 const contentType=/^(audio\/(mpeg|mp3|mp4|aac|x-m4a|flac|x-flac|wav|x-wav|opus|ogg|x-ogg|webm)|application\/(ogg|octet-stream))$/.test(mime)?mime:''
 return {url,status,ext,contentType}
}
export async function probeTrack(query,search,check,history){
 const start=Date.now()
 let rows=[],result={reason:'no-match'}
 try{
  if(label(query).trim()){
   if(!search)result={reason:'unavailable'}
   else rows=await search(query.trim().slice(0,160),['kw','tx','kg'])
  }
  if(rows.length)result=await check(rows[0])
 }catch(error){result={reason:failure(error)}}
 const {at,...summary}=history.record(rows[0],start,{...result,ok:!!result.ok,mode:'probe'})
 return {...summary,artist:label(rows[0]?.artist),matchedCount:rows.length,ext:result.ext||'',contentType:result.contentType||'',status:Number.isInteger(result.status)?result.status:0}
}
