import {platforms} from '../shared/lx-platforms.js'
import {fetchPool,poolActions,poolDue} from '../providers/discovery-pool.js'
import {neteaseRow,kugouRows,kugouUrl} from '../providers/chart-tracks.js'
import {defaultHeaders,readNeteasePlaylist,readNeteaseLyrics} from '../providers/netease-core.js'
import {kugouCharts,neteaseCharts,displaySettings,validDisplay} from '../settings/display-settings.js'
import {createHistory,probeTrack,audioDetails,failure} from '../shared/diagnostics.js'
import {scriptControls,scriptControlsJs} from '../settings/script-controls.js'
import {scriptList,enabledScripts,metadata,scriptActions,updateScripts,checkSource,importAddress,readSource} from '../lx/lx-scripts.js'
// Pure Cloudflare Workers Subsonic server backed by D1 + QuickJS WASM.
// No ffmpeg, no Node filesystem, no native SQLite, supports dynamic LX scripts in D1.
import {Buffer} from 'node:buffer'
import {createHash,timingSafeEqual} from 'node:crypto'
import {poolCard,poolJs,userCard,displayCard,managementJs,settingsStyles,settingsHeader,settingsTabs,settingsNavigation,diagnosticsHtml,diagnosticsJs} from '../settings/settings-page.js'
import {catalog,publicSong} from '../shared/catalog.js'
import {mergeSearchRows} from '../providers/merge-tracks.js'
import {describeWasmLX,resolveWasmLX,isSafePublicHttpUrl,hydrateHostCircuit,setCircuitTripHandler,getHostCircuit,resetHostCircuit} from './cloud-lx-wasm.js'

import {createProviderSearch} from '../providers/provider-search.mjs'
import {searchPrefix} from '../providers/search-routing.js'
// Workers fetch rejects redirect:'error' and unsupported credentials options; readBody enforces status===200 and !redirected.
const extraSearch=createProviderSearch({fetchImpl:async(url,opts={})=>{
 const headers={'User-Agent':'Mozilla/5.0',...(opts.headers||{})}
 const next={...opts,headers,redirect:'manual'}
 delete next.credentials
 return fetch(url,next)
}})
const privateHeaders={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}
const shaHex=async value=>createHash('sha256').update(value).digest('hex')
const md5Hex=value=>createHash('md5').update(value).digest('hex')
const safeEq=(a,b)=>{
 const ha=createHash('sha256').update(String(a)).digest()
 const hb=createHash('sha256').update(String(b)).digest()
 return timingSafeEqual(ha,hb)
}
const digest32=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
const stripParens=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/\s+/gu,' ').trim()
const normText=s=>norm(s).replace(/[()（）【】\[\]·・\-_,.，。!！?？'"“”‘’]/gu,'')
const clean=s=>String(s??'').replace(/[\x00-\x1f\x7f]/g,' ').trim()
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')

function toXml(k,v){
 if(Array.isArray(v)){
  if(k==='openSubsonicExtensions')return '<openSubsonicExtensions>'+v.map(x=>toXml('openSubsonicExtension',x)).join('')+'</openSubsonicExtensions>'
  return v.map(x=>toXml(k,x)).join('')
 }
 if(typeof v!=='object'||v===null)return '<'+k+'>'+esc(v??'')+'</'+k+'>'
 let a='',b=''
 for(const [n,x] of Object.entries(v)){
  if(x==null)continue
  if(n==='value'&&['lyrics','line','genre'].includes(k))b+=esc(x)
  else if(typeof x==='object')b+=toXml(n,x)
  else a+=' '+n+'="'+esc(x)+'"'
 }
 return '<'+k+a+'>'+b+'</'+k+'>'
}

function parseUsers(env){
 const users=Object.create(null)
 if(env?.MUSIC_PASS)users.lx=String(env.MUSIC_PASS)
 if(typeof env?.USERS_JSON==='string'&&env.USERS_JSON.trim()){
  try{
   const extra=JSON.parse(env.USERS_JSON)
   if(extra&&typeof extra==='object'){
    for(const [k,v] of Object.entries(extra)){
     if(/^[a-zA-Z0-9_-]{1,32}$/.test(k)&&k!=='lx'&&typeof v==='string'&&v.length>=4)users[k]=v
    }
   }
  }catch{}
 }
 return users
}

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
const htmlEntities={amp:'&',lt:'<',gt:'>',nbsp:' ',quot:'"',apos:"'"}
const decodeHtml=s=>String(s||'').replace(/\\(?:&|u0026)/gi,'&').replace(/<\/?em>/gi,'').replace(/&(amp|lt|gt|nbsp|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi,(_,n)=>{
 const k=n.toLowerCase()
 if(k[0]!=='#')return htmlEntities[k]
 const c=k.startsWith('#x')?parseInt(k.slice(2),16):Number(k.slice(1))
 return c>0&&c<=0x10ffff&&!(c>=0xd800&&c<=0xdfff)?String.fromCodePoint(c):''
}).replace(/\s+/gu,' ').trim()

const searchCache=new Map()
async function searchProvider(source,q){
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

async function searchAll(query,sources=['kw','tx','kg']){
 const q=String(query||'').trim()
 if(!q)return []
 const groups=await Promise.all(sources.map(s=>searchProvider(s,q)))
 const out=[]
 for(let i=0;i<20;i++)for(const g of groups)if(g[i])out.push(g[i])
 return sources.length>1?mergeSearchRows(out):out
}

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

async function preferences(env){
 const row=await env.DB.prepare("SELECT script FROM lx_scripts WHERE id='preferences'").first()
 return displaySettings(JSON.parse(row?.script||'{}'),env.LX_TITLE_SUFFIX==='1')
}

const poolFlights=new WeakMap()
let poolCache
async function poolStatus(db){
 const row=await db.prepare("SELECT profile FROM lx_scripts WHERE id='pool_meta'").first()
 return row?.profile?JSON.parse(row.profile):{count:0,updatedAt:null}
}
async function loadPool(db){
 if(poolCache?.db===db&&poolCache.until>Date.now())return poolCache.rows
 try{
  const {updatedAt}=await poolStatus(db)
  const rows=updatedAt?(await db.prepare(`SELECT id,source,title,artist,album,duration FROM meta_tracks
   WHERE ? IN (json_extract(refs,'$._pool'),json_extract(refs,'$._priorPool')) LIMIT 2500`)
   .bind(updatedAt).all()).results:[]
  poolCache={db,rows,updatedAt,until:Date.now()+600000}
  return rows
 }catch{return []}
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
  poolCache=null
  return {ok:true,...meta,message:'底库已刷新'}
 }catch{return {ok:false,...old,message:'刷新失败，请稍后重试'}}
}
function refreshPool(db,automatic=false){
 if(!poolFlights.has(db))poolFlights.set(db,updatePool(db,automatic).finally(()=>poolFlights.delete(db)))
 return poolFlights.get(db)
}

async function refreshChartsInD1(env){
 const db=env.DB
 const {enabledCharts}=await preferences(env)
 const nowIso=new Date().toISOString()
 let okCount=0
 await Promise.all(chartDefs.filter(def=>enabledCharts.includes(def.id)).map(async def=>{
  try{
   const tracks=[]
   let coverUrl=null,data={}
   if(def.source==='wy'){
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

const memTracks=new Map()
async function rememberTracks(rows,db){
 const valid=[]
 for(const r of rows){
  if(!r?.id)continue
  memTracks.delete(r.id)
  memTracks.set(r.id,r)
  if(memTracks.size>1000)memTracks.delete(memTracks.keys().next().value)
  valid.push(r)
 }
 if(db&&valid.length){
  const nowMs=Date.now()
  const stmt=db.prepare(`INSERT INTO meta_tracks(id,source,sourceId,title,artist,album,duration,refs,coverUrl,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(id) DO UPDATE SET refs=json_patch(meta_tracks.refs,excluded.refs),coverUrl=coalesce(excluded.coverUrl,meta_tracks.coverUrl),
   title=excluded.title,artist=excluded.artist,album=excluded.album,duration=excluded.duration,
   updatedAt=excluded.updatedAt`)
  try{
   await db.batch(valid.slice(0,40).map(r=>{
    const storeRefs=r.alts?.length?{...(r.refs||{}),_alts:r.alts}:(r.refs||{})
    return stmt.bind(
     String(r.id),String(r.source||''),String(r.sourceId||''),String(r.title||''),String(r.artist||''),
     String(r.album||''),Number(r.duration)||0,JSON.stringify(storeRefs),r.coverUrl||null,nowMs
    )
   }))
  }catch{}
 }
}

function formatSong(row,added,cloudTitleSuffix){
 const label=[platforms[row.source]||row.source,'LX 点播'].filter(Boolean).join(' · ')
 const title=cloudTitleSuffix&&label?row.title+' 〔'+label+'〕':row.title
 const artistId='lxr-'+digest32(row.artist),albumId='lxa-'+digest32([row.artist,row.album||''])
 return {
  id:row.id,source:row.source,title,artist:row.artist,artistId,
  album:row.album||'在线曲库',albumId,parent:albumId,type:'music',isDir:false,isVideo:false,
  duration:row.duration||0,coverArt:row.id,suffix:'mp3',contentType:'audio/mpeg',
  ...(added||row.added?{created:added||row.added}:{}),onlinePlayable:true
 }
}

function sameSong(t,c){
 if(!t||!c||t.source===c.source)return false
 const tf=normText(t.title),cf=normText(c.title)
 const tb=normText(stripParens(t.title)),cb=normText(stripParens(c.title))
 if((!tf||tf!==cf)&&(!tb||!cb||tb!==cb))return false
 const ta=normText(stripParens(t.artist)||t.artist),ca=normText(stripParens(c.artist)||c.artist)
 if(ta&&ca&&!ca.includes(ta)&&!ta.includes(ca))return false
 if(t.duration>0&&c.duration>0&&Math.abs(t.duration-c.duration)>5)return false
 return true
}

function toDirectHttpsUrl(rawUrl){
 if(typeof rawUrl!=='string')return null
 if(rawUrl.startsWith('https://'))return rawUrl
 if(!rawUrl.startsWith('http://'))return null
 try{
  const u=new URL(rawUrl)
  if(/(?:^|\.)(?:kuwo\.cn|qqmusic\.qq\.com|kugou\.com|music\.126\.net)$/i.test(u.hostname)){
   u.protocol='https:'
   return u.href
  }
 }catch{}
 return null
}
function isFlacUrl(url){
 try{return new URL(url).pathname.toLowerCase().endsWith('.flac')}catch{return false}
}
function isOggUrl(url,ct=''){
 const m=String(ct).split(';')[0].trim().toLowerCase()
 if(m==='audio/ogg'||m==='audio/x-ogg'||m==='application/ogg')return true
 try{const p=new URL(url).pathname.toLowerCase();return p.endsWith('.ogg')||p.endsWith('.oga')}catch{return false}
}

function isKuwoUrlExpired(rawUrl,maxAgeSec=6600){
 if(typeof rawUrl!=='string')return false
 try{
  const u=new URL(rawUrl)
  if(!/(?:^|\.)kuwo\.cn$/i.test(u.hostname))return false
  const m=/^\/[0-9a-f]{32}\/([0-9a-f]{8})\//i.exec(u.pathname)
  if(!m)return false
  const signedAt=parseInt(m[1],16)
  if(!Number.isFinite(signedAt)||signedAt<=1600000000)return false
  return Math.floor(Date.now()/1000)-signedAt>maxAgeSec
 }catch{return false}
}

let scriptCache={val:null,until:0}
let chartsCache={val:null,until:0}
let circuitHydratedAt=0
const memUrlCache=new Map()
async function ensureCircuitHydrated(db,ctx){
 if(circuitHydratedAt&&Date.now()-circuitHydratedAt<5*60*1000)return
 circuitHydratedAt=Date.now()
 setCircuitTripHandler((host,skipUntil)=>{
  const p=db.prepare('INSERT OR REPLACE INTO track_cache(key,url,quality,expiresAt) VALUES(?,?,?,?)')
   .bind('__circuit__:'+host,'1','hard',skipUntil).run().catch(()=>{})
  if(ctx?.waitUntil)ctx.waitUntil(p)
 })
 try{
  const now=Date.now()
  const {results}=await db.prepare("SELECT key,expiresAt FROM track_cache WHERE key GLOB '__circuit__:*' AND expiresAt>?").bind(now).all()
  if(results?.length){
   hydrateHostCircuit(results.map(r=>({host:r.key.slice('__circuit__:'.length),skipUntil:r.expiresAt})))
  }
 }catch{}
}
async function importCloudScript(value){
 if(!isSafePublicHttpUrl(value))throw Error('无效地址')
 const response=await fetch(importAddress(value),{redirect:'manual',signal:AbortSignal.timeout(10000)})
 try{return await readSource(response.body,response.status,response.headers.get('content-length'))}
 finally{if(response.body&&!response.body.locked)await response.body.cancel().catch(()=>{})}
}

async function getActiveScript(db,fresh=false){
 if(!fresh&&scriptCache.db===db&&scriptCache.until>Date.now()&&scriptCache.val)return scriptCache.val
 const {results}=await db.prepare("SELECT * FROM lx_scripts WHERE id IN ('active','scripts')").all()
 const row=results.find(r=>r.id==='active')
 const saved=results.find(r=>r.id==='scripts')
 const parsed=row?{...row,profile:row.profile?JSON.parse(row.profile):null}:null
 if(parsed&&saved)parsed.scripts=scriptList({scripts:JSON.parse(saved.script)})
 scriptCache={db,val:parsed,until:Date.now()+60*1000}
 return parsed
}

const inflightResolve=new Map()
const failCache=new Map()
const reasonText={
 timeout:'上游解析超时（6.5s），可切换下一首或稍后重试',
 ogg:'上游仅返回 Ogg 格式，云端直连暂不支持（可用 Mac 本机转码播放）',
 expired:'上游签名链接已过期，可换其他版本或平台',
 unavailable:'上游无可用播放地址，可换其他版本或平台'
}
const history=createHistory()
let cacheGeneration=0
async function resolveWithFallback(db,row,ctx,options={}){
 const start=Date.now()
 let result
 try{
  result=await resolveUrl(db,row,ctx,options)
  return result
 }catch(error){
  result={reason:failure(error)}
  throw error
 }finally{
  history.record(row,start,{url:result?.url,mode:result?.src||'lx-wasm',reason:result?.reason})
 }
}
async function resolveUrl(db,row,ctx,{prewarm=false,bypassCache=false}={}){
 const generation=cacheGeneration
 const [cfg]=await Promise.all([getActiveScript(db),ensureCircuitHydrated(db,ctx)])
 if(!cfg?.script)return {url:null,reason:'unavailable'}
 const quality=cfg?.quality||'auto'
 const cacheKey=[cfg.updatedAt||'fast',quality,row.source,row.sourceId].join(':')
 const memHit=!bypassCache&&memUrlCache.get(cacheKey)
 if(memHit&&memHit.until>Date.now()&&!isKuwoUrlExpired(memHit.url)&&!isOggUrl(memHit.url))return {url:memHit.url,src:'lx-mem'}
 if(memHit){
  history.record(row,Date.now(),{url:memHit.url,mode:'lx-mem',ok:false,reason:isOggUrl(memHit.url)?'ogg':'expired'})
  memUrlCache.delete(cacheKey)
 }
 const cached=!bypassCache&&await db.prepare('SELECT url,expiresAt FROM track_cache WHERE key=?').bind(cacheKey).first()
 if(cached&&cached.expiresAt>Date.now()&&!isKuwoUrlExpired(cached.url)&&!isOggUrl(cached.url)){
  memUrlCache.set(cacheKey,{url:cached.url,until:cached.expiresAt})
  if(memUrlCache.size>500)memUrlCache.delete(memUrlCache.keys().next().value)
  return {url:cached.url,src:'lx-cache'}
 }
 if(cached&&!memHit)history.record(row,Date.now(),{url:cached.url,mode:'lx-cache',ok:false,reason:isOggUrl(cached.url)?'ogg':'expired'})
 const failed=!bypassCache&&failCache.get(cacheKey)
 if(failed&&failed.until>Date.now())return {url:null,src:'fail-cache',reason:failed.reason||'unavailable'}
 if(inflightResolve.has(cacheKey))return inflightResolve.get(cacheKey)
 // Never let background prewarm compete with an active user request or storm upstream APIs.
 if(prewarm&&inflightResolve.size>=1)return {url:null,reason:'skipped'}

 const saveCache=(url,q)=>{
  if(generation!==cacheGeneration||isKuwoUrlExpired(url)||isOggUrl(url))return
  failCache.delete(cacheKey)
  const exp=Date.now()+15*60*1000
  memUrlCache.set(cacheKey,{url,until:exp})
  if(memUrlCache.size>500)memUrlCache.delete(memUrlCache.keys().next().value)
  const p=db.prepare('INSERT OR REPLACE INTO track_cache(key,url,quality,expiresAt) VALUES(?,?,?,?)').bind(cacheKey,url,q||'',exp).run().catch(()=>{})
  if(ctx?.waitUntil)ctx.waitUntil(p)
  else return p
 }
 const rememberFail=reason=>{
  if(generation===cacheGeneration&&!(prewarm&&reason==='timeout')){
   const ttl=reason==='timeout'?10*1000:5*60*1000
   failCache.set(cacheKey,{until:Date.now()+ttl,reason})
   if(failCache.size>500)failCache.delete(failCache.keys().next().value)
  }
  return {url:null,reason}
 }

 const innerWork=(async()=>{
  let missing='unavailable'
  const onTrace=trace=>{if(trace.err&&/timeout|abort/i.test(trace.err))missing='timeout'}
  const tryOne=async target=>{
   let oggHit=null,expiredHit=null
   for(const entry of enabledScripts(cfg,cfg.profile,target.source)){
    const declared=entry.profile?.sources?.[target.source]
    if(target.source==='wy'&&!declared?.length)continue
    const qs=quality!=='auto'?[quality]:(Array.isArray(declared)&&declared.length?(declared.includes('128k')?['128k',...declared.filter(q=>q==='320k'||q==='flac')]:[declared[0]]):['128k'])
    for(let i=0;i<qs.length;i++){
     const q=qs[i]
     const started=Date.now()
     const url=await resolveWasmLX(entry.script,target,{quality:q,maxRequests:20,timeoutMs:2500,onTrace}).catch(()=>null)
     if(!url){if(quality==='auto'&&i===0)break;continue}
     const expired=isKuwoUrlExpired(url)
     if(!expired&&!isOggUrl(url))return {url,quality:q}
     history.record(target,started,{url,mode:'lx-wasm',ok:false,reason:expired?'expired':'ogg'})
     if(expired){expiredHit={url,quality:q,expired:true};continue}
     if(!oggHit)oggHit={url,quality:q,ogg:true}
    }
   }
   return oggHit||expiredHit
  }
  if(row.source==='kw'){
   const primary=await tryOne(row)
   if(primary?.url&&!primary.ogg&&!primary.expired){
    await saveCache(primary.url,primary.quality)
    return {url:primary.url,src:'lx-wasm'}
   }
   // If kw missed and merged search already attached alternate platforms, try them before giving up.
   const alts=Array.isArray(row.alts)?row.alts:[]
   for(const alt of alts.slice(0,2)){
    const fb=await tryOne(alt)
    if(fb?.url&&!fb.ogg&&!fb.expired){
     await saveCache(fb.url,fb.quality)
     return {url:fb.url,src:'lx-wasm-'+alt.source}
    }
   }
   if(primary?.ogg)return rememberFail('ogg')
   if(primary?.expired)return rememberFail('expired')
   return rememberFail(missing)
  }
  // For tx/kg/wy, race primary resolve against merged/searched Kuwo exact-match resolve in parallel.
  let sawOgg=false,sawExpired=false
  const pPrimary=tryOne(row).then(r=>{
   if(r?.url&&!r.ogg&&!r.expired)return {url:r.url,quality:r.quality,src:'lx-wasm'}
   if(r?.ogg)sawOgg=true
   if(r?.expired)sawExpired=true
   return Promise.reject()
  })
  const pKuwo=(async()=>{
   const mergedKw=(Array.isArray(row.alts)?row.alts:[]).find(a=>a?.source==='kw')
   const candidate=mergedKw||await (async()=>{
    const q=((stripParens(row.title)||row.title)+' '+(stripParens(row.artist)||row.artist||'')).trim()
    return (await searchAll(q,['kw'])).filter(c=>sameSong(row,c))[0]
   })()
   if(!candidate)return Promise.reject()
   const fb=await tryOne(candidate)
   if(fb?.url&&!fb.ogg&&!fb.expired)return {url:fb.url,quality:fb.quality,src:'lx-wasm-kw'}
   if(fb?.ogg)sawOgg=true
   if(fb?.expired)sawExpired=true
   return Promise.reject()
  })()
  const winner=await Promise.any([pPrimary,pKuwo]).catch(()=>null)
  if(winner?.url){
   await saveCache(winner.url,winner.quality)
   return {url:winner.url,src:winner.src}
  }
  if(sawOgg)return rememberFail('ogg')
  if(sawExpired)return rememberFail('expired')
  return rememberFail(missing)
 })()

 let timer
 const work=Promise.race([
  innerWork,
  new Promise(resolve=>{timer=setTimeout(()=>resolve(rememberFail('timeout')),6500)})
 ]).finally(()=>{clearTimeout(timer);if(inflightResolve.get(cacheKey)===work)inflightResolve.delete(cacheKey)})

 inflightResolve.set(cacheKey,work)
 return work
}

const coverCache=new Map()
async function fetchCoverUrl(row){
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

async function fetchLyrics(row){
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

function parseStructured(text,artist,title){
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

function cloudSettingsHtml(){
 return `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>LX-MusicGate · 设置</title>
<style>${settingsStyles}</style></head><body>
<main class="wrap">
${settingsHeader}
<form class="card" id="loginCard">
 <h2>连接 LX-MusicGate</h2>
 <label>用户名<input id="u" type="text" autocomplete="username"></label>
 <label>密码<input id="p" type="password" autocomplete="current-password"></label>
 <button class="primary" id="loginBtn">连接服务</button>
 <pre class="result" role="status" id="loginMsg" hidden></pre>
</form>
<div id="main" hidden>
 ${settingsTabs}
 <section role="tabpanel" id="overview" aria-labelledby="tab-overview" hidden>
  <div class="card">
   <h2>服务状态</h2>
   <p id="account"></p>
   <small id="activeScript"></small>
   <small id="chartCount"></small>
  </div>
  ${userCard(true)}
 </section>
 <section role="tabpanel" id="sources" aria-labelledby="tab-sources">
  <p class="card note" id="guestNote" hidden>当前账号仅可管理个人歌单，音源与系统设置需主账号 lx 操作。</p>
  <div class="card" id="sourceCard">
   <h2><label for="script">洛雪音源脚本</label></h2>
   <p class="note">所有用户共享此音源。</p>
   ${scriptControls()}
   <div class="tools">
    <label>播放音质<select id="quality"><option value="auto">自动</option><option value="128k">128k</option><option value="320k">320k</option><option value="flac">FLAC</option><option value="flac24bit">FLAC 24-bit</option></select></label>
    <label>播放方式<select id="streamMode"><option value="redirect">302 直连（推荐）</option><option value="proxy">Worker 流式代理</option></select></label>
   </div>
   <textarea id="script" rows="8" spellcheck="false" placeholder="在此粘贴 LX 自定义源 .js 脚本"></textarea>
   <div class="tools"><button class="primary" id="saveScript">保存脚本</button></div>
   <pre class="result" role="status" id="saveMsg"></pre>
  </div>
 </section>
 <section role="tabpanel" id="playlists" aria-labelledby="tab-playlists" hidden>
  ${displayCard}
  <div class="card">
   <h2><label for="wyInput">导入网易云公开歌单</label></h2>
   <p class="note">歌单将保存到当前账号。</p>
   <div class="tools"><input type="text" id="wyInput" placeholder="粘贴歌单链接 / 歌单 ID"></div>
   <button class="primary" id="wyBtn">导入歌单</button>
   <pre class="result" role="status" id="wyMsg" hidden></pre>
  </div>
  <div class="card" id="chartCard">
   <h2>公开榜单</h2>
   <div class="tools"><button id="refreshCharts">立即刷新已启用榜单</button></div>
   <pre class="result" role="status" id="chartMsg"></pre>
  </div>
  ${poolCard}
 </section>
 <section role="tabpanel" id="diagnostics" aria-labelledby="tab-diagnostics" hidden>
  ${diagnosticsHtml}
  <div class="card" id="probeCard">
  <h2>出口与 WASM 探测</h2>
  <p class="note">检查 Cloudflare 网络出口、平台搜索与 QuickJS WASM 解析。</p>
  <div class="tools"><button class="primary" id="probeBtn">开始探测</button></div>
  <pre class="result" role="status" id="statusMsg"></pre>
  </div>
 </section>
</div>
</main>
<script>
${settingsNavigation}
let auth={u:'',p:''}
const $=id=>document.getElementById(id)
const call=(action,extra={})=>fetch('/api/sources',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...auth,...extra})}).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.message||'请求失败');return d})
${managementJs}
const management=bindManagement(call,true)
${poolJs}
const renderPool=bindPool(call)
${diagnosticsJs}
bindDiagnostics(call)
$('logout').onclick=()=>location.reload()
$('loginCard').onsubmit=async event=>{
 event.preventDefault()
 $('loginBtn').disabled=true
 auth={u:$('u').value.trim(),p:$('p').value}
 try{
  const d=await call('read')
  management(d)
  renderPool(d.pool)
  const isAdmin=d.admin===true
  $('guestNote').hidden=isAdmin
  $('sourceCard').hidden=!isAdmin
  $('chartCard').hidden=!isAdmin
  $('refreshPool').hidden=!isAdmin
  $('clearCache').hidden=$('resetCircuit').hidden=$('probeCard').hidden=!isAdmin
  $('loginCard').hidden=true;$('main').hidden=false
  $('quality').value=d.config?.quality||'auto'
  $('streamMode').value=d.config?.streamMode||'redirect'
  showScripts(d.scripts)
  $('script').value=d.config?.script||''
  $('p').value=''
  $('logout').hidden=false
  $('session').textContent='已登录 · '+d.user
  $('session').dataset.on='yes'
  $('account').textContent='当前用户 · '+d.user+(isAdmin?'（主账号）':'')
  $('chartCount').textContent='公开榜单 · '+d.chartCount+' 张'
  $('activeScript').textContent='音源脚本 · '+(d.config?.name||'未配置')
 }catch(e){$('loginMsg').hidden=false;$('loginMsg').textContent=e.message}
 finally{$('loginBtn').disabled=false}
}
const scriptEditor=$('script')
${scriptControlsJs}
$('saveScript').onclick=()=>changeScript('saveScript',{script:scriptEditor.value})
async function changeScript(action,fields){
 $('saveMsg').textContent='正在用 QuickJS WASM 识别脚本并写入 D1…'
 try{
  const d=await call(action,{...fields,quality:$('quality').value,streamMode:$('streamMode').value})
  showScripts(d.scripts)
  scriptEditor.value=d.script
  scriptAddress.value=''
  $('activeScript').textContent='音源脚本 · '+(d.profile?.name||'未配置')
  $('saveMsg').textContent=d.message
 }catch(e){$('saveMsg').textContent=e.message}
}
$('refreshCharts').onclick=async()=>{
 $('chartMsg').textContent='正在刷新已启用榜单…'
 try{
  const d=await call('refreshCharts')
  $('chartMsg').textContent=d.message
  $('chartCount').textContent='公开榜单 · '+d.count+' 张'
 }catch(e){$('chartMsg').textContent=e.message}
}
$('probeBtn').onclick=async()=>{
 $('statusMsg').textContent='正在实测 CF 出口搜索与 QuickJS WASM 解析…'
 try{
  const d=await call('probe')
  const sc=d.searchCounts||{}
  const w=typeof d.wasmInit==='string'?d.wasmInit:d.wasmInit?.ok?'初始化 '+d.wasmInit.ms+' ms（'+(d.wasmInit.sources||[]).join('/')+'）':'失败'
  const fmt=r=>r?(r.ok?'成功':'失败')+' '+r.ms+' ms'+(r.host?' · '+r.host:''):'无'
  $('statusMsg').textContent=['搜索 '+d.searchMs+' ms（酷我 '+sc.kw+' / QQ '+sc.tx+' / 酷狗 '+sc.kg+'）','WASM · '+w,'试解 1 · '+fmt(d.firstResolve),'试解 2 · '+fmt(d.secondResolve)].join('\\n')
 }catch(e){$('statusMsg').textContent=e.message}
}
$('wyBtn').onclick=async()=>{
 $('wyMsg').hidden=false;$('wyMsg').textContent='正在读取网易云歌单并匹配曲目…'
 try{const d=await call('importNetease',{input:$('wyInput').value.trim()});$('wyMsg').textContent=d.message}catch(e){$('wyMsg').textContent=e.message}
}
</script></body></html>`
}

async function checkAudio(db,row){
 const result=await resolveWithFallback(db,row,null,{bypassCache:true})
 if(!result.url)return {reason:result.reason}
 let url=result.url
 try{
  const signal=AbortSignal.timeout(8000)
  let res
  for(let hop=0;hop<=3;hop++){
   if(!isSafePublicHttpUrl(url))return {reason:'unavailable'}
   res=await fetch(url,{headers:{Range:'bytes=0-2047'},redirect:'manual',signal})
   if(![301,302,303,307,308].includes(res.status)||!res.headers.has('location')||hop===3)break
   await res.body?.cancel()
   url=new URL(res.headers.get('location'),url).href
  }
  const details=audioDetails(url,res.status,res.headers.get('content-type'))
  const reader=res.body?.getReader()
  try{
   if([403,410].includes(res.status))return {...details,reason:'expired'}
   if(![200,206].includes(res.status)||!reader||!details.contentType)return {...details,reason:'upstream'}
   const {value}=await reader.read()
   const prefix=new TextDecoder().decode(value?.subarray(0,128))
   if(isOggUrl(url,details.contentType)||prefix.startsWith('OggS'))return {...details,reason:'ogg'}
   const ok=!!value?.length&&!/^\s*[<{]/.test(prefix)
   return {...details,ok,reason:ok?'':'upstream'}
  }finally{await reader?.cancel().catch(()=>{})}
 }catch(error){return {url,reason:failure(error)}}
}

async function handleApi(req,env){
 if(req.method!=='POST')return Response.json({ok:false,message:'Method not allowed'},{status:405})
 const users=parseUsers(env)
 let data
 try{data=await req.json()}catch{return Response.json({ok:false,message:'Invalid JSON'},{status:400})}
 const u=String(data?.u||''),p=String(data?.p||'')
 if(!users[u]||!safeEq(p,users[u]))return Response.json({ok:false,message:'账号或密码错误'},{status:401})
 const db=env.DB
 const admin=u==='lx'
 if(data.action==='listUsers'){
  if(!admin)return Response.json({ok:false,message:'需要管理员权限'},{status:403})
  const {results}=await db.prepare('SELECT username,COUNT(*) AS n FROM user_playlists GROUP BY username').all()
  const counts=new Map(results.map(r=>[r.username,r.n]))
  return Response.json({ok:true,users:Object.keys(users).map(username=>({username,primary:username==='lx',playlists:counts.get(username)||0}))},{headers:privateHeaders})
 }
 if(data.action==='setDisplaySettings'){
  if(!admin)return Response.json({ok:false,message:'需要管理员权限'},{status:403})
  if(!validDisplay(data.display))return Response.json({ok:false,message:'显示设置无效'},{status:400})
  const display=displaySettings(data.display)
  await db.prepare("INSERT OR REPLACE INTO lx_scripts(id,script,updatedAt) VALUES('preferences',?,?)")
   .bind(JSON.stringify(display),new Date().toISOString()).run()
  return Response.json({ok:true,display})
 }
 if(data.action==='probeTrack')return Response.json(await probeTrack(data.query,searchAll,row=>checkAudio(db,row),history),{headers:privateHeaders})
 if(['diagnostics','resetCircuit','clearCache'].includes(data.action)){
  if(!admin&&data.action!=='diagnostics')return Response.json({ok:false,message:'需要管理员权限'},{status:403})
  if(data.action==='resetCircuit'){
   await db.prepare("DELETE FROM track_cache WHERE key GLOB '__circuit__:*'").run()
   resetHostCircuit()
  }else await ensureCircuitHydrated(db)
  if(data.action==='clearCache'){
   await db.prepare("DELETE FROM track_cache WHERE key NOT GLOB '__circuit__:*'").run()
   cacheGeneration++
   for(const map of [memUrlCache,failCache,memTracks,inflightResolve,searchCache,coverCache])map.clear()
   chartsCache={val:null,until:0}
   scriptCache={val:null,until:0}
  }
  const cache={memUrlCache:memUrlCache.size,failCache:failCache.size,memTracks:memTracks.size,chartsCache:!!chartsCache.val&&chartsCache.until>Date.now()}
  return Response.json({ok:true,circuit:getHostCircuit(),logs:history.read(),cache},{headers:privateHeaders})
 }
 if(data.action==='poolStatus')return Response.json({ok:true,...await poolStatus(db)})
 if(data.action==='refreshPool'){
  if(!admin)return Response.json({ok:false,message:'需要管理员权限'},{status:403})
  return Response.json(await refreshPool(db))
 }
 if(data.action==='read'){
  const cfg=await getActiveScript(db,true)
  const display=await preferences(env)
  const {results}=await db.prepare('SELECT id FROM charts').all()
  return Response.json({ok:true,pool:await poolStatus(db),user:u,admin,display,chartCount:results.filter(c=>display.enabledCharts.includes(c.id)).length,scripts:admin?metadata(scriptList(cfg)):[],config:cfg?(admin?{name:cfg.name,version:cfg.version,quality:cfg.quality,streamMode:cfg.streamMode,profile:cfg.profile,script:cfg.script}:{name:cfg.name,version:cfg.version,quality:cfg.quality,streamMode:cfg.streamMode}):null})
 }
 if(data.action==='listScripts')return Response.json({ok:true,scripts:metadata(scriptList(await getActiveScript(db,true)))})
 if(scriptActions.includes(data.action)){
  if(!admin)return Response.json({ok:false,message:'需要管理员权限'},{status:403})
  try{
   let detail
   if(['addScript','saveScript'].includes(data.action)){
    if(data.url)data.script=await importCloudScript(data.url)
    detail=await describeWasmLX(checkSource(data.script))
   }
   const cfg=await getActiveScript(db,true)
   const scripts=updateScripts(scriptList(cfg),data,detail)
   const primary=scripts.find(s=>s.enabled)
   const quality=['auto','128k','320k','flac','flac24bit'].includes(data.quality)?data.quality:cfg?.quality||'auto'
   const streamMode=['proxy','redirect'].includes(data.streamMode)?data.streamMode:cfg?.streamMode||'redirect'
   const updatedAt=new Date().toISOString()
   const put=(id,script,name='',version='',profile=null)=>db.prepare(
    "INSERT OR REPLACE INTO lx_scripts(id,name,version,mode,quality,streamMode,script,profile,updatedAt) VALUES(?,?,?,'lx',?,?,?,?,?)")
    .bind(id,name,version,quality,streamMode,script,JSON.stringify(profile),updatedAt)
   await db.batch([
    put('active',primary?.script||'',primary?.name,primary?.version,primary?.profile),
    put('scripts',JSON.stringify(scripts)),
    db.prepare("DELETE FROM track_cache WHERE key NOT GLOB '__circuit__:*'")
   ])
   cacheGeneration++
   inflightResolve.clear()
   scriptCache={val:null,until:0}
   memUrlCache.clear()
   failCache.clear()
   return Response.json({ok:true,scripts:metadata(scripts),script:primary?.script||'',profile:primary?.profile||null,message:'脚本列表已保存到 D1。'})
  }catch{
   return Response.json({ok:false,message:'保存失败，请检查脚本、公开直链或列表状态。'},{status:400})
  }
 }
 if(data.action==='refreshCharts'){
  if(!admin)return Response.json({ok:false,message:'需要管理员权限'},{status:403})
  const n=await refreshChartsInD1(env)
  chartsCache={val:null,until:0}
  return Response.json({ok:true,count:n,message:'已刷新 '+n+' 张榜单写入 D1。'})
 }
 if(data.action==='probe'){
  if(!admin)return Response.json({ok:false,message:'需要管理员权限'},{status:403})
  const t0=Date.now()
  const [kw,tx,kg]=await Promise.all(['kw','tx','kg'].map(s=>searchProvider(s,'恋人')))
  const searchMs=Date.now()-t0
  let wasmInit='no-script',firstResolve=null,secondResolve=null
  const cfg=await getActiveScript(db)
  if(cfg?.script){
   const t1=Date.now()
   try{
    const prof=await describeWasmLX(cfg.script)
    wasmInit={ok:true,ms:Date.now()-t1,sources:prof.sources}
   }catch(e){wasmInit={ok:false,ms:Date.now()-t1,error:failure(e)}}
   const testSong=async row=>{
    if(!row)return null
    const trace=[],start=Date.now()
    const onTrace=({host,status,ms})=>trace.push({host,status,ms})
    const url=await resolveWasmLX(cfg.script,row,{quality:'128k',maxRequests:20,timeoutMs:2500,onTrace}).catch(()=>null)
    const {ok,ms,host}=history.record(row,start,{url,mode:'probe',reason:url?'':'unavailable'})
    return {ok,ms,host,trace}
   }
   firstResolve=await testSong(kw[0])
   secondResolve=await testSong(kw[1])
  }
  return Response.json({ok:true,searchMs,searchCounts:{kw:kw.length,tx:tx.length,kg:kg.length},wasmInit,firstResolve,secondResolve})
 }
 if(data.action==='importNetease'){
  const m=/(?:playlist\?(?:[^#\s]*&)?id=|\/playlist\/)(\d+)|^(\d+)$/i.exec(String(data.input||'').trim())
  const pid=m?.[1]||m?.[2]
  if(!pid)return Response.json({ok:false,message:'请输入有效网易云歌单链接或 ID'},{status:400})
  const r=await fetch('https://music.163.com/api/v6/playlist/detail?id='+pid+'&n=100',{headers:{'User-Agent':'Mozilla/5.0',Referer:'https://music.163.com/'},signal:AbortSignal.timeout(6000)})
  const d=await r.json()
  const pl=d?.playlist
  if(!pl?.tracks?.length)return Response.json({ok:false,message:'歌单为空或设为私密'},{status:400})
  const ids=[],nowIso=new Date().toISOString()
  for(const raw of pl.tracks.slice(0,50)){
   const title=String(raw?.name||'').trim(),artist=(raw?.ar||[]).map(x=>x?.name).filter(Boolean).join('、')
   const dt=Math.round((Number(raw?.dt)||0)/1000)
   if(!title||!artist)continue
   const rows=await searchAll(stripParens(title)+' '+stripParens(artist),['kw','tx','kg'])
   const hit=rows.find(c=>sameSong({source:'wy',title,artist,duration:dt},c))
   if(!hit)continue
   const cUrl=typeof raw?.al?.picUrl==='string'?raw.al.picUrl.replace(/^http:\/\//i,'https://'):hit.coverUrl
   await db.prepare(`INSERT OR REPLACE INTO user_tracks(username,id,source,sourceId,title,artist,album,duration,refs,coverUrl,added) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(u,hit.id,hit.source,hit.sourceId,hit.title,hit.artist,hit.album,hit.duration,JSON.stringify(hit.refs||{}),cUrl,nowIso).run()
   ids.push(hit.id)
  }
  if(!ids.length)return Response.json({ok:false,message:'未匹配到可播曲目'},{status:400})
  const plId='pl-'+crypto.randomUUID()
  await db.prepare('INSERT INTO user_playlists(id,username,name,comment,shared,created,changed,entries) VALUES(?,?,?,?,0,?,?,?)')
   .bind(plId,u,String(pl.name).slice(0,120),'网易云公开歌单导入',nowIso,nowIso,JSON.stringify(ids)).run()
  return Response.json({ok:true,message:'已导入《'+pl.name+'》：匹配 '+ids.length+'/'+Math.min(50,pl.tracks.length)+' 首。'})
 }
 return Response.json({ok:false,message:'Unknown action'},{status:400})
}

async function loadCharts(db){
 if(chartsCache.until>Date.now()&&chartsCache.val)return chartsCache.val
 const {results}=await db.prepare('SELECT * FROM charts').all()
 const val=results?.length?results.map(r=>({...r,tracks:JSON.parse(r.tracks||'[]')})):[]
 chartsCache={val,until:Date.now()+60*1000}
 return val
}

const lastListByUser=new Map()
const playlistBurstWindow=[]
const playlistPrewarmAt=new Map()
function shouldPrewarmPlaylist(listId){
 const now=Date.now()
 while(playlistBurstWindow.length&&now-playlistBurstWindow[0]>1200)playlistBurstWindow.shift()
 playlistBurstWindow.push(now)
 if(playlistBurstWindow.length>2)return false
 const last=playlistPrewarmAt.get(listId)||0
 if(now-last<60000)return false
 playlistPrewarmAt.set(listId,now)
 return true
}
function prewarmNextTracks(db,username,trackId,ctx){
 if(!ctx?.waitUntil||!trackId)return
 const lists=[]
 const last=lastListByUser.get(username)
 if(last?.length)lists.push(last)
 if(chartsCache.val?.length)for(const c of chartsCache.val)if(c.tracks?.length)lists.push(c.tracks)
 for(const list of lists){
  const idx=list.findIndex(t=>t?.id===trackId)
  if(idx>=0){
   const next=list[idx+1]
   if(next?.id&&next.id!==trackId)ctx.waitUntil(resolveWithFallback(db,next,ctx,{prewarm:true}).catch(()=>{}))
   break
  }
 }
}

async function findTrack(db,username,id){
 if(!id)return null
 if(memTracks.has(id))return memTracks.get(id)
 if(chartsCache.val?.length){
  for(const c of chartsCache.val){
   const t=c.tracks.find(x=>x.id===id)
   if(t){memTracks.set(id,t);return t}
  }
 }
 const saved=await db.prepare('SELECT * FROM user_tracks WHERE username=? AND id=?').bind(username,id).first()
 if(saved){
  const row={...saved,refs:JSON.parse(saved.refs||'{}')}
  memTracks.set(id,row)
  return row
 }
 const meta=await db.prepare('SELECT * FROM meta_tracks WHERE id=?').bind(id).first().catch(()=>null)
 if(meta){
  const parsed=JSON.parse(meta.refs||'{}')
  const {_alts,_pool,_priorPool,...refs}=parsed
  const row={...meta,refs,...(Array.isArray(_alts)&&_alts.length?{alts:_alts}:{})}
  memTracks.set(id,row)
  return row
 }
 const charts=await loadCharts(db)
 for(const c of charts){
  const t=c.tracks.find(x=>x.id===id)
  if(t){memTracks.set(id,t);return t}
 }
 return null
}

async function saveTrackIfNeeded(db,username,row){
 if(!row?.id)return
 await db.prepare(`INSERT OR IGNORE INTO user_tracks(username,id,source,sourceId,title,artist,album,duration,refs,coverUrl,added) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  .bind(username,row.id,row.source,row.sourceId,row.title,row.artist,row.album||'',row.duration||0,JSON.stringify(row.refs||{}),row.coverUrl||null,new Date().toISOString()).run()
}

const lastPlayedByUser=new Map()
async function findTrackByMeta(rawArtist,rawTitle,username=''){
 const artist=String(rawArtist||'').trim(),title=String(rawTitle||'').trim()
 if(!title)return null
 const normMeta=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s()（）【】\[\]·・\-_,.，。!！?？'"“”‘’|｜《》]/gu,'')
 const stripMeta=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/[|｜].*$/u,' ').replace(/\s+/gu,' ').trim()
 const nt=normMeta(stripMeta(title))||normMeta(title),na=normMeta(stripMeta(artist))||normMeta(artist)
 const score=r=>{
  if(!r?.title)return -1
  const rt=normMeta(stripMeta(r.title))||normMeta(r.title),ra=normMeta(stripMeta(r.artist))||normMeta(r.artist)
  const titleHit=rt===nt?2:(rt.startsWith(nt)||nt.startsWith(rt)?1:0)
  if(!titleHit)return -1
  const artistHit=!na?1:(ra===na?3:(ra.includes(na)||na.includes(ra)?2:0))
   const exactBonus=normMeta(r.title)===normMeta(title)?1:0
   return artistHit*10+titleHit*2+exactBonus
 }
 const pick=rows=>{
  let best=null,bestScore=-1
  for(const r of rows){const s=score(r);if(s>bestScore){bestScore=s;best=r}}
  return bestScore>=12?best:(bestScore>=10&&!na?best:null)
 }
 const recent=username?lastPlayedByUser.get(username):null
 if(recent&&Date.now()-recent.at<180000&&score(recent.row)>=12)return recent.row
 let match=pick(memTracks.values())
 if(!match&&chartsCache.val?.length){
  for(const c of chartsCache.val){match=pick(c.tracks||[]);if(match)break}
 }
 if(!match){
  const q=(stripMeta(title)+' '+stripMeta(artist)).trim()
  if(q){
   const found=await searchAll(q,['kw','tx','kg']).catch(()=>[])
   match=pick(found)
  }
 }
 return match
}

export default {
 async scheduled(event,env,ctx){
  if(env?.DB)ctx.waitUntil(Promise.all([refreshChartsInD1(env),refreshPool(env.DB,true).catch(()=>null)]).then(([count])=>count))
 },
 async fetch(req,env,ctx){
  const u=new URL(req.url.replace(/^([^:]+:\/\/[^/]+)\/{2,}/,'$1/'))
  const p=u.searchParams
  if(req.method==='POST'&&req.headers.get('content-type')?.includes('application/x-www-form-urlencoded')){
   const body=new URLSearchParams(await req.text())
   for(const k of new Set(body.keys()))p.delete(k)
   for(const [k,v] of body)p.append(k,v)
  }
  if(u.pathname==='/'||u.pathname==='/settings'){
   return new Response(cloudSettingsHtml(),{headers:{...privateHeaders,'Content-Type':'text/html; charset=utf-8'}})
  }
  if(u.pathname==='/api/sources')return handleApi(req,env)

  const get=k=>p.get(k)||''
  const multi=k=>[...p.getAll(k),...p.getAll(k+'[]')]
  const reply=(obj,extraHeaders={},status=200)=>{
   const v={status:obj.error?'failed':'ok',version:'1.16.1',type:'LX-Cloud',serverVersion:'1.0.0',openSubsonic:true,...obj}
   return get('f')==='json'
    ?new Response(JSON.stringify({'subsonic-response':v}),{status,headers:{...privateHeaders,...extraHeaders,'Content-Type':'application/json; charset=utf-8'}})
    :new Response('<?xml version="1.0" encoding="UTF-8"?>'+toXml('subsonic-response',{xmlns:'http://subsonic.org/restapi',...v}),{status,headers:{...privateHeaders,...extraHeaders,'Content-Type':'application/xml; charset=utf-8'}})
  }

  const users=parseUsers(env)
  const currentUser=get('u')
  const pass=Object.hasOwn(users,currentUser)?users[currentUser]:''
  let pw=get('p')
  if(/^enc:(?:[\da-f]{2})+$/i.test(pw))pw=Buffer.from(pw.slice(4),'hex').toString()
  if(!pass||!(get('t')?get('s')&&safeEq(get('t'),md5Hex(pass+get('s'))):safeEq(pw,pass))){
   return reply({error:{code:40,message:'Authentication failed'}})
  }

  const action=u.pathname.match(/^\/rest\/(\w+)(?:\.view)?$/)?.[1]
  if(!action)return new Response(null,{status:404})
  const db=env.DB
  const missing={error:{code:70,message:'Not found'}}
  if(ctx?.waitUntil&&req.method==='GET'&&['getSong','getLyrics','getLyricsBySongId'].includes(action)){
   const wid=get('id')
   if(wid.startsWith('lx-')){
    ctx.waitUntil(findTrack(db,currentUser,wid).then(tr=>tr?resolveWithFallback(db,tr,ctx,{prewarm:true}):null).catch(()=>{}))
   }
  }

  if(action==='ping')return reply({})
  if(action==='getLicense')return reply({license:{valid:true}})
  if(action==='getOpenSubsonicExtensions')return reply({openSubsonicExtensions:['formPost','songLyrics','indexBasedQueue','topSongsByArtistId'].map(name=>({name,versions:[1]}))})
  if(action==='getUser'){
   if(get('username')&&get('username')!==currentUser)return reply({error:{code:50,message:'Not authorized'}})
   return reply({user:{username:currentUser,streamRole:true,downloadRole:true,adminRole:false,settingsRole:false,uploadRole:false,playlistRole:true,coverArtRole:false,commentRole:false,podcastRole:false,jukeboxRole:false,shareRole:false,videoConversionRole:false,scrobblingEnabled:true,folder:[1]}})
  }
  if(action==='getMusicFolders')return reply({musicFolders:{musicFolder:[{id:1,name:'云端曲库'}]}})
  const display=['stream','download'].includes(action)?null:await preferences(env)
  const toSong=(row,added)=>formatSong(row,added,display.titleSuffix)
  const visibleCharts=async()=>(await loadCharts(db)).filter(c=>display.enabledCharts.includes(c.id))
  if(action==='getScanStatus'||action==='startScan'){
   const charts=await visibleCharts()
   const pool=action==='getScanStatus'?await loadPool(db):[]
   const count=new Set([...charts.flatMap(c=>c.tracks),...pool].map(t=>t.id)).size
   return reply({scanStatus:{scanning:false,count}})
  }

  let _charts=null,_savedRows=null,_stars=null,_chartSongs=null,_baseSongs=null
  const ensureCharts=async()=>{if(!_charts)_charts=await visibleCharts();return _charts}
  const ensureChartSongs=async()=>{if(!_chartSongs){const cs=await ensureCharts();_chartSongs=cs.flatMap(c=>c.tracks.map(t=>toSong(t,c.updated)))}return _chartSongs}
  const ensureStars=async()=>{
   if(!_stars){
    const starRows=(await db.prepare('SELECT id,at FROM user_stars WHERE username=? ORDER BY at DESC').bind(currentUser).all()).results||[]
    _stars=new Map(starRows.map(r=>[r.id,r.at]))
   }
   return _stars
  }
  const ensureBaseSongs=async()=>{
   if(!_baseSongs){
    const [cs,saved]=await Promise.all([
     ensureChartSongs(),
     db.prepare('SELECT * FROM user_tracks WHERE username=?').bind(currentUser).all()
    ])
    _savedRows=saved.results?.map(r=>({...r,refs:JSON.parse(r.refs||'{}')}))||[]
    _baseSongs=_savedRows.map(r=>toSong(r)).concat(cs.filter(s=>!_savedRows.some(r=>r.id===s.id)))
   }
   return _baseSongs
  }
  const markStars=(obj,stars)=>{
   if(!obj||typeof obj!=='object'||!stars?.size)return
   if(stars.has(obj.id))obj.starred=stars.get(obj.id)
   for(const val of Object.values(obj))if(val&&typeof val==='object')markStars(val,stars)
  }

  if(['search','search2','search3'].includes(action)){
   let q=(action==='search'?get('any'):get('query')).normalize('NFKC').trim().replace(/^[*"“《]+|[*"”》]+$/gu,'').trim()
   q=q.replace(/^可播放(?:\s+|:\s*)/u,'').trim()
   const {selected:sel,term}=searchPrefix(q)
   q=term
   let remote=[]
   if(q&&sel!=='local'){
    remote=await searchAll(q,sel?[sel]:['kw','tx','kg'])
    await rememberTracks(remote,db)
    if(ctx?.waitUntil&&remote[0])ctx.waitUntil(resolveWithFallback(db,remote[0],ctx,{prewarm:true}).catch(()=>{}))
   }
   const stars=await ensureStars()
   const hits=remote.length?remote.map(r=>({...toSong(r),remoteHit:true})):await ensureBaseSongs()
   const pClone=new URLSearchParams(p);pClone.set('query',q)
   const res=catalog(hits,action,k=>pClone.get(k)||'',stars)
   markStars(res,stars);return reply(res)
  }

  if(action==='getPlaylists'){
   const [charts,plRes]=await Promise.all([
    display.includeChartsInPlaylists?ensureCharts():[],
    db.prepare('SELECT * FROM user_playlists WHERE username=? ORDER BY rowid').bind(currentUser).all()
   ])
   const userPls=(plRes.results||[]).map(r=>{
    const ids=JSON.parse(r.entries||'[]')
    return {id:r.id,name:r.name,owner:currentUser,comment:r.comment,public:!!r.shared,created:r.created,changed:r.changed,songCount:ids.length,duration:0,...(ids[0]?{coverArt:ids[0]}:{})}
   })
   const chartPls=charts.map(c=>({
    id:c.id,name:c.name,owner:'system',comment:c.comment,public:true,created:c.updated,changed:c.updated,
    songCount:c.tracks.length,duration:c.tracks.reduce((s,t)=>s+(t.duration||0),0),coverArt:c.id
   }))
   return reply({playlists:{playlist:userPls.concat(chartPls)}})
  }
  if(action==='getPlaylist'){
   const id=get('id')
   if(id.startsWith('chart-')){
    const charts=await ensureCharts()
    const ch=charts.find(c=>c.id===id)
    if(ch){
     rememberTracks(ch.tracks,null)
     lastListByUser.set(currentUser,ch.tracks)
     if(ctx?.waitUntil&&ch.tracks.length&&shouldPrewarmPlaylist(ch.id)){
      ctx.waitUntil(resolveWithFallback(db,ch.tracks[0],ctx,{prewarm:true}).catch(()=>{}))
     }
     return reply({playlist:{id:ch.id,name:ch.name,owner:'system',comment:ch.comment,public:true,created:ch.updated,changed:ch.updated,songCount:ch.tracks.length,duration:ch.tracks.reduce((s,t)=>s+(t.duration||0),0),coverArt:ch.id,entry:ch.tracks.map(t=>publicSong(toSong(t,ch.updated)))}})
    }
   }
   const row=await db.prepare('SELECT * FROM user_playlists WHERE username=? AND id=?').bind(currentUser,id).first()
   if(!row)return reply(missing)
   const ids=JSON.parse(row.entries||'[]')
   const found=await Promise.all(ids.map(tid=>findTrack(db,currentUser,tid)))
   const validTracks=found.filter(Boolean)
   lastListByUser.set(currentUser,validTracks)
   let dur=0
   const entry=validTracks.map(tr=>{const ps=publicSong(toSong(tr));dur+=ps.duration||0;return ps})
   if(ctx?.waitUntil&&validTracks.length&&shouldPrewarmPlaylist(row.id)){
    ctx.waitUntil(resolveWithFallback(db,validTracks[0],ctx,{prewarm:true}).catch(()=>{}))
   }
   return reply({playlist:{id:row.id,name:row.name,owner:currentUser,comment:row.comment,public:!!row.shared,created:row.created,changed:row.changed,songCount:entry.length,duration:dur,...(entry[0]?{coverArt:entry[0].id}:{}),entry}})
  }
  if(action==='createPlaylist'){
   const ids=multi('songId'),nowIso=new Date().toISOString()
   for(const tid of ids){const tr=await findTrack(db,currentUser,tid);if(tr)await saveTrackIfNeeded(db,currentUser,tr)}
   const id=get('playlistId')||'pl-'+crypto.randomUUID()
   await db.prepare(`INSERT INTO user_playlists(id,username,name,comment,shared,created,changed,entries) VALUES(?,?,?,'',0,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,changed=excluded.changed,entries=excluded.entries`)
    .bind(id,currentUser,clean(get('name'))||'新建歌单',nowIso,nowIso,JSON.stringify(ids)).run()
   return reply({playlist:{id,name:clean(get('name'))||'新建歌单',owner:currentUser,songCount:ids.length,created:nowIso,changed:nowIso}})
  }
  if(action==='updatePlaylist'){
   const id=get('playlistId')||get('id')
   if(id.startsWith('chart-'))return reply({error:{code:50,message:'排行榜为只读歌单'}})
   const row=await db.prepare('SELECT * FROM user_playlists WHERE username=? AND id=?').bind(currentUser,id).first()
   if(!row)return reply(missing)
   let entries=JSON.parse(row.entries||'[]')
   const remove=new Set(multi('songIndexToRemove').map(Number))
   entries=entries.filter((_,i)=>!remove.has(i))
   for(const tid of multi('songIdToAdd')){
    const tr=await findTrack(db,currentUser,tid);if(tr)await saveTrackIfNeeded(db,currentUser,tr)
    entries.push(tid)
   }
   await db.prepare('UPDATE user_playlists SET name=?,comment=?,changed=?,entries=? WHERE id=? AND username=?')
    .bind(p.has('name')?clean(get('name')):row.name,p.has('comment')?clean(get('comment')):row.comment,new Date().toISOString(),JSON.stringify(entries),id,currentUser).run()
   return reply({})
  }
  if(action==='deletePlaylist'){
   const id=get('id')
   if(id.startsWith('chart-'))return reply({error:{code:50,message:'排行榜为只读歌单'}})
   await db.prepare('DELETE FROM user_playlists WHERE username=? AND id=?').bind(currentUser,id).run()
   return reply({})
  }
  if(action==='star'||action==='unstar'){
   const ids=[...new Set([...multi('id'),...multi('artistId'),...multi('albumId')])]
   for(const tid of ids){
    if(action==='star'){
     const tr=await findTrack(db,currentUser,tid);if(tr)await saveTrackIfNeeded(db,currentUser,tr)
     await db.prepare('INSERT OR IGNORE INTO user_stars(username,id,at) VALUES(?,?,?)').bind(currentUser,tid,new Date().toISOString()).run()
    }else await db.prepare('DELETE FROM user_stars WHERE username=? AND id=?').bind(currentUser,tid).run()
   }
   return reply({})
  }
  if(action==='getStarred'||action==='getStarred2'){
   const [baseSongs,stars]=await Promise.all([ensureBaseSongs(),ensureStars()])
   const res=catalog(baseSongs,action,get,stars);return reply(res)
  }
  if(action==='getTopSongs'){
   const artist=get('artist')||(get('id')?((await ensureBaseSongs()).find(s=>s.artistId===get('id'))?.artist||''):'')
   if(!artist)return reply({topSongs:{song:[]}})
   const extra=await searchAll(stripParens(artist)||artist,['kw','tx','kg'])
   await rememberTracks(extra,db)
   const count=Math.min(50,Number(get('count'))||20)
   return reply({topSongs:{song:extra.slice(0,count).map(r=>publicSong(toSong(r)))}})
  }
  if(action==='getSimilarSongs'||action==='getSimilarSongs2'){
   const seed=await findTrack(db,currentUser,get('id'))
   let pool=await ensureBaseSongs()
   if(seed?.artist){
    const extra=await searchAll(stripParens(seed.artist)||seed.artist,['kw','tx','kg'])
    await rememberTracks(extra,db)
    pool=extra.map(r=>toSong(r)).concat(pool)
   }
   const list=pool.filter(s=>s.id!==get('id')).slice(0,Math.min(50,Number(get('count'))||20)).map(publicSong)
   return reply({[action==='getSimilarSongs'?'similarSongs':'similarSongs2']:{song:list}})
  }
  if(action==='getRandomSongs'){
   const charts=await ensureCharts()
   const kwRows=charts.filter(c=>c.source==='kw').flatMap(c=>c.tracks.map(t=>({...t,added:c.updated})))
   const allRows=charts.flatMap(c=>c.tracks.map(t=>({...t,added:c.updated})))
   const rawPool=kwRows.length>=20?kwRows:allRows
   const nowMs=Date.now()
   const fresh=rawPool.filter(r=>{
    for(const [k,v] of failCache)if(v?.until>nowMs&&k.endsWith(':'+r.source+':'+r.sourceId))return false
    return true
   })
   const pool=(fresh.length>=10?fresh:rawPool).slice()
   for(let i=pool.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]]}
   const picked=pool.slice(0,Math.min(50,Number(get('size'))||10))
   rememberTracks(picked,null)
   lastListByUser.set(currentUser,picked)
   if(ctx?.waitUntil&&picked.length&&shouldPrewarmPlaylist('random:'+currentUser)){
    ctx.waitUntil(resolveWithFallback(db,picked[0],ctx,{prewarm:true}).catch(()=>{}))
   }
   return reply({randomSongs:{song:picked.map(r=>publicSong(toSong(r,r.added)))}})
  }
  if(action==='scrobble'){
   const id=get('id'),nowMs=Date.now()
   const tr=await findTrack(db,currentUser,id);if(tr)await saveTrackIfNeeded(db,currentUser,tr)
   if(get('submission')==='false'||get('submission')==='0'){
    await db.prepare('INSERT OR REPLACE INTO user_now(username,id,atMs,client) VALUES(?,?,?,?)').bind(currentUser,id,nowMs,clean(get('c'))||'Subsonic').run()
   }else if(id){
    await db.prepare(`INSERT INTO user_stats(username,id,plays,lastMs,rating) VALUES(?,?,1,?,0)
     ON CONFLICT(username,id) DO UPDATE SET plays=plays+1,lastMs=MAX(COALESCE(lastMs,0),excluded.lastMs)`).bind(currentUser,id,nowMs).run()
   }
   return reply({})
  }
  if(action==='getNowPlaying'){
   const row=await db.prepare('SELECT * FROM user_now WHERE username=?').bind(currentUser).first()
   const tr=row&&await findTrack(db,currentUser,row.id)
   return reply({nowPlaying:{entry:tr?[{...publicSong(toSong(tr)),username:currentUser,playerId:1,playerName:row.client,minutesAgo:Math.floor((Date.now()-row.atMs)/60000)}]:[]}})
  }
  if(action==='savePlayQueue'||action==='savePlayQueueByIndex'){
   const ids=multi('id')
   for(const tid of ids.slice(0,50)){const tr=await findTrack(db,currentUser,tid);if(tr)await saveTrackIfNeeded(db,currentUser,tr)}
   const idx=action.endsWith('ByIndex')?(Number(get('currentIndex'))||0):Math.max(0,ids.indexOf(get('current')))
   await db.prepare('INSERT OR REPLACE INTO user_queue(username,ids,idx,position,changed,changedBy) VALUES(?,?,?,?,?,?)')
    .bind(currentUser,JSON.stringify(ids),idx,Number(get('position'))||0,new Date().toISOString(),clean(get('c'))||'Subsonic').run()
   return reply({})
  }
  if(action==='getPlayQueue'||action==='getPlayQueueByIndex'){
   const state=await db.prepare('SELECT * FROM user_queue WHERE username=?').bind(currentUser).first()
   const entry=[]
   if(state)for(const tid of JSON.parse(state.ids||'[]')){const tr=await findTrack(db,currentUser,tid);if(tr)entry.push(publicSong(toSong(tr)))}
   const idx=state?.idx||0
   const body={username:currentUser,position:state?.position||0,entry,...(state?{changed:state.changed,changedBy:state.changedBy}:{}),...(entry.length?(action.endsWith('ByIndex')?{currentIndex:Math.min(idx,entry.length-1)}:{current:entry[Math.min(idx,entry.length-1)].id}):{})}
   return reply({[action.endsWith('ByIndex')?'playQueueByIndex':'playQueue']:body})
  }
  if(action==='getCoverArt'){
   const rawId=get('id'),cleanId=rawId.replace(/^(?:al|ar|so)-/,'')
   let imgUrl=null
   for(const cid of [rawId,cleanId]){
    if(cid.startsWith('chart-')){
     const ch=(await ensureCharts()).find(c=>c.id===cid)
     imgUrl=ch?.coverUrl||(ch?.tracks?.[0]?await fetchCoverUrl(ch.tracks[0]):null)
     if(imgUrl)break
    }
    let tr=await findTrack(db,currentUser,cid)
    if(!tr&&(cid.startsWith('lxa-')||cid.startsWith('lxr-'))){
     const match=(await ensureBaseSongs()).find(s=>cid.startsWith('lxr-')?s.artistId===cid:s.albumId===cid)
     if(match)tr=await findTrack(db,currentUser,match.id)
    }
    if(tr){imgUrl=await fetchCoverUrl(tr);if(imgUrl)break}
   }
   if(!imgUrl||!isSafePublicHttpUrl(imgUrl))return reply(missing)
   try{
    const ir=await fetch(imgUrl,{signal:AbortSignal.timeout(4500)})
    if(!ir.ok)return reply(missing)
    return new Response(ir.body,{headers:{'Content-Type':ir.headers.get('content-type')||'image/jpeg','Cache-Control':'public, max-age=3600'}})
   }catch{return reply(missing)}
  }
  if(action==='getLyrics'||action==='getLyricsBySongId'){
   const reqArtist=get('artist').trim(),reqTitle=get('title').trim()
   const tr=await findTrack(db,currentUser,get('id'))||(action==='getLyrics'?await findTrackByMeta(reqArtist,reqTitle,currentUser):null)
   const lrc=tr&&await fetchLyrics(tr)
   if(action==='getLyricsBySongId')return reply(lrc?parseStructured(lrc,tr.artist,tr.title)||{lyricsList:{structuredLyrics:[]}}:{lyricsList:{structuredLyrics:[]}})
   return reply(lrc?{lyrics:{artist:reqArtist||tr.artist,title:reqTitle||tr.title,value:normalizeLrc(lrc)}}:{lyrics:{}})
  }
  if(action==='stream'||action==='download'){
   const [tr,cfg]=await Promise.all([findTrack(db,currentUser,get('id')),getActiveScript(db)])
   if(!tr)return reply(missing,{'X-LX-Reason':'not-found'},404)
   lastPlayedByUser.set(currentUser,{row:tr,at:Date.now()})
   if(lastPlayedByUser.size>64)lastPlayedByUser.delete(lastPlayedByUser.keys().next().value)
   const resolved=await resolveWithFallback(db,tr,ctx)
   if(!resolved?.url){
    const reason=resolved?.reason||'unavailable'
    return reply({error:{code:70,message:reasonText[reason]||reasonText.unavailable}},{'X-LX-Reason':reason},404)
   }
   prewarmNextTracks(db,currentUser,tr.id,ctx)
   const directHttps=toDirectHttpsUrl(resolved.url)
   // Proxy .flac URLs so Worker rewrites audio/x-flac -> audio/flac and ensures Accept-Ranges: bytes for iOS AVPlayer.
   const canRedirect=action==='stream'&&['GET','HEAD'].includes(req.method)&&(cfg?.streamMode!=='proxy')&&!!directHttps&&!isFlacUrl(resolved.url)
   if(canRedirect){
    return new Response(null,{status:302,headers:{...privateHeaders,Location:directHttps,'Content-Length':'0','X-LX-Source':resolved.src+'-302'}})
   }
   const fwdHeaders=new Headers({'User-Agent':'Mozilla/5.0'})
   if(req.headers.get('range'))fwdHeaders.set('Range',req.headers.get('range'))
   // Only time out the initial upstream response headers; never abort an active audio body stream.
   let up,attemptUrl=resolved.url
   for(let attempt=0;attempt<2;attempt++){
    const started=Date.now()
    const headerCtl=new AbortController()
    const headerTimer=setTimeout(()=>headerCtl.abort(),10000)
    try{
     up=await fetch(attemptUrl,{method:req.method==='HEAD'?'HEAD':'GET',headers:fwdHeaders,redirect:'follow',signal:headerCtl.signal})
    }catch{up=null}
    finally{clearTimeout(headerTimer)}
    if(up&&(up.ok||up.status===206))break
    history.record(tr,started,{url:attemptUrl,mode:'proxy',ok:false,reason:headerCtl.signal.aborted?'timeout':[403,410].includes(up?.status)?'expired':'upstream'})
    if(attempt===0){
     const cfg2=await getActiveScript(db)
     if(cfg2){
      const ck=[cfg2.updatedAt||'fast',cfg2.quality||'auto',tr.source,tr.sourceId].join(':')
      memUrlCache.delete(ck)
      await db.prepare('DELETE FROM track_cache WHERE key=?').bind(ck).run()
     }
     const fresh=await resolveWithFallback(db,tr,ctx)
     if(!fresh?.url||fresh.url===attemptUrl)break
     attemptUrl=fresh.url
    }
   }
   if(!up||(!up.ok&&up.status!==206))return reply({error:{code:70,message:'音频上游不可用'}},{'X-LX-Reason':'upstream-error'},502)
   const outH=new Headers(privateHeaders)
   for(const k of ['content-type','content-length','content-range','accept-ranges'])if(up.headers.has(k))outH.set(k,up.headers.get(k))
   if(!outH.has('accept-ranges'))outH.set('Accept-Ranges','bytes')
   const rawCt=(outH.get('content-type')||'').split(';')[0].trim().toLowerCase()
   if(rawCt==='audio/x-flac')outH.set('Content-Type','audio/flac')
   else if(rawCt==='audio/x-aac')outH.set('Content-Type','audio/aac')
   else if(rawCt==='audio/mp3'||rawCt==='audio/x-mpeg')outH.set('Content-Type','audio/mpeg')
   outH.set('X-LX-Source',resolved.src)
   return new Response(req.method==='HEAD'?null:up.body,{status:up.status,headers:outH})
  }
  if(action==='getArtistInfo'||action==='getArtistInfo2'){
   const hit=(await ensureBaseSongs()).find(s=>s.artistId===get('id'))
   return reply({[action]:{biography:hit?hit.artist+' · 云端在线曲库':'',similarArtist:[]}})
  }
  if(action==='getAlbumInfo'||action==='getAlbumInfo2'){
   return reply({albumInfo:{notes:''}})
  }
  if(['getAlbumList','getAlbumList2','getAlbum','getArtist','getArtists','getIndexes','getMusicDirectory','getSong','getGenres','getSongsByGenre'].includes(action)){
   const [baseSongs,stars,charts]=await Promise.all([ensureBaseSongs(),ensureStars(),(action==='getAlbumList'||action==='getAlbumList2')?ensureCharts():Promise.resolve([])])
   if(poolActions.has(action)){
    const ids=new Set(baseSongs.map(s=>s.id))
    for(const row of await loadPool(db))if(!ids.has(row.id))baseSongs.push(toSong(row,poolCache?.updatedAt))
   }else if(action==='getSong'&&!baseSongs.some(s=>s.id===get('id'))){
    const row=await findTrack(db,currentUser,get('id'))
    if(row)baseSongs.push(toSong(row))
   }
   if((action==='getAlbumList'||action==='getAlbumList2')&&charts.length){
    const albumType=get('type')
    const key=action==='getAlbumList'?'albumList':'albumList2'
    if(albumType==='frequent'||albumType==='recent'){
     const statRows=(await db.prepare('SELECT id,plays,lastMs FROM user_stats WHERE username=? AND plays>0').bind(currentUser).all()).results||[]
     const byId=new Map(baseSongs.map(s=>[s.id,s]))
     if(statRows.length){
      const enriched=statRows.map(st=>{
       const song=byId.get(st.id)
       if(!song)return null
       return {...song,playCount:st.plays,played:st.lastMs?new Date(st.lastMs).toISOString():undefined}
      }).filter(Boolean)
      const albums=new Map()
      for(const s of enriched){
       let a=albums.get(s.albumId)
       if(!a){a={id:s.albumId,name:s.album,artist:s.artist,artistId:s.artistId,songCount:0,duration:0,playCount:0,...(s.coverArt?{coverArt:s.coverArt}:{}),...(s.created?{created:s.created}:{}),...(action==='getAlbumList'?{isDir:true,title:s.album,parent:s.artistId}:{})};albums.set(s.albumId,a)}
       a.songCount++;a.duration+=s.duration||0;a.playCount+=s.playCount||0
       if(s.played&&(!a.played||a.played<s.played))a.played=s.played
      }
      const rows=[...albums.values()].sort((a,b)=>albumType==='frequent'?b.playCount-a.playCount:Date.parse(b.played||0)-Date.parse(a.played||0))
      const off=Math.max(0,Number(get('offset'))||0),sz=Math.min(500,Number(get('size'))||10)
      if(rows.length){
       const out={[key]:{album:rows.slice(off,off+sz)}}
       markStars(out,stars);return reply(out)
      }
     }
     const targetChart=charts.find(c=>c.id===(albumType==='frequent'?'chart-kw-hot':'chart-kw-soar'))||charts[0]
     const ids=new Set((targetChart?.tracks||[]).map(t=>t.id))
     const pool=baseSongs.filter(s=>ids.has(s.id)&&s.coverArt)
     if(pool.length){
      const clone=new URLSearchParams(p);clone.set('type','newest')
      const out=catalog(pool,action,k=>clone.get(k)||'',stars)
      markStars(out,stars);return reply(out)
     }
    }
    if(albumType==='random'){
     const pool=baseSongs.filter(s=>s.coverArt)
     if(pool.length){
      const out=catalog(pool,action,get,stars)
      markStars(out,stars);return reply(out)
     }
    }
   }
   const res=catalog(baseSongs,action,get,stars)
   if(res){markStars(res,stars);return reply(res)}
  }
  return reply(missing)
 }
}
