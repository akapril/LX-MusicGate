import {fetchPool,poolDue} from '../providers/discovery-pool.js'
import {neteaseRow,kugouRows,kugouUrl} from '../providers/chart-tracks.js'
import {defaultHeaders,readNeteasePlaylist} from '../providers/netease-core.js'
import {kugouCharts,neteaseCharts,displaySettings} from '../settings/display-settings.js'
import {digest32} from './track.js'
import {functionGraph} from './functiongraph.js'

const chartDefs=[
 {id:'chart-kw-hot',name:'酷我热歌榜',comment:'酷我人气热歌实时排行（Cloudflare 定时刷新）',source:'kw',bangId:'16',time:'T23:00:00.000Z'},
 {id:'chart-kw-soar',name:'酷我飙升榜',comment:'酷我播放涨幅最高排行（Cloudflare 定时刷新）',source:'kw',bangId:'93',time:'T23:30:00.000Z'},
 {id:'chart-kw-new',name:'酷我新歌榜',comment:'酷我最新热门单曲排行（Cloudflare 定时刷新）',source:'kw',bangId:'17',time:'T23:50:00.000Z'},
 {id:'chart-kw-classic',name:'酷我经典榜',comment:'经典华语金曲排行（Cloudflare 定时刷新）',source:'kw',bangId:'26',time:'T23:00:00.000Z'},
 {id:'chart-kw-western',name:'酷我欧美榜',comment:'欧美热门单曲排行（Cloudflare 定时刷新）',source:'kw',bangId:'22',time:'T23:00:00.000Z'},
 {id:'chart-kw-short',name:'短视频热歌榜',comment:'短视频流行热歌排行（Cloudflare 定时刷新）',source:'kw',bangId:'158',time:'T23:00:00.000Z'},
 {id:'chart-tx-hot',name:'QQ音乐热歌榜',comment:'QQ音乐热歌流行指数排行（Cloudflare 定时刷新）',source:'tx',topId:'26',time:'T23:00:00.000Z'},
 {id:'chart-tx-new',name:'QQ音乐新歌榜',comment:'QQ音乐最新上榜新歌（Cloudflare 定时刷新）',source:'tx',topId:'27',time:'T23:50:00.000Z'},
 ...[...neteaseCharts,...kugouCharts].map(c=>({...c,time:'T23:00:00.000Z'}))
]

export async function preferences(env){
 const row=await env.DB.prepare("SELECT script FROM lx_scripts WHERE id='preferences'").first()
 return displaySettings(JSON.parse(row?.script||'{}'),env.LX_TITLE_SUFFIX==='1')
}

const poolFlights=new WeakMap(),poolCache=new WeakMap()
export async function poolStatus(db){
 const row=await db.prepare("SELECT profile FROM lx_scripts WHERE id='pool_meta'").first()
 return row?.profile?JSON.parse(row.profile):{count:0,updatedAt:null}
}
export async function loadPool(db){
 const cached=poolCache.get(db)
 if(cached?.until>Date.now())return cached.snapshot
 try{
  const {updatedAt}=await poolStatus(db)
  const {results:rows,success}=updatedAt?await db.prepare(`SELECT id,source,title,artist,album,duration FROM meta_tracks
   WHERE ? IN (json_extract(refs,'$._pool'),json_extract(refs,'$._priorPool')) LIMIT 2500`)
   .bind(updatedAt).all():{results:[]}
  if(success===false||!Array.isArray(rows))throw Error('Invalid pool result')
  const snapshot={rows,updatedAt}
  poolCache.set(db,{snapshot,until:Date.now()+600000})
  return snapshot
 }catch{
  const stale=poolCache.get(db)
  console.warn(stale?'D1 pool read failed, using stale snapshot':'D1 pool read failed, no snapshot')
  return stale?.snapshot??{rows:[]}
 }
}
async function updatePool(db,automatic){
 const old=await poolStatus(db)
 if(automatic&&!poolDue(old))return {ok:true,...old,message:'底库已是最新'}
 try{
  const rows=await fetchPool({cloud:true})
  if(!rows.length)throw Error('Empty pool')
  const stamp=Date.now()
  const meta={count:rows.length,updatedAt:new Date(stamp).toISOString()}
  // Publish membership only after all batches succeed. Keep the prior marker
  // on overlapping IDs so a failed refresh cannot shrink the live snapshot.
  const stmt=db.prepare(`INSERT INTO meta_tracks(id,source,sourceId,title,artist,album,duration,refs,coverUrl,updatedAt)
   VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,artist=excluded.artist,
   album=excluded.album,duration=excluded.duration,refs=json_patch(meta_tracks.refs,
    CASE WHEN ? IN (json_extract(meta_tracks.refs,'$._pool'),json_extract(meta_tracks.refs,'$._priorPool'))
     THEN json_set(excluded.refs,'$._priorPool',?) ELSE excluded.refs END),
   coverUrl=coalesce(excluded.coverUrl,meta_tracks.coverUrl),updatedAt=excluded.updatedAt`)
  for(let i=0;i<rows.length;i+=40){
   await db.batch(rows.slice(i,i+40).map(t=>stmt.bind(t.id,t.source,t.sourceId,t.title,t.artist,t.album,t.duration,JSON.stringify({...t.refs,_pool:meta.updatedAt}),t.coverUrl,stamp,old.updatedAt||null,old.updatedAt||null)))
  }
  await db.prepare("INSERT OR REPLACE INTO lx_scripts(id,script,profile,updatedAt) VALUES('pool_meta','{}',?,?)")
   .bind(JSON.stringify(meta),meta.updatedAt).run()
  // Force a read of the published version without losing the fallback.
  const cached=poolCache.get(db)
  if(cached)cached.until=0
  return {ok:true,...meta,message:'底库已刷新'}
 }catch{return {ok:false,...old,message:'刷新失败，请稍后重试'}}
}
export function refreshPool(db,automatic=false){
 if(!poolFlights.has(db))poolFlights.set(db,updatePool(db,automatic).finally(()=>poolFlights.delete(db)))
 return poolFlights.get(db)
}

export async function refreshChartsInD1(env){
 const db=env.DB
 const helper=functionGraph()
 const {enabledCharts}=await preferences(env)
 const nowIso=new Date().toISOString()
 let okCount=0
 await Promise.all(chartDefs.filter(def=>enabledCharts.includes(def.id)).map(async def=>{
  try{
   const tracks=[]
   let coverUrl=null,data={}
   const remote=helper&&await helper.chart(def.id)
   if(remote){
    tracks.push(...remote.tracks)
    coverUrl=remote.coverUrl
    data.pub=remote.updated.slice(0,10)
   }else if(def.source==='wy'){
    const pl=await readNeteasePlaylist(def.topId,async url=>{
     const res=await fetch(url,{headers:defaultHeaders,signal:AbortSignal.timeout(5000)})
     return res.ok?res.json():null
    },100)
    coverUrl=pl.coverUrl
    tracks.push(...pl.tracks.map(track=>neteaseRow(track,digest32)))
   }else if(def.source==='kg'){
    const res=await fetch(kugouUrl(def.rankId),{signal:AbortSignal.timeout(5000)})
    if(!res.ok)return
    tracks.push(...kugouRows(await res.json(),digest32))
    coverUrl=tracks[0]?.coverUrl
   }else{
    const url=def.source==='kw'
     ?'http://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=0&rn=100&type=bang&data=content&id='+def.bangId+'&show_copyright_off=0'
     :'https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?tpl=3&page=detail&topid='+def.topId+'&type=top&song_begin=0&song_num=100&format=json'
    const res=await fetch(url,{headers:def.source==='tx'?{Referer:'https://y.qq.com/'}:{},signal:AbortSignal.timeout(5000)})
    if(!res.ok)return
    data=await res.json()
    if(def.source==='kw'){
     coverUrl=typeof (data.v9_pic2||data.pic)==='string'?(data.v9_pic2||data.pic).replace(/^http:\/\//i,'https://').replace('/120/','/300/'):null
     for(const item of (data.musiclist||[]).slice(0,100)){
      const rid=String(item?.id||'').replace(/^MUSIC_/i,'').trim()
      const title=String(item?.name||'').trim(),artist=String(item?.artist||'').trim()
      if(!/^\d+$/.test(rid)||!title||!artist)continue
      const duration=Math.round(Number(item?.song_duration)||Number(item?.duration)||0)
      tracks.push({id:'lx-'+digest32(['kw',rid]),source:'kw',sourceId:rid,title,artist,album:String(item?.album||'').trim(),duration,refs:{rid},coverUrl:null})
     }
    }else{
     coverUrl=typeof (data.topinfo?.pic_v12||data.topinfo?.pic_album)==='string'?(data.topinfo?.pic_v12||data.topinfo?.pic_album).replace(/^http:\/\//i,'https://'):null
     const list=[...(data.songlist||[])]
     if(list.length<100&&Number(data.total_song_num)>list.length){
      // Keep the first page available if the second request fails.
      try{
       const next=await fetch(url.replace('song_begin=0&song_num=100','song_begin=50&song_num=50'),
        {headers:{Referer:'https://y.qq.com/'},signal:AbortSignal.timeout(5000)})
       if(next.ok)list.push(...((await next.json()).songlist||[]))
      }catch{}
     }
     const seen=new Set()
     for(const entry of list){
      if(tracks.length>=100)break
      const item=entry?.data
      const mid=String(item?.songmid||'').trim(),title=String(item?.songname||'').trim()
      const artist=Array.isArray(item?.singer)?item.singer.map(s=>String(s?.name||'').trim()).filter(Boolean).join('、'):''
      if(!/^[A-Za-z0-9]{1,64}$/.test(mid)||!title||!artist||seen.has(mid))continue
      seen.add(mid)
      const refs={mid}
      if(item.songid)refs.numericId=String(item.songid)
      if(item.strMediaMid)refs.mediaMid=String(item.strMediaMid)
      const cUrl=typeof item?.albummid==='string'&&/^[A-Za-z0-9]{4,40}$/.test(item.albummid)
       ?'https://y.gtimg.cn/music/photo_new/T002R300x300M000'+item.albummid+'.jpg':null
      tracks.push({id:'lx-'+digest32(['tx',mid]),source:'tx',sourceId:mid,title,artist,album:String(item?.albumname||'').trim(),duration:Math.round(Number(item?.interval)||0),refs,coverUrl:cUrl})
     }
    }
   }
   if(!tracks.length)return
   const datePart=typeof (data.pub||data.date)==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(data.pub||data.date)?(data.pub||data.date):nowIso.slice(0,10)
   await db.prepare(`INSERT INTO charts(id,name,comment,source,coverUrl,updated,tracks,refreshedAt)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,comment=excluded.comment,coverUrl=excluded.coverUrl,updated=excluded.updated,tracks=excluded.tracks,refreshedAt=excluded.refreshedAt`)
    .bind(def.id,def.name,datePart+' 更新 · '+def.comment,def.source,coverUrl,datePart+def.time,JSON.stringify(tracks),nowIso).run()
   okCount++
  }catch{}
 }))
 return okCount
}

let chartsCache={val:null,until:0}
export async function loadCharts(db){
 if(chartsCache.db===db&&hasFreshCharts())return chartsCache.val
 const {results}=await db.prepare('SELECT * FROM charts').all()
 const val=results?.length?results.map(r=>({...r,tracks:JSON.parse(r.tracks||'[]')})):[]
 chartsCache={db,val,until:Date.now()+60*1000}
 return val
}

export function cachedCharts(){
 return chartsCache.val||[]
}
export function hasFreshCharts(){
 return !!chartsCache.val&&chartsCache.until>Date.now()
}
export function clearChartCache(){
 chartsCache={val:null,until:0}
}
