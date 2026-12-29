import {createProviderSearch} from '../providers/provider-search.mjs'
import {mergeSearchRows} from '../providers/merge-tracks.js'
import {digest32,decodeHtml} from './track.js'

// Workers fetch rejects redirect:'error' and unsupported credentials options; readBody enforces status===200 and !redirected.
const extraSearch=createProviderSearch({fetchImpl:async(url,opts={})=>{
 const headers={'User-Agent':'Mozilla/5.0',...(opts.headers||{})}
 const next={...opts,headers,redirect:'manual'}
 delete next.credentials
 return fetch(url,next)
}})

function parseKuwoJson(text){
 try{return JSON.parse(text)}catch{}
 let quoted=false,json=''
 for(let i=0;i<text.length;i++){
  const ch=text[i]
  if(ch==="'"){quoted=!quoted;json+='"'}
  else if(quoted&&ch==='\\'){const next=text[++i];json+=(next==="'"||next==='&')?next:'\\'+next}
  else if(ch==='"'){if(!quoted)throw Error('BAD_JSON');json+='\\"'}
  else json+=ch
 }
 return JSON.parse(json)
}

const searchCache=new Map()
export async function searchProvider(source,q){
 if(source==='wy'||source==='mg'){
  const rows=await extraSearch(q,[source])
  return rows.map(row=>({...row,id:'lx-'+digest32([source,row.sourceId]),coverUrl:null}))
 }
 const key=source+':'+q
 const hit=searchCache.get(key)
 if(hit&&hit.until>Date.now())return hit.rows
 const urls={
  kw:'https://search.kuwo.cn/r.s?ft=music&itemset=web_2013&client=kt&pn=0&rn=20&encoding=utf8&rformat=json&vipver=1&show_copyright_off=1&correct=1&nodjc=1&all='+encodeURIComponent(q),
  tx:'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=1&n=20&format=json&inCharset=utf8&outCharset=utf-8&w='+encodeURIComponent(q),
  kg:'https://songsearch.kugou.com/song_search_v2?platform=WebFilter&pagesize=20&page=1&keyword='+encodeURIComponent(q)
 }
 try{
  if(!Object.hasOwn(urls,source))return []
  const res=await fetch(urls[source],{headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(source==='tx'?900:source==='kg'?1500:2200)})
  if(!res.ok)return []
  const text=await res.text()
  const rows=[]
  if(source==='kw'){
   const list=parseKuwoJson(text)?.abslist||[]
   for(const r of list.slice(0,20)){
    const rid=String(r?.MUSICRID||'').replace(/^MUSIC_/i,'').trim()
    const title=decodeHtml(r?.SONGNAME),artist=decodeHtml(r?.ARTIST)
    const duration=Number(r?.DURATION)||0
    if(!/^\d+$/.test(rid)||!title||!artist||duration<=0)continue
    const short=r?.web_albumpic_short
    const coverUrl=typeof short==='string'&&/^[0-9a-zA-Z/_.-]+\.(?:jpg|jpeg|png|webp)$/i.test(short)
     ?'https://img4.kuwo.cn/star/albumcover/'+short.replace(/^120\//,'300/'):null
    rows.push({id:'lx-'+digest32(['kw',rid]),source:'kw',sourceId:rid,title,artist,album:decodeHtml(r?.ALBUM),duration,refs:{rid},coverUrl})
   }
  }else if(source==='tx'){
   const list=JSON.parse(text)?.data?.song?.list||[]
   for(const r of list.slice(0,20)){
    const mid=String(r?.songmid||'').trim()
    const title=decodeHtml(r?.songname)
    const artist=Array.isArray(r?.singer)?r.singer.map(s=>decodeHtml(s?.name)).filter(Boolean).join('、'):''
    const duration=Number(r?.interval)||0
    if(!/^[A-Za-z0-9]{1,64}$/.test(mid)||!title||!artist||duration<=0)continue
    const refs={mid}
    if(r.songid)refs.numericId=String(r.songid)
    if(r.strMediaMid)refs.mediaMid=String(r.strMediaMid)
    const coverUrl=typeof r?.albummid==='string'&&/^[A-Za-z0-9]{4,40}$/.test(r.albummid)
     ?'https://y.gtimg.cn/music/photo_new/T002R300x300M000'+r.albummid+'.jpg':null
    rows.push({id:'lx-'+digest32(['tx',mid]),source:'tx',sourceId:mid,title,artist,album:decodeHtml(r?.albumname),duration,refs,coverUrl})
   }
  }else if(source==='kg'){
   const list=JSON.parse(text)?.data?.lists||[]
   for(const r of list.slice(0,20)){
    const sid=String(r?.Audioid||'').trim()
    const hash=String(r?.FileHash||'').toUpperCase()
    const title=decodeHtml(r?.SongName),artist=decodeHtml(r?.SingerName)
    const duration=Number(r?.Duration)||0
    if(!/^\d+$/.test(sid)||!/^[0-9A-F]{32}$/.test(hash)||!title||!artist||duration<=0)continue
    const coverUrl=typeof r?.Image==='string'&&/^https?:\/\//i.test(r.Image)?r.Image.replace('{size}','400').replace(/^http:\/\//i,'https://'):null
    rows.push({id:'lx-'+digest32(['kg',sid]),source:'kg',sourceId:sid,title,artist,album:decodeHtml(r?.AlbumName),duration,refs:{hash,albumAudioId:String(r?.MixSongID||'')},coverUrl})
   }
  }
  searchCache.set(key,{rows,until:Date.now()+180000})
  if(searchCache.size>120)searchCache.delete(searchCache.keys().next().value)
  return rows
 }catch{return []}
}

export async function searchAll(query,sources=['kw','tx','kg']){
 const q=String(query||'').trim()
 if(!q)return []
 const groups=await Promise.all(sources.map(s=>searchProvider(s,q)))
 const out=[]
 for(let i=0;i<20;i++)for(const g of groups)if(g[i])out.push(g[i])
 return sources.length>1?mergeSearchRows(out):out
}

export function clearSearchCache(){
 searchCache.clear()
}
