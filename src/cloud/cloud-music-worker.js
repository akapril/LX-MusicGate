// Pure Cloudflare Workers Subsonic server backed by D1 + QuickJS WASM.
// No ffmpeg, no Node filesystem, no native SQLite, supports dynamic LX scripts in D1.
import {Buffer} from 'node:buffer'
import {createHash,timingSafeEqual} from 'node:crypto'
import {catalog,publicSong} from '../shared/catalog.js'
import {poolActions} from '../providers/discovery-pool.js'
import {displaySettings,validDisplay} from '../settings/display-settings.js'
import {probeTrack,failure} from '../shared/diagnostics.js'
import {scriptList,metadata,scriptActions,updateScripts,checkSource,importAddress,readSource} from '../lx/lx-scripts.js'
import {describeWasmLX,resolveWasmLX,isSafePublicHttpUrl,getHostCircuit,resetHostCircuit} from './cloud-lx-wasm.js'
import {searchPrefix} from '../providers/search-routing.js'
import {cloudSettingsHtml} from './settings-html.js'
import {clean,stripParens,formatSong,sameSong} from './track.js'
import {searchProvider,searchAll,clearSearchCache} from './search.js'
import {fetchCoverUrl,clearCoverCache,fetchLyrics,parseStructured,normalizeLrc} from './extras.js'
import {preferences,poolStatus,loadPool,refreshPool,refreshChartsInD1,loadCharts,cachedCharts,hasFreshCharts,clearChartCache} from './discovery.js'
import {history,getActiveScript,ensureCircuitHydrated,resolveWithFallback,checkAudio,clearPlaybackCache,playbackCacheStats,hasRecentFailure,evictTrackUrl} from './playback.js'

const privateHeaders={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}
const md5Hex=value=>createHash('md5').update(value).digest('hex')
const safeEq=(a,b)=>{
 const ha=createHash('sha256').update(String(a)).digest()
 const hb=createHash('sha256').update(String(b)).digest()
 return timingSafeEqual(ha,hb)
}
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

const reasonText={
 timeout:'上游解析超时（6.5s），可切换下一首或稍后重试',
 ogg:'上游仅返回 Ogg 格式，云端直连暂不支持（可用 Mac 本机转码播放）',
 expired:'上游签名链接已过期，可换其他版本或平台',
 unavailable:'上游无可用播放地址，可换其他版本或平台'
}

async function importCloudScript(value){
 if(!isSafePublicHttpUrl(value))throw Error('无效地址')
 const response=await fetch(importAddress(value),{redirect:'manual',signal:AbortSignal.timeout(10000)})
 try{return await readSource(response.body,response.status,response.headers.get('content-length'))}
 finally{if(response.body&&!response.body.locked)await response.body.cancel().catch(()=>{})}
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
   clearPlaybackCache()
   memTracks.clear()
   clearSearchCache()
   clearCoverCache()
   clearChartCache()
  }
  const cache={...playbackCacheStats(),memTracks:memTracks.size,chartsCache:hasFreshCharts()}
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
   clearPlaybackCache()
   return Response.json({ok:true,scripts:metadata(scripts),script:primary?.script||'',profile:primary?.profile||null,message:'脚本列表已保存到 D1。'})
  }catch{
   return Response.json({ok:false,message:'保存失败，请检查脚本、公开直链或列表状态。'},{status:400})
  }
 }
 if(data.action==='refreshCharts'){
  if(!admin)return Response.json({ok:false,message:'需要管理员权限'},{status:403})
  const n=await refreshChartsInD1(env)
  clearChartCache()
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
 for(const c of cachedCharts())if(c.tracks?.length)lists.push(c.tracks)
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
 for(const c of cachedCharts()){
  const t=c.tracks.find(x=>x.id===id)
  if(t){memTracks.set(id,t);return t}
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
 if(!match){
  for(const c of cachedCharts()){match=pick(c.tracks||[]);if(match)break}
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
   const pool=action==='getScanStatus'?(await loadPool(db)).rows:[]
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
   const fresh=rawPool.filter(r=>!hasRecentFailure(r,nowMs))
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
     await evictTrackUrl(db,tr)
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
    const {rows,updatedAt}=await loadPool(db)
    for(const row of rows)if(!ids.has(row.id))baseSongs.push(toSong(row,updatedAt))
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
