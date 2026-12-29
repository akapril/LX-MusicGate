// Pure Cloudflare Workers Subsonic server backed by D1 + QuickJS WASM.
// No ffmpeg, no Node filesystem, no native SQLite, supports dynamic LX scripts in D1.
import {Buffer} from 'node:buffer'
import {stripParens} from '../shared/track-match.js'
import {toDirectHttpsUrl} from '../shared/playback-url.js'
import {canRefreshUrl,waitForLookup} from '../shared/playback-policy.js'
import {failure} from '../shared/diagnostics.js'
import {openAudio} from './audio-proxy.js'
import {normalizeLrc} from '../shared/lyrics.js'
import {catalog,publicSong} from '../shared/catalog.js'
import {poolActions} from '../providers/discovery-pool.js'
import {searchPrefix} from '../providers/search-routing.js'
import {cloudSettingsHtml} from './settings-html.js'
import {clean,formatSong} from './track.js'
import {isSafePublicHttpUrl} from './cloud-lx-wasm.js'
import {privateHeaders,md5Hex,safeEq,parseUsers} from './auth.js'
import {handleApi} from './settings-api.js'
import {findTrack,findTrackByMeta,rememberTracks,rememberPlayback,saveTrackIfNeeded} from './track-store.js'
import {searchAll} from './search.js'
import {fetchCoverUrl,fetchLyrics,parseStructured} from './extras.js'
import {preferences,loadPool,refreshPool,refreshChartsInD1,loadCharts,cachedCharts} from './discovery.js'
import {history,playback,getActiveScript,ensureCircuitHydrated,resolveWithFallback,hasRecentFailure,evictTrackUrl} from './playback.js'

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

function isFlacUrl(url){
 try{return new URL(url).pathname.toLowerCase().endsWith('.flac')}catch{return false}
}

const reasonText={
 timeout:'上游解析超时（6.5s），可切换下一首或稍后重试',
 ogg:'上游仅返回 Ogg 格式，云端直连暂不支持（可用 Mac 本机转码播放）',
 expired:'上游签名链接已过期，可换其他版本或平台',
 unavailable:'上游无可用播放地址，可换其他版本或平台'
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
   const id=get('playlistId')||'pl-'+crypto.randomUUID()
   if(id.startsWith('chart-'))return reply({error:{code:50,message:'排行榜为只读歌单'}})
   const saved=await db.prepare(`INSERT INTO user_playlists(id,username,name,comment,shared,created,changed,entries) VALUES(?,?,?,'',0,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,changed=excluded.changed,entries=excluded.entries
    WHERE user_playlists.username=excluded.username RETURNING id`)
    .bind(id,currentUser,clean(get('name'))||'新建歌单',nowIso,nowIso,JSON.stringify(ids)).first()
   if(!saved)return reply(missing)
   for(const tid of ids){const tr=await findTrack(db,currentUser,tid);if(tr)await saveTrackIfNeeded(db,currentUser,tr)}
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
    return new Response(ir.body,{headers:{'Content-Type':ir.headers.get('content-type')||'image/jpeg','Cache-Control':'private, max-age=3600'}})
   }catch{return reply(missing)}
  }
  if(action==='getLyrics'||action==='getLyricsBySongId'){
   const reqArtist=get('artist').trim(),reqTitle=get('title').trim()
   const tr=await findTrack(db,currentUser,get('id'))||(action==='getLyrics'?await findTrackByMeta(reqArtist,reqTitle,currentUser):null)
   const lrc=tr&&await fetchLyrics(tr)
   if(action==='getLyricsBySongId')return reply(lrc?parseStructured(lrc,tr.artist,tr.title)||{lyricsList:{structuredLyrics:[]}}:{lyricsList:{structuredLyrics:[]}})
   return reply(lrc?{lyrics:{artist:reqArtist||tr.artist,title:reqTitle||tr.title,value:normalizeLrc(lrc)}}:{lyrics:{}})
  }
  if(action==='stream'||action==='download')return playback.measure(req,async sample=>{
   const cancelled=()=>new Response(null,{status:499,headers:privateHeaders})
   const timedOut=()=>reply({error:{code:70,message:'音频上游响应超时'}},{'X-LX-Reason':'timeout'},504)
   if(req.signal.aborted)return cancelled()
   const [tr,cfg]=await Promise.all([
    findTrack(db,currentUser,get('id')),getActiveScript(db),ensureCircuitHydrated(db,ctx)
   ])
   if(!tr)return reply(missing,{'X-LX-Reason':'not-found'},404)
   if(req.signal.aborted)return cancelled()
   rememberPlayback(currentUser,tr)
   let resolved=await waitForLookup(req.signal,null,()=>resolveWithFallback(db,tr,ctx))
   if(req.signal.aborted)return cancelled()
   const select=result=>{
    sample.cacheHit=result.src==='lx-mem'||result.src==='lx-cache'
    sample.fallback=result.src?.startsWith('lx-wasm-')
    const range=req.headers.get('range')
    if(action==='stream'&&req.method!=='HEAD'&&(!range||/^bytes=0-/i.test(range)))prewarmNextTracks(db,currentUser,tr.id,ctx)
   }
   if(!resolved?.url){
    const reason=resolved?.reason||'unavailable'
    return reply({error:{code:70,message:reasonText[reason]||reasonText.unavailable}},{'X-LX-Reason':reason},404)
   }
   const directHttps=toDirectHttpsUrl(resolved.url)
   // Proxy .flac URLs so Worker rewrites audio/x-flac -> audio/flac and ensures Accept-Ranges: bytes for iOS AVPlayer.
   const canRedirect=action==='stream'&&['GET','HEAD'].includes(req.method)&&(cfg?.streamMode!=='proxy')&&!!directHttps&&!isFlacUrl(resolved.url)
   if(canRedirect){
    select(resolved)
    return new Response(null,{status:302,headers:{...privateHeaders,Location:directHttps,'Content-Length':'0','X-LX-Source':resolved.src+'-302'}})
   }
   let up
   const end=Date.now()+8000
   for(let attempt=0;attempt<2;attempt++){
    const started=Date.now()
    try{
     up=await openAudio(req,resolved.url,{timeoutMs:end-started})
    }catch(error){
     if(req.signal.aborted)return cancelled()
     const timeout=failure(error)==='timeout'
     history.record(tr,started,{url:resolved.url,mode:'proxy',ok:false,reason:timeout?'timeout':'upstream'})
     if(timeout)return timedOut()
     break
    }
    if(up.status===200||up.status===206)break
    if(up.status===416){
     const headers=new Headers(privateHeaders)
     if(up.headers.has('content-range'))headers.set('Content-Range',up.headers.get('content-range'))
     return new Response(null,{status:416,headers})
    }
    const failedUrl=resolved.url
    history.record(tr,started,{url:failedUrl,mode:'proxy',ok:false,reason:[403,410].includes(up.status)?'expired':'upstream'})
    if(!canRefreshUrl(up.status))break
    await evictTrackUrl(db,tr,failedUrl)
    if(req.signal.aborted)return cancelled()
    if(Date.now()>=end)return timedOut()
    if(attempt)break
    sample.retried=true
    const fresh=await waitForLookup(req.signal,end,()=>resolveWithFallback(db,tr,ctx,{bypassCache:true,failedUrl}))
    if(req.signal.aborted)return cancelled()
    if(!fresh)return timedOut()
    if(!fresh?.url||fresh.url===failedUrl)break
    resolved=fresh
   }
   if(up?.status!==200&&up?.status!==206)return reply({error:{code:70,message:'音频上游不可用'}},{'X-LX-Reason':'upstream-error'},502)
   const outH=new Headers(privateHeaders)
   for(const k of ['content-type','content-length','content-range','accept-ranges'])if(up.headers.has(k))outH.set(k,up.headers.get(k))
   if(!outH.has('accept-ranges'))outH.set('Accept-Ranges','bytes')
   const rawCt=(outH.get('content-type')||'').split(';')[0].trim().toLowerCase()
   if(rawCt==='audio/x-flac')outH.set('Content-Type','audio/flac')
   else if(rawCt==='audio/x-aac')outH.set('Content-Type','audio/aac')
   else if(rawCt==='audio/mp3'||rawCt==='audio/x-mpeg')outH.set('Content-Type','audio/mpeg')
   select(resolved)
   outH.set('X-LX-Source',resolved.src)
   return new Response(req.method==='HEAD'?null:up.body,{status:up.status,headers:outH})
  })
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
