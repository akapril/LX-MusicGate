import {defaultHeaders,readNeteaseLyrics} from '../providers/netease-core.js'
// Optional online cover art and lyrics lookup for search/playlist tracks.
// Uses SSRF-safe public requests with bounded size, timeouts and memory cache.
import {followPublic,openPublic} from './lx-stream.mjs'

const maxImageBytes=4*1024*1024
const maxTextBytes=256*1024
const ttlMs=10*60*1000
const maxCache=240
const clean=value=>String(value??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/gu,'')
const stripParens=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/\s+/gu,' ').trim()
const htmlEntities={amp:'&',lt:'<',gt:'>',nbsp:' ',quot:'"',apos:"'"}
const decodeEntities=text=>text.replace(/&(amp|lt|gt|nbsp|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi,(_,name)=>{
 const n=name.toLowerCase()
 if(n[0]!=='#')return htmlEntities[n]
 const code=n.startsWith('#x')?parseInt(n.slice(2),16):Number(n.slice(1))
 return code>0&&code<=0x10ffff&&!(code>=0xd800&&code<=0xdfff)?String.fromCodePoint(code):''
})

async function readAll(res,limit){
 const chunks=[]
 let size=0
 for await(const chunk of res){
  const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)
  size+=buf.byteLength
  if(size>limit){res.destroy();throw Error('TOO_LARGE')}
  chunks.push(buf)
 }
 return Buffer.concat(chunks,size)
}

function structuredLyrics(text,artist,title){
 const timed=[],plain=[]
 let offset=0
 for(const raw of clean(text).replace(/\r\n?/g,'\n').split('\n')){
  const line=raw.trim()
  if(!line)continue
  const off=/^\[offset:\s*([+-]?\d{1,7})\]$/i.exec(line)
  if(off){offset=Number(off[1]);continue}
  if(/^\[(?:ar|al|ti|by|length|re|ve|au|tool|language):.*\]$/i.test(line))continue
  const starts=[]
  let pos=0
  const tag=/\[(\d{1,4}):([0-5]\d)(?:[.:](\d{1,3}))?\]/y
  for(let stamp;(stamp=tag.exec(line));){
   starts.push((Number(stamp[1])*60+Number(stamp[2]))*1000+Number((stamp[3]||'0').padEnd(3,'0')))
   pos=tag.lastIndex
   if(starts.length>64)break
  }
  const value=line.slice(pos).trim()
  if(!starts.length)plain.push({value})
  else for(const start of starts)timed.push({start,value})
  if(plain.length+timed.length>4096)break
 }
 const synced=timed.length>0
 const line=synced?timed.sort((a,b)=>a.start-b.start):plain
 if(!line.length)return null
 return {lyricsList:{structuredLyrics:[{displayArtist:artist,displayTitle:title,lang:'und',offset,synced,line}]}}
}

function parseKuwoJson(text){
 try{return JSON.parse(text)}catch{}
 let quoted=false,json=''
 for(let i=0;i<text.length;i++){
  const ch=text[i]
  if(ch==="'"){quoted=!quoted;json+='"'}
  else if(quoted&&ch==='\\'){
   const next=text[++i]
   json+=next==="'"?next:'\\'+next
  }else if(ch==='"'){
   if(!quoted)throw Error('BAD_JSON')
   json+='\\"'
  }else json+=ch
 }
 return JSON.parse(json)
}

function cacheGet(map,key){
 const hit=map.get(key)
 if(!hit)return undefined
 if(hit.until<=Date.now()){map.delete(key);return undefined}
 return hit.value
}
function cacheSet(map,key,value){
 map.delete(key)
 if(map.size>=maxCache)map.delete(map.keys().next().value)
 map.set(key,{value,until:Date.now()+ttlMs})
}

async function fetchJson(url,{headers={},open=openPublic}={}){
 const res=await open(url,{method:'GET',headers:{Accept:'application/json, text/plain',...headers},timeoutMs:3500})
 try{
  if(res.statusCode!==200)return null
  const buf=await readAll(res,maxTextBytes)
  return buf.toString('utf8')
 }finally{res.destroy()}
}

export function createLXExtras({open=openPublic,follow=(url,opts)=>followPublic(url,opts,4,open)}={}){
 const metaCache=new Map(),lyricCache=new Map(),coverCache=new Map()

 async function fetchMetaCoverUrl(row){
  const key=row.source+':'+row.sourceId
  const hit=cacheGet(metaCache,key)
  if(hit!==undefined)return hit
  let url=null
  try{
   if(row.source==='kw'){
    const rid=row.refs?.rid||row.sourceId
    const queries=[row.title+' '+row.artist,stripParens(row.title)+' '+stripParens(row.artist)].filter((v,i,a)=>v.trim()&&a.indexOf(v)===i)
    for(const q of queries){
     const raw=await fetchJson('https://search.kuwo.cn/r.s?ft=music&itemset=web_2013&client=kt&pn=0&rn=5&encoding=utf8&rformat=json&vipver=1&show_copyright_off=1&all='+encodeURIComponent(q),{open})
     if(!raw)continue
     const list=parseKuwoJson(raw)?.abslist||[]
     const matched=list.find(x=>String(x?.MUSICRID||'').replace(/^MUSIC_/i,'')===String(rid))||list[0]
     const short=matched?.web_albumpic_short
     if(typeof short==='string'&&/^[0-9a-zA-Z/_.-]+\.(?:jpg|jpeg|png|webp)$/i.test(short)){
      url='https://img4.kuwo.cn/star/albumcover/'+short.replace(/^120\//,'300/')
      break
     }else if(typeof matched?.hts_MVPIC==='string'&&/^https?:\/\//.test(matched.hts_MVPIC)){
      url=matched.hts_MVPIC.replace(/^http:\/\//i,'https://')
      break
     }
    }
   }else if(row.source==='tx'){
    const mid=row.refs?.mid||row.sourceId
    const raw=await fetchJson('https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid='+encodeURIComponent(mid)+'&tpl=yqq_song_detail&format=json',{
     open,headers:{Referer:'https://y.qq.com/'}
    })
    const albummid=raw&&JSON.parse(raw)?.data?.[0]?.album?.mid
    if(typeof albummid==='string'&&/^[A-Za-z0-9]{4,40}$/.test(albummid)){
     url='https://y.gtimg.cn/music/photo_new/T002R300x300M000'+albummid+'.jpg'
    }
   }else if(row.source==='kg'){
    const hash=row.refs?.hash
    const raw=await fetchJson('https://songsearch.kugou.com/song_search_v2?platform=WebFilter&pagesize=5&page=1&keyword='+encodeURIComponent(row.title+' '+row.artist),{open})
    if(raw){
     const list=JSON.parse(raw)?.data?.lists||[]
     const matched=(hash&&list.find(x=>String(x?.FileHash||'').toUpperCase()===hash.toUpperCase()))||list.find(x=>String(x?.Audioid||'')===String(row.sourceId))||list[0]
     if(typeof matched?.Image==='string'&&/^https?:\/\//.test(matched.Image)){
      url=matched.Image.replace('{size}','400')
     }
    }
   }
  }catch{url=null}
  cacheSet(metaCache,key,url)
  return url
 }

 function primeCover(row,url){
  if(!row||typeof url!=='string'||!/^https?:\/\//i.test(url))return
  cacheSet(metaCache,row.source+':'+row.sourceId,url.replace(/^http:\/\//i,'https://'))
 }

 async function fetchImage(url,cacheKey){
  if(!url)return null
  const hit=cacheGet(coverCache,cacheKey)
  if(hit)return new Response(hit.data,{headers:{'Content-Type':hit.type,'Content-Length':String(hit.data.length),'Cache-Control':'private, max-age=600','X-Content-Type-Options':'nosniff'}})
  try{
   const {res}=await follow(url,{method:'GET',headers:{Accept:'image/*'},timeoutMs:4000})
   try{
    const type=String(res.headers['content-type']||'').split(';')[0].trim().toLowerCase()
    if(res.statusCode!==200||!/^image\/(?:jpeg|png|webp|gif)$/.test(type))return null
    const data=await readAll(res,maxImageBytes)
    if(!data.length)return null
    cacheSet(coverCache,cacheKey,{data,type})
    return new Response(data,{headers:{'Content-Type':type,'Content-Length':String(data.length),'Cache-Control':'private, max-age=600','X-Content-Type-Options':'nosniff'}})
   }finally{res.destroy()}
  }catch{return null}
 }

 async function getCover(row){
  if(!row)return null
  const key=row.source+':'+row.sourceId
  const hit=cacheGet(coverCache,key)
  if(hit)return new Response(hit.data,{headers:{'Content-Type':hit.type,'Content-Length':String(hit.data.length),'Cache-Control':'private, max-age=600','X-Content-Type-Options':'nosniff'}})
  const coverUrl=await fetchMetaCoverUrl(row)
  return fetchImage(coverUrl,key)
 }

 async function getCoverByUrl(url){
  if(!url)return null
  return fetchImage(url,'url:'+url)
 }

 async function fetchLrc(row){
  const key=row.source+':'+row.sourceId
  const hit=cacheGet(lyricCache,key)
  if(hit!==undefined)return hit
  let lrc=null
  try{
   if(row.source==='wy'){
    lrc=await readNeteaseLyrics(row,async url=>JSON.parse(await fetchJson(url,{open,headers:defaultHeaders})))
   }else if(row.source==='kw'){
    const rid=row.refs?.rid||row.sourceId
    const raw=await fetchJson('https://www.kuwo.cn/openapi/v1/www/lyric/getlyric?musicId='+encodeURIComponent(rid),{
     open,headers:{Referer:'https://www.kuwo.cn/'}
    })
    const list=raw&&JSON.parse(raw)?.data?.lrclist
    if(Array.isArray(list)&&list.length){
     lrc=list.filter(x=>x&&x.time!=null).map(x=>{
      const sec=Math.max(0,Number(x.time)||0)
      const m=String(Math.floor(sec/60)).padStart(2,'0')
      const s=String(Math.floor(sec%60)).padStart(2,'0')
      const ms=String(Math.round((sec%1)*100)).padStart(2,'0')
      return '['+m+':'+s+'.'+ms+']'+clean(x.lineLyric||'')
     }).join('\n')
    }
   }else if(row.source==='tx'){
    const mid=row.refs?.mid||row.sourceId
    const raw=await fetchJson('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid='+encodeURIComponent(mid)+'&format=json&nobase64=1',{
     open,headers:{Referer:'https://y.qq.com/'}
    })
    const data=raw&&JSON.parse(raw)
    if(typeof data?.lyric==='string'&&data.lyric.trim())lrc=data.lyric
   }else if(row.source==='kg'){
    const hash=row.refs?.hash
    if(hash){
     const raw=await fetchJson('https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration='+(Math.max(0,Number(row.duration)||0)*1000)+'&hash='+encodeURIComponent(hash),{open})
     const first=raw&&JSON.parse(raw)?.candidates?.[0]
     if(first?.id&&first?.accesskey){
      const dl=await fetchJson('https://lyrics.kugou.com/download?ver=1&client=pc&id='+encodeURIComponent(first.id)+'&accesskey='+encodeURIComponent(first.accesskey)+'&fmt=lrc&charset=utf8',{open})
      const content=dl&&JSON.parse(dl)?.content
      if(typeof content==='string'&&content)lrc=Buffer.from(content,'base64').toString('utf8')
     }
    }
   }
  }catch{lrc=null}
  lrc=lrc?decodeEntities(clean(lrc)).trim()||null:null
  cacheSet(lyricCache,key,lrc)
  return lrc
 }

function normalizeLrc(text){
 const lines=String(text||'').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split('\n')
 let offset=0
 const timed=[]
 for(const raw of lines){
  const line=raw.trim()
  const off=/^\[offset:([+-]?\d{1,6})\]$/i.exec(line)
  if(off){offset=Number(off[1]);continue}
  const m=/^\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\](.*)$/.exec(line)
  if(!m)continue
  const ms=Number((m[3]||'0').padEnd(3,'0'))
  const tMs=Math.max(0,(Number(m[1])*60+Number(m[2]))*1000+ms-offset)
  const cs=Math.round(tMs/10)
  const sec=Math.floor(cs/100)
  timed.push({t:cs,line:`[${String(Math.floor(sec/60)).padStart(2,'0')}:${String(sec%60).padStart(2,'0')}.${String(cs%100).padStart(2,'0')}]${m[4].trim()}`})
 }
 if(!timed.length)return lines.map(l=>l.trim()).filter(Boolean).join('\n')
 return timed.sort((a,b)=>a.t-b.t).map(x=>x.line).join('\n')
}
 async function getLyrics(action,row){
  if(!row)return null
  const text=await fetchLrc(row)
  if(!text)return null
  if(action==='getLyrics')return {lyrics:{artist:row.artist,title:row.title,value:normalizeLrc(text)}}
  if(action==='getLyricsBySongId')return structuredLyrics(text,row.artist,row.title)
  return null
 }

 return {getCover,getCoverByUrl,primeCover,getLyrics}
}
