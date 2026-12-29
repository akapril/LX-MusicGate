import {Buffer} from 'node:buffer'
import {defaultHeaders,readNeteaseLyrics} from '../providers/netease-core.js'
import {stripParens,clean,decodeHtml} from './track.js'
import {searchProvider} from './search.js'

const coverCache=new Map()

export function clearCoverCache(){
 coverCache.clear()
}

export async function fetchCoverUrl(row){
 if(row.coverUrl)return row.coverUrl
 const ck=row.source+':'+row.sourceId
 const hit=coverCache.get(ck)
 if(hit&&hit.until>Date.now())return hit.url
 let found=null
 if(row.source==='kw'){
  const rows=await searchProvider('kw',((stripParens(row.title)||row.title)+' '+(stripParens(row.artist)||row.artist)).trim())
  const r=rows.find(x=>x.sourceId===row.sourceId)||rows[0]
  found=r?.coverUrl||null
 }else if(row.source==='tx'){
  const mid=row.refs?.mid||row.sourceId
  try{
   const r=await fetch('https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid='+encodeURIComponent(mid)+'&tpl=yqq_song_detail&format=json',{headers:{Referer:'https://y.qq.com/'},signal:AbortSignal.timeout(3500)})
   const d=await r.json()
   const am=d?.data?.[0]?.album?.mid
   found=am?'https://y.gtimg.cn/music/photo_new/T002R300x300M000'+am+'.jpg':null
  }catch{found=null}
 }else if(row.source==='kg'){
  const rows=await searchProvider('kg',((stripParens(row.title)||row.title)+' '+(stripParens(row.artist)||row.artist)).trim())
  const r=rows.find(x=>x.refs?.hash===row.refs?.hash)||rows[0]
  found=r?.coverUrl||null
 }
 if(found){
  coverCache.set(ck,{url:found,until:Date.now()+6*60*60*1000})
  if(coverCache.size>500)coverCache.delete(coverCache.keys().next().value)
 }
 return found
}

export function normalizeLrc(text){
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

export async function fetchLyrics(row){
 try{
  if(row.source==='wy')return await readNeteaseLyrics(row,async url=>{
   const res=await fetch(url,{headers:defaultHeaders,signal:AbortSignal.timeout(3500)})
   return res.ok?res.json():null
  })
  if(row.source==='kw'){
   const rid=row.refs?.rid||row.sourceId
   const r=await fetch('https://www.kuwo.cn/openapi/v1/www/lyric/getlyric?musicId='+encodeURIComponent(rid),{headers:{Referer:'https://www.kuwo.cn/'},signal:AbortSignal.timeout(3500)})
   const d=await r.json()
   const list=d?.data?.lrclist
   if(Array.isArray(list)&&list.length){
    return list.map(x=>{
     const s=Math.max(0,Number(x.time)||0)
     return '['+String(Math.floor(s/60)).padStart(2,'0')+':'+String(Math.floor(s%60)).padStart(2,'0')+'.'+String(Math.round((s%1)*100)).padStart(2,'0')+']'+clean(x.lineLyric||'')
    }).join('\n')
   }
  }else if(row.source==='tx'){
   const mid=row.refs?.mid||row.sourceId
   const r=await fetch('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid='+encodeURIComponent(mid)+'&format=json&nobase64=1',{headers:{Referer:'https://y.qq.com/'},signal:AbortSignal.timeout(3500)})
   const d=await r.json()
   if(typeof d?.lyric==='string'&&d.lyric.trim())return decodeHtml(d.lyric)
  }else if(row.source==='kg'&&row.refs?.hash){
   const sr=await fetch('https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration='+((row.duration||0)*1000)+'&hash='+encodeURIComponent(row.refs.hash),{signal:AbortSignal.timeout(3500)})
   const first=(await sr.json())?.candidates?.[0]
   if(first?.id&&first?.accesskey){
    const dl=await fetch('https://lyrics.kugou.com/download?ver=1&client=pc&id='+encodeURIComponent(first.id)+'&accesskey='+encodeURIComponent(first.accesskey)+'&fmt=lrc&charset=utf8',{signal:AbortSignal.timeout(3500)})
    const c=(await dl.json())?.content
    if(c)return Buffer.from(c,'base64').toString('utf8')
   }
  }
 }catch{}
 return null
}

export function parseStructured(text,artist,title){
 const line=[]
 for(const raw of String(text||'').replace(/\r\n?/g,'\n').split('\n')){
  const m=/^\[(\d{1,4}):([0-5]\d)(?:[.:](\d{1,3}))?\](.*)$/.exec(raw.trim())
  if(m){
   const start=(Number(m[1])*60+Number(m[2]))*1000+Number((m[3]||'0').padEnd(3,'0'))
   line.push({start,value:m[4].trim()})
  }
 }
 if(!line.length)return null
 return {lyricsList:{structuredLyrics:[{displayArtist:artist,displayTitle:title,lang:'und',offset:0,synced:true,line}]}}
}
