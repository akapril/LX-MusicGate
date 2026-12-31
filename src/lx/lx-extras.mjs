import {stripParens} from '../shared/track-match.js'
import {metadataCache,metadataKey,imageResponse} from '../shared/metadata-cache.js'
import {normalizeLrc,structuredLyrics,kuwoLrc,decodeLyricText} from '../shared/lyrics.js'
import {defaultHeaders,readNeteaseLyrics,readNeteaseCover,neteaseImageUrl} from '../providers/netease-core.js'
// Optional online cover art and lyrics lookup for search/playlist tracks.
// Uses SSRF-safe public requests with bounded size, timeouts and memory cache.
import {followPublic,openPublic} from './stream-http.mjs'

const maxImageBytes=4*1024*1024
const maxTextBytes=256*1024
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

async function fetchJson(url,{headers={},open=openPublic}={}){
 const res=await open(url,{method:'GET',headers:{Accept:'application/json, text/plain',...headers},timeoutMs:3500})
 try{
  if(res.statusCode!==200)return null
  const buf=await readAll(res,maxTextBytes)
  return buf.toString('utf8')
 }finally{res.destroy()}
}

export function createLXExtras({open=openPublic,follow=(url,opts)=>followPublic(url,opts,4,open),helper}={}){
 const meta=metadataCache({entries:2000,ttl:6*60*60*1000}),lyrics=metadataCache(),images=metadataCache({entries:600,bytes:24*1024*1024})

 async function findCover(row){
  let url=null
  try{
   if(row.source==='kw'){
    const rid=row.refs?.rid||row.sourceId
    const queries=[row.title+' '+row.artist,stripParens(row.title)+' '+stripParens(row.artist)].filter((v,i,a)=>v.trim()&&a.indexOf(v)===i)
    for(const q of queries){
     const raw=await fetchJson('https://search.kuwo.cn/r.s?ft=music&itemset=web_2013&client=kt&pn=0&rn=5&encoding=utf8&rformat=json&vipver=1&show_copyright_off=1&all='+encodeURIComponent(q),{open})
     if(!raw)continue
     const list=parseKuwoJson(raw)?.abslist||[]
     const matched=list.find(x=>String(x?.MUSICRID||'').replace(/^MUSIC_/i,'')===String(rid))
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
   }else if(row.source==='wy'){
    url=await readNeteaseCover(row,async u=>{
     const raw=await fetchJson(u,{open,headers:defaultHeaders})
     return raw?JSON.parse(raw):null
    })
   }else if(row.source==='kg'){
    const hash=row.refs?.hash
    const raw=await fetchJson('https://songsearch.kugou.com/song_search_v2?platform=WebFilter&pagesize=5&page=1&keyword='+encodeURIComponent(row.title+' '+row.artist),{open})
    if(raw){
     const list=JSON.parse(raw)?.data?.lists||[]
     const matched=hash?list.find(x=>String(x?.FileHash||'').toUpperCase()===hash.toUpperCase()):list.find(x=>String(x?.Audioid||'')===String(row.sourceId))
     if(typeof matched?.Image==='string'&&/^https?:\/\//.test(matched.Image)){
      url=matched.Image.replace('{size}','400')
     }
    }
   }
  }catch{url=null}
  return url
 }

 function primeCover(row,url,user){
  if(!row||typeof url!=='string'||!/^https?:\/\//i.test(url))return
  meta.put(metadataKey(row,user),url.replace(/^http:\/\//i,'https://'))
 }

 async function fetchImage(url,user){
  if(!url)return null
  const target=neteaseImageUrl(url)
  return imageResponse(await images.load(JSON.stringify([user,target]),async()=>{
   const {res}=await follow(target,{method:'GET',headers:{Accept:'image/*'},timeoutMs:4000})
   try{
    const rawType=String(res.headers['content-type']||'').split(';')[0].trim().toLowerCase()
    const type=rawType==='image/jpg'?'image/jpeg':rawType
    if(res.statusCode!==200||!/^image\/(?:jpeg|png|webp|gif)$/.test(type))return null
    const data=await readAll(res,maxImageBytes)
    if(!data.length)return null
    return {data,type}
   }finally{res.destroy()}
  }))
 }

 async function getCover(row,user){
  if(!row)return null
  const key=metadataKey(row,user)
  const url=meta.get(key)||(user&&meta.get(metadataKey(row)))||await meta.load(key,()=>findCover(row))
  return fetchImage(url,user)
 }

 async function fetchLrc(row){
  if(helper){
   const text=await helper.lyrics(row)
   if(text)return text
  }
  let lrc=null
  try{
   if(row.source==='wy'){
    lrc=await readNeteaseLyrics(row,async url=>JSON.parse(await fetchJson(url,{open,headers:defaultHeaders})))
   }else if(row.source==='kw'){
    const rid=row.refs?.rid||row.sourceId
    const raw=await fetchJson('https://www.kuwo.cn/openapi/v1/www/lyric/getlyric?musicId='+encodeURIComponent(rid),{
     open,headers:{Referer:'https://www.kuwo.cn/'}
    })
    lrc=kuwoLrc(raw&&JSON.parse(raw)?.data?.lrclist)
   }else if(row.source==='tx'){
    const mid=row.refs?.mid||row.sourceId
    const raw=await fetchJson('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid='+encodeURIComponent(mid)+'&format=json&nobase64=1',{
     open,headers:{Referer:'https://y.qq.com/'}
    })
    const data=raw&&JSON.parse(raw)
    if(typeof data?.lyric==='string'&&data.lyric.trim())lrc=data.lyric
   }else if(row.source==='wy'){
    url=await readNeteaseCover(row,async u=>{
     const raw=await fetchJson(u,{open,headers:defaultHeaders})
     return raw?JSON.parse(raw):null
    })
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
  lrc=lrc?decodeLyricText(lrc):null
  return lrc
 }
 function getLyricText(row,user){
  if(!row)return null
  return lyrics.load(metadataKey(row,user),()=>fetchLrc(row))
 }
 async function getLyrics(action,row,user){
  const text=await getLyricText(row,user)
  if(!text)return null
  if(action==='getLyrics')return {lyrics:{artist:row.artist,title:row.title,value:normalizeLrc(text)}}
  if(action==='getLyricsBySongId')return structuredLyrics(text,row.artist,row.title)
  return null
 }

 return {getCover,getCoverByUrl:url=>fetchImage(url),primeCover,getLyrics,getLyricText,
  clear(){meta.clear();images.clear();lyrics.clear()}}
}
