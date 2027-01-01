import {neteaseRow,kugouRows,kugouUrl} from './chart-tracks.js'
import {decodeHtml} from '../shared/track.js'
// Read-only public chart/ranking playlists for Subsonic/StreamMusic.
// Uses anonymous public metadata endpoints with SSRF-safe transport and memory caching.
import {createHash} from 'node:crypto'
import {openPublic} from '../lx/stream-http.mjs'

import {kugouCharts,neteaseCharts} from '../settings/display-settings.js'
import {fetchNeteasePlaylist} from './netease-import.mjs'

const ttlMs=30*60*1000
const retryMs=60*1000
const maxBodyBytes=2*1024*1024
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
const chartDefs=[
 {id:'chart-kw-hot',name:'酷我热歌榜',comment:'酷我人气热歌实时排行（自动定时刷新，只读）',source:'kw',bangId:'16'},
 {id:'chart-kw-soar',name:'酷我飙升榜',comment:'酷我播放涨幅最高排行（自动定时刷新，只读）',source:'kw',bangId:'93'},
 {id:'chart-kw-new',name:'酷我新歌榜',comment:'酷我最新热门单曲排行（自动定时刷新，只读）',source:'kw',bangId:'17'},
 {id:'chart-kw-classic',name:'酷我经典榜',comment:'经典华语金曲排行（自动定时刷新，只读）',source:'kw',bangId:'26'},
 {id:'chart-kw-western',name:'酷我欧美榜',comment:'欧美热门单曲排行（自动定时刷新，只读）',source:'kw',bangId:'22'},
 {id:'chart-kw-short',name:'短视频热歌榜',comment:'短视频平台流行热歌排行（自动定时刷新，只读）',source:'kw',bangId:'158'},
 {id:'chart-tx-hot',name:'QQ音乐热歌榜',comment:'QQ音乐热歌流行指数排行（自动定时刷新，只读）',source:'tx',topId:'26'},
 {id:'chart-tx-new',name:'QQ音乐新歌榜',comment:'QQ音乐最新上榜新歌（自动定时刷新，只读）',source:'tx',topId:'27'},
 ...neteaseCharts,...kugouCharts
]

async function readJson(url,{headers={},open=openPublic,timeoutMs=4000}={}){
 const res=await open(url,{method:'GET',headers:{Accept:'application/json',...headers},timeoutMs})
 try{
  if(res.statusCode!==200)return null
  const chunks=[]
  let size=0
  for await(const chunk of res){
   const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)
   size+=buf.byteLength
   if(size>maxBodyBytes){res.destroy();return null}
   chunks.push(buf)
  }
  return JSON.parse(Buffer.concat(chunks,size).toString('utf8'))
 }catch{return null}
 finally{res.destroy()}
}

function normalizeKuwoCover(url){
 if(typeof url!=='string'||!/^https?:\/\//i.test(url))return null
 return url.replace(/^http:\/\//i,'https://').replace('/120/','/300/')
}
function normalizeUrl(url){
 if(typeof url!=='string'||!/^https?:\/\//i.test(url))return null
 return url.replace(/^http:\/\//i,'https://')
}

export function createLXCharts({open=openPublic,primeCover,limit=100,helper}={}){
 const cache=new Map()
 const pending=new Map()
 const retryAfter=new Map()
 const tracksById=new Map()
 const chartIds=new Set(chartDefs.map(c=>c.id))

 async function loadChart(def){
  if(helper){
   const result=await helper.chart(def.id)
   if(result?.tracks.length)return {
    ...result,name:def.name,comment:result.comment||def.comment,tracks:result.tracks.slice(0,limit)
   }
  }
  if(def.source==='wy'||def.source==='kg'){
   const pl=def.source==='wy'?await fetchNeteasePlaylist(def.topId,{open,maxTracks:Math.min(limit,100)}):null
   const tracks=pl?pl.tracks.map(track=>neteaseRow(track,digest)):kugouRows(await readJson(kugouUrl(def.rankId),{open}),digest,limit)
   if(!tracks.length)return null
   return {id:def.id,name:def.name,comment:def.comment,source:def.source,coverUrl:pl?.coverUrl||tracks[0].coverUrl,updated:new Date().toISOString(),tracks}
  }
  const url=def.source==='kw'
   ?'http://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=0&rn='+limit+'&type=bang&data=content&id='+def.bangId+'&show_copyright_off=0'
   :'https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?tpl=3&page=detail&topid='+def.topId+'&type=top&song_begin=0&song_num='+limit+'&format=json'
  const data=await readJson(url,{open,headers:def.source==='tx'?{Referer:'https://y.qq.com/'}:{}})
  if(!data)return null
  const tracks=[]
  let coverUrl=null
  if(def.source==='kw'){
   coverUrl=normalizeKuwoCover(data.v9_pic2||data.pic)
   const list=Array.isArray(data.musiclist)?data.musiclist:[]
   for(const item of list.slice(0,limit)){
    const rid=String(item?.id||'').replace(/^MUSIC_/i,'').trim()
    const title=decodeHtml(item?.name)
    const artist=decodeHtml(item?.artist)
    if(!/^\d{1,24}$/.test(rid)||!title||!artist)continue
    const duration=Number(item?.song_duration)||Number(item?.duration)||0
    const row={
     id:'lx-'+digest(['kw',rid]),
     source:'kw',sourceId:rid,title,artist,
     album:decodeHtml(item?.album),
     duration:duration>0?Math.round(duration):0,
     refs:{rid}
    }
    tracks.push(row)
   }
  }else if(def.source==='tx'){
   coverUrl=normalizeUrl(data.topinfo?.pic_v12||data.topinfo?.pic_album)
   const list=Array.isArray(data.songlist)?data.songlist:[]
   if(limit===100&&list.length<limit&&Number(data.total_song_num)>list.length){
    // QQ may cap the first page at 50. A missing second page must not hide it.
    const next=url.replace('song_begin=0&song_num=100','song_begin=50&song_num=50')
    const page=await readJson(next,{open,headers:{Referer:'https://y.qq.com/'}}).catch(()=>null)
    if(Array.isArray(page?.songlist))list.push(...page.songlist.slice(0,50))
   }
   const seen=new Set()
   for(const entry of list){
    if(tracks.length>=limit)break
    const item=entry?.data
    const mid=String(item?.songmid||'').trim()
    const title=String(item?.songname||'').trim()
    const singers=Array.isArray(item?.singer)?item.singer.map(s=>String(s?.name||'').trim()).filter(Boolean).join('、'):''
    if(!/^[A-Za-z0-9]{1,64}$/.test(mid)||!title||!singers||seen.has(mid))continue
    seen.add(mid)
    const duration=Number(item?.interval)||0
    const refs={mid}
    if(item?.songid)refs.numericId=String(item.songid)
    if(item?.strMediaMid)refs.mediaMid=String(item.strMediaMid)
    const row={
     id:'lx-'+digest(['tx',mid]),
     source:'tx',sourceId:mid,title,artist:singers,
     album:String(item?.albumname||'').trim(),
     duration:duration>0?Math.round(duration):0,
     refs
    }
    if(typeof item?.albummid==='string'&&/^[A-Za-z0-9]{4,40}$/.test(item.albummid)){
     primeCover?.(row,'https://y.gtimg.cn/music/photo_new/T002R300x300M000'+item.albummid+'.jpg')
    }
    tracks.push(row)
   }
  }
  if(!tracks.length)return null
  const datePart=typeof data.pub==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(data.pub)?data.pub
   :typeof data.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(data.date)?data.date:null
  const timeSuffix=def.id==='chart-kw-new'||def.id==='chart-tx-new'?'T23:50:00.000Z':def.id==='chart-kw-soar'?'T23:30:00.000Z':'T23:00:00.000Z'
  const updated=datePart?datePart+timeSuffix:new Date().toISOString()
  const labelDate=datePart||'刚刚'
  return {
   id:def.id,name:def.name,comment:labelDate+' 更新 · '+def.comment,source:def.source,
   coverUrl,updated,tracks
  }
 }

 let lastRefreshedAt=null
 async function getChart(id,{force=false}={}){
  const def=chartDefs.find(c=>c.id===id)
  if(!def)return null
  const hit=cache.get(id)
  if(!force&&hit&&hit.until>Date.now())return hit.value
  if(pending.has(id))return pending.get(id)
  const task=loadChart(def).then(value=>{
   if(value){
    for(const row of value.tracks){
     if(row.coverUrl)primeCover?.(row,row.coverUrl)
     tracksById.set(row.id,row)
    }
    cache.set(id,{value,until:Date.now()+ttlMs})
   }
   return value||hit?.value||null
  }).catch(()=>hit?.value||null).finally(()=>{
   pending.delete(id)
   if(cache.get(id)===hit)retryAfter.set(id,Date.now()+retryMs)
   else retryAfter.delete(id)
  })
  pending.set(id,task)
  return task
 }

 async function listCharts({force=false,enabledCharts,wyWaitMs}={}){
  const results=await Promise.all(chartDefs.filter(def=>!enabledCharts||enabledCharts.includes(def.id)).map(async def=>{
   const task=getChart(def.id,{force})
   if(def.source!=='wy'||!wyWaitMs)return task
   // Continue filling the cache in the background while serving other charts.
   let timer
   const stale=new Promise(resolve=>{
    timer=setTimeout(()=>resolve(cache.get(def.id)?.value||null),wyWaitMs)
   })
   try{return await Promise.race([task,stale])}finally{clearTimeout(timer)}
  }))
  const list=results.filter(Boolean)
  if(list.length)lastRefreshedAt=new Date().toISOString()
  return list
 }

 return {
  ids:chartIds,
  isChart:id=>chartIds.has(id),
  needsRefresh(id){
   const now=Date.now()
   return chartIds.has(id)&&!pending.has(id)&&!(cache.get(id)?.until>now)&&!(retryAfter.get(id)>now)
  },
  getChart,
  listCharts,
  cachedCharts:enabledCharts=>enabledCharts.map(id=>cache.get(id)?.value).filter(Boolean),
  refreshAll:()=>listCharts({force:true}),
  get lastRefreshedAt(){return lastRefreshedAt},
  findTrack:id=>tracksById.get(id)||null,
  coverUrl:id=>cache.get(id)?.value?.coverUrl||null
 }
}
