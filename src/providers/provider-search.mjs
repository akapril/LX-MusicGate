// Public song metadata only. Neither credentials nor caller URLs are forwarded.
import {parseRows} from '../library/lx-import.mjs'
import {mergeSearchRows} from './merge-tracks.js'

const endpoints={
 wy:'https://music.163.com/api/search/get/web?'+new URLSearchParams({csrf_token:'',type:'1',offset:'0',limit:'20'})+'&s=',
 mg:'https://pd.musicapp.migu.cn/MIGUM3.0/v1.0/content/search_all.do?pageNo=1&pageSize=20&searchSwitch=%7B%22song%22%3A1%7D&text=',
 kw:'https://search.kuwo.cn/r.s?ft=music&itemset=web_2013&client=kt&pn=0&rn=20&encoding=utf8&rformat=json&vipver=1&show_copyright_off=1&correct=1&nodjc=1&all=',
 tx:'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=1&n=20&format=json&inCharset=utf8&outCharset=utf-8&w=',
 kg:'https://songsearch.kugou.com/song_search_v2?platform=WebFilter&pagesize=20&page=1&keyword='
}
const maxBytes=512*1024, maxTracks=20, maxActive=9, maxQueued=6, maxCached=90, ttl=180000
const defaultTimeout=1800,graceMs=400,missTtl=15000,maxQueries=200
export function keyword(input){
 if(typeof input!=='string'||input.length>180||/[\p{Cc}\p{Cf}]/u.test(input))return ''
 const q=input.normalize('NFKC').trim().replace(/\s+/gu,' ')
 if(q.length>120||!/[\p{L}\p{N}]/u.test(q))return ''
 if(/[\\/@:=?#%{}]/u.test(q)||/\b(?:bearer|cookie|authorization|token|pass(?:word)?|api[-_ ]?key|secret)\b|密码|口令|密钥/i.test(q))return ''
 if(/(?:^|\s)(?:lx-|local-|kw_|tx_|kg_|wy_|mg_|sk-|ghp_)|\d{8,}|[a-z0-9_-]{28,}|\b\d{1,3}(?:\.\d{1,3}){3}\b/i.test(q))return ''
 if(/[\p{L}\d-]\.[a-z]{2,}(?:\b|$)|\.(?:mp3|m4a|aac|flac|wav|ogg|lxmc|lxlist)$/iu.test(q))return ''
 return q
}

// Kuwo sometimes returns single-quoted JSON. Only translate the string
// delimiters, escaped apostrophes and ampersands. Any executable syntax fails JSON.parse.
export function parseKuwo(text){
 try{return JSON.parse(text)}catch{}
 let quoted=false,json=''
 for(let i=0;i<text.length;i++){
  const ch=text[i]
  if(ch==="'"){quoted=!quoted;json+='"'}
  else if(quoted&&ch==='\\'){
   const next=text[++i]
   json+=(next==="'"||next==='&')?next:'\\'+next
  }else if(ch==='"'){
   if(!quoted)throw Error('Invalid delimiter')
   json+='\\"'
  }else json+=ch
 }
 return JSON.parse(json)
}
const entities={amp:'&',lt:'<',gt:'>',nbsp:' ',quot:'"',apos:"'"}
function label(value){
 if(typeof value!=='string'||value.length>2048)return ''
 const text=value.replace(/\\+(?:&|u0026)/gi,'&').replace(/<\/?em>/gi,'').replace(/&(amp|lt|gt|nbsp|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi,(_,name)=>{
  const n=name.toLowerCase()
  if(n[0]!=='#')return entities[n]
  const code=n.startsWith('#x')?parseInt(n.slice(2),16):Number(n.slice(1))
  return code>0&&code<=0x10ffff&&!(code>=0xd800&&code<=0xdfff)?String.fromCodePoint(code):''
 }).replace(/\s+/gu,' ').trim()
 if(/<[^>]*>|[\p{Cc}\p{Cf}]/u.test(text))throw Error('Invalid label')
 return text
}
function id(value){
 if(typeof value!=='string'&&!Number.isSafeInteger(value))return ''
 return /^[1-9]\d{0,23}$/.test(value)?String(value):''
}
function miguDuration(r){
 const explicit=Number(r.duration??r.length??r.listenUrlDuration)
 if(Number.isFinite(explicit)&&explicit>0)return Math.round(explicit)
 const formats=[...(Array.isArray(r.newRateFormats)?r.newRateFormats:[]),...(Array.isArray(r.rateFormats)?r.rateFormats:[])]
 for(const [type,bps] of [['HQ',40000],['PQ',16000],['LQ',8000]]){
  const hit=formats.find(f=>f?.formatType===type&&f?.fileType==='mp3'&&Number(f.size)>0)
  if(hit){
   const sec=Math.round(Number(hit.size)/bps)
   if(sec>0&&sec<7200)return sec
  }
 }
 return 0
}
function track(source,r){
 if(!r||typeof r!=='object')return
 let row
 if(source==='wy'||source==='mg'){
  const wy=source==='wy'
  const identifier=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)?value:id(value)
  const sourceId=wy?id(r.id):identifier(r.copyrightId)
  const singers=wy?r.artists:r.singers
  const singer=Array.isArray(singers)?singers.slice(0,20).map(s=>label(s?.name)).filter(Boolean).join('、'):label(r.singerName||r.singer)
  const name=label(wy?r.name:r.songName||r.name)
  const album=label(wy?r.album?.name:r.albumName||r.albums?.[0]?.name)
  const duration=wy?Math.round(Number(r.duration)/1000):miguDuration(r)
  if(!sourceId||!name||!singer||(wy&&!(duration>0)))return
  const item=parseRows([{name:'Search',list:[{source,sourceId,name,singer,album,duration}]}])[0].tracks[0]
  item.refs=wy?{wyId:sourceId}:{copyrightId:sourceId,contentId:identifier(r.contentId)}
  return item
 }
 if(source==='kw'){
  if(!id(r.MUSICRID)&&(typeof r.MUSICRID!=='string'||!/^MUSIC_[1-9]\d{0,23}$/.test(r.MUSICRID)))return
  row={rid:r.MUSICRID,name:label(r.SONGNAME),singer:label(r.ARTIST),album:label(r.ALBUM),duration:r.DURATION}
 }else if(source==='tx'){
  if(typeof r.songmid!=='string'||!(/^[A-Za-z0-9]{1,64}$/.test(r.songmid)))return
  row={songmid:r.songmid,songId:id(r.songid),strMediaMid:r.strMediaMid,name:label(r.songname),
   singer:r.singer.slice(0,20).map(s=>label(s.name)).filter(Boolean).join('、'),album:label(r.albumname),duration:r.interval}
 }else{
  const songId=id(r.Audioid)
  if(!songId||typeof r.FileHash!=='string'||!/^[0-9a-f]{32}$/i.test(r.FileHash))return
  row={meta:{songId,hash:r.FileHash,albumAudioId:id(r.MixSongID)||id(r.ID)},name:label(r.SongName),
   singer:label(r.SingerName),album:label(r.AlbumName),duration:r.Duration}
 }
 if(!row.name||!row.singer||!/^\d{1,6}$/.test(row.duration)||Number(row.duration)<=0)return
 return parseRows([{name:'Search',list:[{source,...row}]}])[0].tracks[0]
}
function retryTime(response){
 const raw=response.headers.get('retry-after')||''
 if(!/^\d+$|^[a-z]{3,9}[, ]/i.test(raw))return 0
 const time=/^\d/.test(raw)?Date.now()+Number(raw)*1000:Date.parse(raw)
 return Number.isSafeInteger(time)&&time<=8640000000000000?time:0
}
function rateLimited(data){
 const codes=[data?.code,data?.status,data?.errorCode,data?.error_code]
 if(codes.some(code=>code===429||code==='429'))return true
 const messages=[data?.msg,data?.message,data?.error,data?.errorMsg,data?.error_msg]
 return messages.some(s=>typeof s==='string'&&/(?:请求|访问|操作|搜索|调用)(?:过于|太)?频繁|请求次数过多|请求被限流|too many requests|rate[ _-]?limit(?:ed| exceeded)/i.test(s))
}
function parseData(source,text){
 return source==='kw'?parseKuwo(text):JSON.parse(text)
}
export function collect(source,text,decorate){
 return collectRows(source,parseData(source,text),decorate)
}
function collectRows(source,data,decorate,limited=false){
 const rows=source==='wy'?data.result?.songs:source==='mg'?data.songResultData?.result??data.songResultData?.songs??data.musics:
  source==='kw'?data.abslist:source==='tx'?data.data?.song?.list:data.data?.lists
 if(!Array.isArray(rows)){
  if(limited)return []
  throw Error('Missing results')
 }
 const results=new Map()
 for(const row of rows.slice(0,80)){
  try{
   const item=track(source,row)
   if(item&&!results.has(item.sourceId))results.set(item.sourceId,decorate?decorate(item,row):item)
   if(results.size>=maxTracks)break
  }catch{/* Drop malformed entries without hiding valid siblings. */}
 }
 return [...results.values()]
}
async function readBody(response){
 const mime=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
 const textType=/^(?:text|application)\/(?:plain|json|(?:x-)?javascript)$/.test(mime)
 if(!textType||response.status!==200||response.redirected||Number(response.headers.get('content-length'))>maxBytes){
  await response.body?.cancel()
  throw Error('Unexpected response')
 }
 const decoder=new TextDecoder('utf-8',{fatal:true})
 let size=0,text=''
 for await(const bytes of response.body){
  size+=bytes.byteLength
  if(size>maxBytes)throw Error('Search response too large')
  text+=decoder.decode(bytes,{stream:true})
 }
 return text+decoder.decode()
}

async function providerResponse(source,q,fetchImpl,signal){
 if(!Object.hasOwn(endpoints,source)||!q||keyword(q)!==q)throw Error('Invalid search')
 return fetchImpl(endpoints[source]+encodeURIComponent(q),{
  ...(source==='wy'?{headers:{Referer:'https://music.163.com/'}}:{}),
  redirect:'error',credentials:'omit',signal
 })
}
export async function readProviderText(source,q,fetchImpl,signal){
 return readBody(await providerResponse(source,q,fetchImpl,signal))
}
async function directSearch(source,q,fetchImpl,signal,decorate){
 const response=await providerResponse(source,q,fetchImpl,signal)
 const retryAt=retryTime(response)
 const cooldown=()=>Math.max(Date.now()+30*60*1000,retryAt)
 if(response.status===429||response.status===503&&retryAt){
  response.body?.cancel().catch(()=>{})
  return {items:[],until:cooldown()}
 }
 const data=parseData(source,await readBody(response))
 const limited=rateLimited(data)
 return {items:collectRows(source,data,decorate,limited),until:limited?cooldown():0}
}

// Only promote exact matches. Preserve source order for ties and don't fold
// recording markers away when a user explicitly asks for a live version.
const fold=s=>s.normalize('NFKC').toLowerCase().replace(/[\s()（）【】\[\]]/gu,'')
function rank(rows,query){
 const q=fold(query)
 const exact=[],other=[]
 for(const row of rows){
  const title=fold(row.title),artist=fold(row.artist)
  if(q===title||q===title+artist||q===artist+title)exact.push(row)
  else other.push(row)
 }
 return exact.concat(other)
}

export function createProviderSearch({fetchImpl=globalThis.fetch,timeoutMs=defaultTimeout,decorate,helper,onLimit}={}){
 const cache=new Map(),pending=new Map(),waiting=new Set(),queries=new Map()
 const timeout=Number.isFinite(timeoutMs)?Math.max(1,Math.min(10000,timeoutMs)):defaultTimeout
 let active=0
 async function request(source,q,useHelper){
  const budget=source==='wy'||source==='mg'?Math.min(timeout,1200):timeout
  const end=Date.now()+budget
  // A playlist import may occupy all nine slots briefly. Wait only a fraction
  // of the original budget, then give up instead of adding another full timeout.
  if(active<maxActive)active++
  else{
   const slot=Promise.withResolvers()
   waiting.add(slot)
   const timer=setTimeout(()=>{
    waiting.delete(slot)
    slot.reject(Error('Search busy'))
   },Math.min(250,budget/3))
   try{await slot.promise}finally{clearTimeout(timer)}
  }
  const ctl=new AbortController()
  let timer
  try{
   const remaining=end-Date.now()
   if(remaining<=0)throw Error('Timeout')
   const expire=new Promise((_,reject)=>{
    timer=setTimeout(()=>{ctl.abort();reject(Error('Timeout'))},remaining)
   })
   if(useHelper){
    const parse=text=>collect(source,text,decorate)
    const rows=await Promise.race([helper.search(source,q,ctl.signal,remaining,parse),expire])
    if(rows)return {items:rows}
    ctl.signal.throwIfAborted()
   }
   return await Promise.race([directSearch(source,q,fetchImpl,ctl.signal,decorate),expire])
  }finally{
   clearTimeout(timer)
   const [next]=waiting
   if(next){waiting.delete(next);next.resolve()}
   else active--
  }
 }
 function lookup(source,q,background=false){
  const key=source+':'+q.toLowerCase()
  const saved=cache.get(key)
  if(saved&&saved.expires>Date.now())return saved
  // Relay lookups hide provider throttling. Only coalesce direct requests with each other.
  const useHelper=helper&&!background
  const pendingKey=useHelper?'helper:'+key:key
  if(pending.has(pendingKey))return pending.get(pendingKey)
  if(waiting.size>=maxQueued)return null
  const task=request(source,q,useHelper).then(({items,until})=>{
   if(until){
    // Notify even when no background job is currently attached. Failure to
    // persist the cooldown must never discard usable interactive results.
    try{onLimit?.(source,until)}catch{}
    return {items,until}
   }
   const hit={items,expires:Date.now()+(items.length?ttl:missTtl)}
   cache.delete(key)
   if(cache.size>=maxCached)cache.delete(cache.keys().next().value)
   cache.set(key,hit)
   return hit
  }).catch(()=>null).finally(()=>pending.delete(pendingKey))
  pending.set(pendingKey,task)
  return task
 }
 function results(entry,selected,q){
  // Share one cache entry across permutations without changing tie order.
  const order=selected.join(',')
  if(entry.order===order)return structuredClone(entry.rows)
  const groups=selected.map(s=>entry.groups.get(s)||[])
  const tracks=[]
  for(let i=0;i<maxTracks;i++)for(const rows of groups){
   const item=rows[i]
   if(item)tracks.push(item)
  }
  entry.rows=rank(selected.length>1?mergeSearchRows(tracks):tracks,q)
  entry.order=order
  return structuredClone(entry.rows)
 }
 return async (query,sources=['kw','tx','kg'],options)=>{
  const q=keyword(query)
  if(!q||!Array.isArray(sources))return []
  const selected=[...new Set(sources.filter(s=>typeof s==='string'&&Object.hasOwn(endpoints,s)))]
  if(!selected.length)return []
  // A fill job needs distinct IDs, even when interactive search merges versions.
  if(options?.background){
   const rows=[]
   let received=false
   for(const source of selected){
    if(options.allowed&&!options.allowed())return rows
    const hit=await lookup(source,q,true)
    if(hit?.until)options.onLimit?.(source,hit.until)
    else if(hit){received=true;rows.push(...hit.items)}
   }
   if(!received)throw Error('Search unavailable')
   return structuredClone(rows)
  }
  const key=[...selected].sort().join(',')+':'+q.toLowerCase()
  const saved=queries.get(key)
  if(saved?.expires>Date.now())return results(saved,selected,q)
  const entry={groups:new Map(),expires:Date.now()+ttl}
  const ready=Promise.withResolvers()
  let timer,remaining=selected.length
  // Only start the grace period after a useful result. Shared requests keep
  // their own deadlines and late successes enrich subsequent cache hits.
  function grace(){
   // A single warm source can beat every network request by a full window.
   if(remaining>1)timer=setTimeout(ready.resolve,graceMs)
   else ready.resolve()
  }
  const complete=Promise.all(selected.map(async source=>{
   const hit=await lookup(source,q)
   remaining--
   entry.expires=Math.min(entry.expires,hit?.expires??Date.now()+missTtl)
   if(!hit?.items.length)return
   entry.groups.set(source,hit.items)
   entry.order=null
   if(!timer&&remaining)timer=setTimeout(grace,graceMs)
  }))
  await Promise.race([complete,ready.promise])
  clearTimeout(timer)
  if(!entry.groups.size)return []
  queries.delete(key)
  if(queries.size>=maxQueries)queries.delete(queries.keys().next().value)
  queries.set(key,entry)
  return results(entry,selected,q)
 }
}
