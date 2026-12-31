import {stripParens} from '../shared/track-match.js'
import {Buffer} from 'node:buffer'
import {defaultHeaders,readNeteaseLyrics,readNeteaseCover,readNeteaseCovers,neteaseImageUrl} from '../providers/netease-core.js'
import {metadataCache,metadataKey,imageResponse} from '../shared/metadata-cache.js'
import {kuwoLrc,decodeLyricText} from '../shared/lyrics.js'
export {structuredLyrics as parseStructured} from '../shared/lyrics.js'
import {searchProvider} from './search.js'
import {functionGraph} from './functiongraph.js'

const covers=metadataCache({entries:1000,ttl:6*60*60*1000})
const images=metadataCache(),lyrics=metadataCache({bytes:4*1024*1024})
const wyFlights=new Map()

export function clearCoverCache(){
 for(const cache of [covers,images,lyrics])cache.clear()
 wyFlights.clear()
}

async function bounded(res,limit){
 if(!res.ok||!res.body||Number(res.headers.get('content-length'))>limit){
  await res.body?.cancel()
  return null
 }
 const reader=res.body.getReader(),chunks=[]
 let size=0
 for(;;){
  const {value,done}=await reader.read()
  if(done)break
  size+=value.byteLength
  if(size>limit){await reader.cancel();return null}
  chunks.push(value)
 }
 return size?Buffer.concat(chunks,size):null
}
async function json(res){
 const body=await bounded(res,256*1024)
 return body?JSON.parse(body.toString('utf8')):null
}

export async function fetchCoverImage(url,user,isSafe){
 if(!url||!isSafe(url))return null
 url=neteaseImageUrl(url)
 return imageResponse(await images.load(JSON.stringify([user,url]),async()=>{
  const signal=AbortSignal.timeout(4500)
  for(let hop=0;hop<=4;hop++){
   const res=await fetch(url,{signal,redirect:'manual'})
   const location=res.headers.get('location')
   if(location&&[301,302,303,307,308].includes(res.status)){
    await res.body?.cancel()
    url=new URL(location,url).href
    if(!isSafe(url))return null
    continue
   }
   const rawType=res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
   const type=rawType==='image/jpg'?'image/jpeg':rawType
   if(!/^image\/(?:jpeg|png|webp|gif)$/.test(type)){await res.body?.cancel();return null}
   const data=await bounded(res,4*1024*1024)
   return data?{data,type}:null
  }
  return null
 }))
}

function scopedKey(row,user){
 return (functionGraph()?.scope||'')+metadataKey(row,user)
}

export function primeCoverUrls(rows,user){
 if(!Array.isArray(rows)||!rows.length)return Promise.resolve(0)
 const pending=[],seen=new Set()
 for(const row of rows){
  if(row?.source!=='wy'||row.coverUrl)continue
  const wyId=String(row?.refs?.wyId||row?.sourceId||'').trim()
  if(!/^\d{1,20}$/.test(wyId))continue
  const key=scopedKey(row,user)
  if(seen.has(key)||covers.get(key)!==undefined||wyFlights.has(key)||wyFlights.size+pending.length>=400)continue
  seen.add(key)
  pending.push({row,key,wyId})
  if(pending.length>=200)break
 }
 if(!pending.length)return Promise.resolve(0)
 const jobs=[]
 for(let i=0;i<pending.length;i+=50){
  const chunk=pending.slice(i,i+50)
  const batch=readNeteaseCovers(chunk.map(x=>x.row),async u=>json(await fetch(u,{headers:defaultHeaders,signal:AbortSignal.timeout(3500)})))
  for(const {key,wyId} of chunk){
   const entry=batch.then(map=>map.get(wyId)??null).catch(()=>null)
   wyFlights.set(key,entry)
   entry.then(url=>{
    if(wyFlights.get(key)===entry){
     if(url)covers.put(key,url)
     wyFlights.delete(key)
    }
   })
  }
  jobs.push(batch.then(map=>chunk.filter(({wyId})=>map.has(wyId)).length).catch(()=>0))
 }
 return Promise.all(jobs).then(counts=>counts.reduce((a,b)=>a+b,0))
}

export async function fetchCoverUrl(row,user){
 if(row.coverUrl)return row.coverUrl
 const key=scopedKey(row,user)
 const hit=covers.get(key)
 if(hit!==undefined)return hit
 if(wyFlights.has(key)){
  const warmed=await wyFlights.get(key)
  if(warmed!==undefined)return warmed
 }
 return covers.load(key,()=>lookupCover(row))
}
async function lookupCover(row){
 let found=null
 if(row.source==='kw'){
  const rows=await searchProvider('kw',((stripParens(row.title)||row.title)+' '+(stripParens(row.artist)||row.artist)).trim())
  const r=rows.find(x=>String(x.sourceId)===String(row.refs?.rid||row.sourceId))
  found=r?.coverUrl||null
 }else if(row.source==='tx'){
  const mid=row.refs?.mid||row.sourceId
  try{
   const r=await fetch('https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid='+encodeURIComponent(mid)+'&tpl=yqq_song_detail&format=json',{headers:{Referer:'https://y.qq.com/'},signal:AbortSignal.timeout(3500)})
   const d=await json(r)
   const am=d?.data?.[0]?.album?.mid
   found=typeof am==='string'&&/^[A-Za-z0-9]{4,40}$/.test(am)?'https://y.gtimg.cn/music/photo_new/T002R300x300M000'+am+'.jpg':null
  }catch{found=null}
 }else if(row.source==='wy'){
  try{
   found=await readNeteaseCover(row,async u=>json(await fetch(u,{headers:defaultHeaders,signal:AbortSignal.timeout(3500)})))
  }catch{found=null}
 }else if(row.source==='mg'){
  const cid=row.refs?.copyrightId||row.sourceId
  if(typeof cid==='string'&&/^[A-Za-z0-9]{4,40}$/.test(cid)){
   try{
    const r=await fetch('https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?copyrightId='+encodeURIComponent(cid)+'&resourceType=2',{headers:{'User-Agent':'Mozilla/5.0','Referer':'https://music.migu.cn/'},signal:AbortSignal.timeout(3500)})
    const imgs=(await json(r))?.resource?.[0]?.albumImgs
    if(Array.isArray(imgs)){
     const valid=u=>{
      if(typeof u!=='string'||u.length>2048||!/^https?:\/\//i.test(u)||/\p{Cc}/u.test(u))return null
      try{const parsed=new URL(u);parsed.protocol='https:';return !parsed.username&&!parsed.password&&parsed.href.length<=2048?parsed.href:null}catch{return null}
     }
     found=['02','03','01'].map(k=>valid(imgs.find(x=>x?.imgSizeType===k)?.img)).find(Boolean)
      ||imgs.map(x=>valid(x?.img)).find(Boolean)||null
    }
   }catch{found=null}
  }
 }else if(row.source==='kg'){
  const rows=await searchProvider('kg',((stripParens(row.title)||row.title)+' '+(stripParens(row.artist)||row.artist)).trim())
  const hash=row.refs?.hash?.toUpperCase()
  const r=rows.find(x=>hash?x.refs?.hash?.toUpperCase()===hash:String(x.sourceId)===String(row.sourceId))
  found=r?.coverUrl||null
 }
 return found
}

export async function fetchLyrics(row,user){
 return lyrics.load(scopedKey(row,user),async()=>{
  const helper=functionGraph()
  const remote=helper&&await helper.lyrics(row)
  if(remote)return remote
  const text=await lookupLyrics(row)
  return text?decodeLyricText(text):null
 })
}
async function lookupLyrics(row){
 try{
  if(row.source==='wy')return await readNeteaseLyrics(row,async url=>{
   const res=await fetch(url,{headers:defaultHeaders,signal:AbortSignal.timeout(3500)})
   return json(res)
  })
  if(row.source==='kw'){
   const rid=row.refs?.rid||row.sourceId
   const r=await fetch('https://www.kuwo.cn/openapi/v1/www/lyric/getlyric?musicId='+encodeURIComponent(rid),{headers:{Referer:'https://www.kuwo.cn/'},signal:AbortSignal.timeout(3500)})
   const d=await json(r)
   return kuwoLrc(d?.data?.lrclist)
  }else if(row.source==='tx'){
   const mid=row.refs?.mid||row.sourceId
   const r=await fetch('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid='+encodeURIComponent(mid)+'&format=json&nobase64=1',{headers:{Referer:'https://y.qq.com/'},signal:AbortSignal.timeout(3500)})
   const d=await json(r)
   if(typeof d?.lyric==='string'&&d.lyric.trim())return d.lyric
  }else if(row.source==='kg'&&row.refs?.hash){
   const sr=await fetch('https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration='+((row.duration||0)*1000)+'&hash='+encodeURIComponent(row.refs.hash),{signal:AbortSignal.timeout(3500)})
   const first=(await json(sr))?.candidates?.[0]
   if(first?.id&&first?.accesskey){
    const dl=await fetch('https://lyrics.kugou.com/download?ver=1&client=pc&id='+encodeURIComponent(first.id)+'&accesskey='+encodeURIComponent(first.accesskey)+'&fmt=lrc&charset=utf8',{signal:AbortSignal.timeout(3500)})
    const c=(await json(dl))?.content
    if(c)return Buffer.from(c,'base64').toString('utf8')
   }
  }
 }catch{}
 return null
}
