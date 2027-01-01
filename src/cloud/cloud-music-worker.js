import {playlistEntries} from '../shared/playlist-entries.js'
import {virtualPlaylistActions,virtualPlaylists,implicitPlaylistSearch,appendVirtualPlaylistAlbums} from '../shared/virtual-playlists.js'
import {ensureLikedSync,manualStars} from './liked-sync.js'
import {isNeteaseLiked} from '../shared/netease-liked.js'
import {readJson} from './netease-import.js'
// Pure Cloudflare Workers Subsonic server backed by D1 + QuickJS WASM.
// No ffmpeg, no Node filesystem, no native SQLite, supports dynamic LX scripts in D1.
import {dailyId} from '../shared/recommendations.js'
import {withFunctionGraph} from './functiongraph.js'
import {cloudDaily} from './daily.js'
import {savePlay} from './admin-dashboard.js'
import {Buffer} from 'node:buffer'
import {stripParens} from '../shared/track-match.js'
import {toDirectHttpsUrl} from '../shared/playback-url.js'
import {canRefreshUrl,waitForLookup} from '../shared/playback-policy.js'
import {failure} from '../shared/diagnostics.js'
import {openAudio} from './audio-proxy.js'
import {normalizeLrc} from '../shared/lyrics.js'
import {catalog as rawCatalog,dedupeSongs,publicSong} from '../shared/catalog.js'
import {poolActions} from '../providers/discovery-pool.js'
import {routeSearch} from '../providers/search-routing.js'
import {cloudSettingsHtml} from './settings-html.js'
import {clean,formatSong} from './track.js'
import {isSafePublicHttpUrl} from './cloud-lx-wasm.js'
import {privateHeaders,md5Hex,safeEq} from './auth.js'
import {accountIdentity,recordActivity} from './accounts.js'
import {syncCloudSubscriptions} from './subscriptions.js'
import {sortPlaylistsByOrder} from '../shared/subscription-store.js'
import {handleApi,refreshCloudScripts} from './settings-api.js'
import {queueSelection,restoreQueue} from '../shared/play-queue.js'
import {saveSearchedPlaylist,findTracks,persistTracks,findTrack,findTrackByMeta,beginCatalogRead,rememberTracks,rememberPlayback,saveTrackIfNeeded} from './track-store.js'
import {searchAll} from './search.js'
import {createArtistInfoFetcher} from '../providers/artist-info.js'
import {fetchCoverUrl,fetchCoverImage,primeCoverUrls,fetchLyrics,parseStructured} from './extras.js'
import {cloudMaintenance} from './maintenance.js'
import {preferences,loadPool,loadCharts,cachedCharts} from './discovery.js'
import {history,playback,getActiveScript,ensureCircuitHydrated,resolveWithFallback,hasRecentFailure,evictTrackUrl} from './playback.js'

const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const fetchCloudArtistInfo=createArtistInfoFetcher({readText:async url=>{
 const res=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0'},redirect:'manual',signal:AbortSignal.timeout(2500)})
 if(res.status!==200||!res.body)return null
 const chunks=[];let size=0
 for await(const chunk of res.body){
  size+=chunk.byteLength
  if(size>262144)return null
  chunks.push(chunk)
 }
 return Buffer.concat(chunks.map(c=>Buffer.from(c)),size).toString('utf8')
}})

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
 scheduled:withFunctionGraph(async(event,env,ctx)=>{
  if(!env?.DB)return
  // Separate subscription searches from the half-hourly chart refresh.
  // Older installations have a single 30-minute trigger and still run both.
  const frequent=event.cron==='*/2 * * * *'
  const minute=new Date(event.scheduledTime).getUTCMinutes()
  const charts=minute%30===0
  const jobs=cloudMaintenance(env)
  const policy=await jobs.settings()
  const tasks=[]
  if(!frequent||charts){
   tasks.push(jobs.execute('charts',true,event.scheduledTime,policy).then(result=>result?.count||0),jobs.execute('pool',true,event.scheduledTime,policy))
  }
  if(!frequent||!charts){
   // Use one slot per hour to check opt-in updates. Keep expensive catalog
   // searches out of an invocation already processing a script update.
   const sync=async()=>{
    if(policy.scriptChecks&&(!frequent||minute===2)){
     const updated=await refreshCloudScripts(env.DB).catch(()=>{console.warn('Script update deferred');return false})
     if(updated&&frequent)return
    }
    if(policy.subscriptionSync)await syncCloudSubscriptions(env)
   }
   tasks.push(sync().catch(()=>console.warn('Playlist sync deferred')))
  }
  ctx.waitUntil(Promise.all(tasks).then(([count])=>count))
 }),
 fetch:withFunctionGraph(async(req,env,ctx)=>{
  const u=new URL(req.url.replace(/^([^:]+:\/\/[^/]+)\/{2,}/,'$1/'))
  const p=u.searchParams
  if(req.method==='POST'&&req.headers.get('content-type')?.includes('application/x-www-form-urlencoded')){
   const body=new URLSearchParams(await req.text())
   for(const k of new Set(body.keys()))p.delete(k)
   for(const [k,v] of body)p.append(k,v)
  }
  if(u.pathname==='/'||u.pathname==='/settings'){
   return new Response(cloudSettingsHtml(env.standalone===true),{headers:{...privateHeaders,'Content-Type':'text/html; charset=utf-8'}})
  }
  if(u.pathname==='/api/sources')return handleApi(req,env,ctx)

  const get=k=>p.get(k)||''
  const multi=k=>[...p.getAll(k),...p.getAll(k+'[]')]
  const reply=(obj,extraHeaders={},status=200)=>{
   const v={status:obj.error?'failed':'ok',version:'1.16.1',type:env.standalone===true?'LX-FunctionGraph':'LX-Cloud',serverVersion:'1.0.0',openSubsonic:true,...obj}
   return get('f')==='json'
    ?new Response(JSON.stringify({'subsonic-response':v}),{status,headers:{...privateHeaders,...extraHeaders,'Content-Type':'application/json; charset=utf-8'}})
    :new Response('<?xml version="1.0" encoding="UTF-8"?>'+toXml('subsonic-response',{xmlns:'http://subsonic.org/restapi',...v}),{status,headers:{...privateHeaders,...extraHeaders,'Content-Type':'application/xml; charset=utf-8'}})
  }

  const currentUser=get('u')
  let identity
  try{identity=currentUser==='lx'?{pass:env.MUSIC_PASS}:await accountIdentity(env,currentUser)}
  catch{return reply({error:{code:0,message:'Account service unavailable'}},{},503)}
  const pass=identity?.pass
  let pw=get('p')
  if(/^enc:(?:[\da-f]{2})+$/i.test(pw))pw=Buffer.from(pw.slice(4),'hex').toString()
  if(!pass||!(get('t')?get('s')&&safeEq(get('t'),md5Hex(pass+get('s'))):safeEq(pw,pass))){
   return reply({error:{code:40,message:'Authentication failed'}})
  }

  const action=u.pathname.match(/^\/rest\/(\w+)(?:\.view)?$/)?.[1]
  if(!action)return new Response(null,{status:404})
  const db=env.DB
  recordActivity(db,currentUser,ctx)
  const downloadRole=identity.permissions?.download!==false
  if(action==='download'&&!downloadRole)return reply({error:{code:50,message:'Not authorized'}})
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
   return reply({user:{username:currentUser,streamRole:true,downloadRole,adminRole:false,settingsRole:false,uploadRole:false,playlistRole:true,coverArtRole:false,commentRole:false,podcastRole:false,jukeboxRole:false,shareRole:false,videoConversionRole:false,scrobblingEnabled:true,folder:[1]}})
  }
  if(action==='getMusicFolders')return reply({musicFolders:{musicFolder:[{id:1,name:'云端曲库'}]}})
  const display=['stream','download'].includes(action)?null:await preferences(env)
  const virtual=virtualPlaylistActions.has(action)&&await virtualPlaylists(action,p,req.method,{
   readJson,canImport:identity.permissions?.import!==false,suffix:display?.titleSuffix,
   save:(key,list)=>saveSearchedPlaylist(db,currentUser,identity.revision,key,list),
   register:async tracks=>{await rememberTracks(tracks,db);return tracks},
   image:url=>fetchCoverImage(url,currentUser,isSafePublicHttpUrl)
  })
  if(virtual)return virtual instanceof Response?virtual:reply(virtual)
  const dedupeActions=new Set(['search','search2','search3','getAlbumList','getAlbumList2','getArtists','getArtist','getAlbum','getIndexes','getMusicDirectory'])
  const catalog=(songs,op,...args)=>rawCatalog(display?.dedupeTracks===true&&dedupeActions.has(op)?dedupeSongs(songs):songs,op,...args)
  const toSong=(row,added)=>{
   const song=formatSong(row,added,display.titleSuffix)
   return display.dedupeTracks===true?{...song,originalTitle:row.title}:song
  }
  const visibleCharts=async()=>(await loadCharts(db)).filter(c=>display.enabledCharts.includes(c.id))
  if(action==='getScanStatus'||action==='startScan'){
   const charts=await visibleCharts()
   const pool=action==='getScanStatus'&&display.includePoolInSearch!==false?(await loadPool(db)).rows:[]
   const saved=action==='getScanStatus'?(await db.prepare(display.dedupeTracks===true?'SELECT id,source,title,artist FROM user_tracks WHERE username=?':'SELECT id FROM user_tracks WHERE username=?').bind(currentUser).all()).results||[]:[]
   const seen=new Map()
   for(const t of [...charts.flatMap(c=>c.tracks),...pool,...saved])if(!seen.has(t.id))seen.set(t.id,t)
   const rows=[...seen.values()]
   const count=display.dedupeTracks===true?dedupeSongs(rows).length:rows.length
   return reply({scanStatus:{scanning:false,count}})
  }

  let _charts=null,_savedRows=null,_stars=null,_chartSongs=null,_baseSongs=null
  const ensureCharts=async()=>{if(!_charts)_charts=await visibleCharts();return _charts}
  const ensureChartSongs=async()=>{
   if(!_chartSongs){
    const songs=new Map()
    for(const chart of await ensureCharts())for(const track of chart.tracks){
     if(!songs.has(track.id))songs.set(track.id,toSong(track,chart.updated))
    }
    _chartSongs=[...songs.values()]
   }
   return _chartSongs
  }
  const ensureStars=async()=>{
   if(!_stars){
    // A deferred migration must not block reads of the existing library.
    await ensureLikedSync(db,currentUser).catch(()=>console.warn('Liked playlist migration deferred'))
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
    const savedIds=new Set(_savedRows.map(r=>r.id))
    _baseSongs=_savedRows.map(r=>toSong(r)).concat(cs.filter(s=>!savedIds.has(s.id)))
   }
   return _baseSongs
  }
  const markStars=(obj,stars)=>{
   if(!obj||typeof obj!=='object'||!stars?.size)return
   if(stars.has(obj.id))obj.starred=stars.get(obj.id)
   for(const val of Object.values(obj))if(val&&typeof val==='object')markStars(val,stars)
  }

  if(['search','search2','search3'].includes(action)){
   const snapshot=beginCatalogRead()
   const playlists=implicitPlaylistSearch(action,p,display,req.method,readJson)
   const [{selected,rows:remote},stars]=await Promise.all([routeSearch(action,p,searchAll,req.method),ensureStars()])
   if(remote.length&&await rememberTracks(remote,db,snapshot)){
    if(ctx?.waitUntil)ctx.waitUntil(resolveWithFallback(db,remote[0],ctx,{prewarm:true}).catch(()=>{}))
   }
   let hits=remote.length?remote.map(r=>({...toSong(r),remoteHit:true})):await ensureBaseSongs()
   if(display.includePoolInSearch!==false&&!remote.length&&!['local','service'].includes(selected||'')){
    const ids=new Set(hits.map(s=>s.id))
    const {rows,updatedAt}=await loadPool(db)
    for(const row of rows)if(!ids.has(row.id))hits.push(toSong(row,updatedAt))
   }
   if(selected&&selected!=='local')hits=hits.filter(s=>s.source===selected)
   const res=catalog(hits,action,get,stars)
   markStars(res,stars)
   return reply(appendVirtualPlaylistAlbums(res,action,await playlists))
  }

  const dailyForUser=detail=>cloudDaily(db,currentUser,ensureCharts,ensureStars,toSong,detail)
  if(action==='getPlaylists'){
   const [charts,plRes,orderRes]=await Promise.all([
    display.includeChartsInPlaylists?ensureCharts():[],
    // Drive the join from the list. Otherwise SQLite can rescan its JSON
    // for every track in the user's entire collection.
    db.prepare(`SELECT id,name,comment,shared,created,changed,importKey,
     CASE WHEN importKey GLOB 'wy:*' OR importKey GLOB 'plsearch:wy:*'
      THEN (SELECT count(DISTINCT value) FROM json_each(p.entries))
      ELSE json_array_length(entries) END AS songCount,json_extract(entries,'$[0]') AS coverArt,
     CASE WHEN importKey GLOB 'wy:*' OR importKey GLOB 'plsearch:wy:*'
      THEN (SELECT coalesce(sum(t.duration),0) FROM (SELECT DISTINCT value FROM json_each(p.entries)) e
       CROSS JOIN user_tracks t WHERE t.username=p.username AND t.id=e.value)
      ELSE (SELECT coalesce(sum(t.duration),0) FROM json_each(p.entries) e
      CROSS JOIN user_tracks t WHERE t.username=p.username AND t.id=e.value) END AS duration
     FROM user_playlists p WHERE username=? ORDER BY p.rowid`).bind(currentUser).all(),
    db.prepare('SELECT sourceId,position FROM playlist_order WHERE username=?').bind(currentUser).all().catch(()=>({results:[]}))
   ])
   const userPls=sortPlaylistsByOrder(plRes.results||[],orderRes?.results||[]).map(r=>{
    return {id:r.id,name:r.name,owner:currentUser,comment:r.comment,public:!!r.shared,created:r.created,changed:r.changed,
     songCount:r.songCount,duration:r.duration,...(r.coverArt?{coverArt:r.coverArt}:{})}
   })
   const chartPls=charts.map(c=>({
    id:c.id,name:c.name,owner:'system',comment:c.comment,public:true,created:c.updated,changed:c.updated,
    songCount:c.tracks.length,duration:c.tracks.reduce((s,t)=>s+(t.duration||0),0),coverArt:c.id
   }))
   const mix=await dailyForUser(false)
   if(mix)userPls.push(mix.playlist)
   return reply({playlists:{playlist:userPls.concat(chartPls)}})
  }
  if(action==='getPlaylist'){
   const id=get('id')
   if(id===dailyId){
    const mix=await dailyForUser(true)
    if(!mix)return reply(missing)
    lastListByUser.set(currentUser,mix.rows)
    if(ctx?.waitUntil&&mix.rows.length)ctx.waitUntil(primeCoverUrls(mix.rows,currentUser).catch(()=>{}))
    markStars(mix.playlist,await ensureStars())
    return reply({playlist:mix.playlist})
   }
   if(id.startsWith('chart-')){
    const charts=await ensureCharts()
    const ch=charts.find(c=>c.id===id)
    if(ch){
     rememberTracks(ch.tracks,null)
     lastListByUser.set(currentUser,ch.tracks)
     if(ctx?.waitUntil&&ch.tracks.length){
      ctx.waitUntil(primeCoverUrls(ch.tracks,currentUser).catch(()=>{}))
      if(shouldPrewarmPlaylist(ch.id))ctx.waitUntil(resolveWithFallback(db,ch.tracks[0],ctx,{prewarm:true}).catch(()=>{}))
     }
     return reply({playlist:{id:ch.id,name:ch.name,owner:'system',comment:ch.comment,public:true,created:ch.updated,changed:ch.updated,songCount:ch.tracks.length,duration:ch.tracks.reduce((s,t)=>s+(t.duration||0),0),coverArt:ch.id,entry:ch.tracks.map(t=>publicSong(toSong(t,ch.updated)))}})
    }
   }
   const row=await db.prepare('SELECT * FROM user_playlists WHERE username=? AND id=?').bind(currentUser,id).first()
   if(!row)return reply(missing)
   const ids=playlistEntries(row.importKey,JSON.parse(row.entries||'[]'))
   const [found,stars]=await Promise.all([findTracks(db,currentUser,ids,{warm:true}),
    isNeteaseLiked(row.name,row.importKey)?ensureStars():null])
   const validTracks=ids.map(id=>found.get(id)).filter(Boolean)
   lastListByUser.set(currentUser,validTracks)
   let dur=0
   const entry=validTracks.map(tr=>{const ps=publicSong(toSong(tr));dur+=ps.duration||0;return ps})
   markStars(entry,stars)
   if(ctx?.waitUntil&&validTracks.length){
    ctx.waitUntil(primeCoverUrls(validTracks,currentUser).catch(()=>{}))
    if(shouldPrewarmPlaylist(row.id))ctx.waitUntil(resolveWithFallback(db,validTracks[0],ctx,{prewarm:true}).catch(()=>{}))
   }
   return reply({playlist:{id:row.id,name:row.name,owner:currentUser,comment:row.comment,public:!!row.shared,created:row.created,changed:row.changed,songCount:entry.length,duration:dur,...(entry[0]?{coverArt:entry[0].id}:{}),entry}})
  }
  if(['createPlaylist','updatePlaylist','deletePlaylist'].includes(action)&&
     (get('playlistId')===dailyId||get('id')===dailyId))return reply({error:{code:50,message:'每日推荐为只读歌单'}})
  if(action==='createPlaylist'||action==='updatePlaylist'){
   const create=action==='createPlaylist'
   const existing=get('playlistId')||(create?'':get('id'))
   const invalid={error:{code:10,message:'Invalid or missing parameter'}}
   if(req.method==='HEAD'||(!create&&!existing))return reply(invalid)
   if(existing.startsWith('chart-'))return reply({error:{code:50,message:'排行榜为只读歌单'}})
   const row=existing?await db.prepare('SELECT * FROM user_playlists WHERE username=? AND id=?').bind(currentUser,existing).first():null
   if(existing&&!row)return reply(missing)
   const additions=multi(create?'songId':'songIdToAdd')
   const renameOnly=create&&p.has('name')&&!p.has('songId')&&!p.has('songId[]')
   let entries=[]
   if(row&&(!create||renameOnly))entries=playlistEntries(row.importKey,JSON.parse(row.entries))
   if(!create){
    const remove=multi('songIndexToRemove')
    if(remove.some(i=>!/^\d+$/.test(i)||Number(i)>=entries.length))return reply(invalid)
    const indices=new Set(remove.map(Number))
    entries=entries.filter((_,i)=>!indices.has(i))
   }
   entries=playlistEntries(row?.importKey,entries.concat(additions))
   if(entries.length>50000)return reply(invalid)
   const tracks=await findTracks(db,currentUser,additions)
   if(additions.some(id=>!tracks.has(id)))return reply(missing)
   const id=existing||'pl-'+crypto.randomUUID()
   const name=p.has('name')?clean(get('name'))||'新建歌单':row?.name||'新建歌单'
   const comment=!create&&p.has('comment')?clean(get('comment')):row?.comment||''
   const nowIso=new Date().toISOString()
   const editSongs=create?!renameOnly:additions.length||multi('songIndexToRemove').length
   const save=row?
    db.prepare('UPDATE user_playlists SET name=?,comment=?,changed=?,entries=? WHERE id=? AND username=?')
     .bind(name,comment,nowIso,editSongs?JSON.stringify(entries):row.entries,id,currentUser):
    db.prepare("INSERT INTO user_playlists(id,username,name,comment,shared,created,changed,entries) VALUES(?,?,?,'',0,?,?,?)")
     .bind(id,currentUser,name,nowIso,nowIso,JSON.stringify(entries))
   await persistTracks(db,currentUser,tracks,save)
   if(!create)return reply({})
   return reply({playlist:{id,name,owner:currentUser,songCount:entries.length,created:row?.created||nowIso,changed:nowIso}})
  }
  if(action==='deletePlaylist'){
   const id=get('id')
   if(id.startsWith('chart-'))return reply({error:{code:50,message:'排行榜为只读歌单'}})
   await db.prepare('DELETE FROM user_playlists WHERE username=? AND id=?').bind(currentUser,id).run()
   return reply({})
  }
  if(action==='star'||action==='unstar'){
   const ids=[...new Set([...multi('id'),...multi('artistId'),...multi('albumId')])]
   if(action==='star')for(const tid of ids){
    const tr=await findTrack(db,currentUser,tid)
    if(tr)await saveTrackIfNeeded(db,currentUser,tr)
   }
   await manualStars(db,currentUser,ids,action==='star')
   return reply({})
  }
  if(action==='getStarred'||action==='getStarred2'){
   const [baseSongs,stars]=await Promise.all([ensureBaseSongs(),ensureStars()])
   const res=catalog(baseSongs,action,get,stars);return reply(res)
  }
  if(action==='getTopSongs'){
   const artist=get('artist')||(get('id')?((await ensureBaseSongs()).find(s=>s.artistId===get('id'))?.artist||''):'')
   if(!artist)return reply({topSongs:{song:[]}})
   const snapshot=beginCatalogRead()
   const extra=await searchAll(stripParens(artist)||artist,['kw','tx','kg'])
   await rememberTracks(extra,db,snapshot)
   const count=Math.min(50,Number(get('count'))||20)
   return reply({topSongs:{song:extra.slice(0,count).map(r=>publicSong(toSong(r)))}})
  }
  if(action==='getSimilarSongs'||action==='getSimilarSongs2'){
   const seed=await findTrack(db,currentUser,get('id'))
   let pool=await ensureBaseSongs()
   if(seed?.artist){
    const snapshot=beginCatalogRead()
    const extra=await searchAll(stripParens(seed.artist)||seed.artist,['kw','tx','kg'])
    await rememberTracks(extra,db,snapshot)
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
  if(action==='setRating'){
   const id=get('id'),rating=get('rating')
   if(req.method==='HEAD'||!id||!/^[0-5]$/.test(rating))return reply({error:{code:10,message:'Invalid or missing parameter'}})
   const update=db.prepare(`INSERT INTO user_stats(username,id,rating) VALUES(?,?,?)
    ON CONFLICT(username,id) DO UPDATE SET rating=excluded.rating`).bind(currentUser,id,Number(rating))
   if(id.startsWith('lxr-')||id.startsWith('lxa-')){
    const baseSongs=await ensureBaseSongs()
    let found=baseSongs.some(s=>s.artistId===id||s.albumId===id)
    if(!found){
     const {rows,updatedAt}=await loadPool(db)
     found=rows.some(r=>{const s=toSong(r,updatedAt);return s.artistId===id||s.albumId===id})
    }
    if(!found)return reply(missing)
    await update.run()
    return reply({})
   }
   const row=await findTrack(db,currentUser,id)
   if(!row)return reply(missing)
   await persistTracks(db,currentUser,new Map([[id,row]]),update)
   return reply({})
  }
  if(action==='scrobble'){
   if(req.method==='HEAD')return reply({error:{code:10,message:'Invalid method'}})
   const id=get('id'),nowMs=Date.now()
   const tr=await findTrack(db,currentUser,id);if(tr)await saveTrackIfNeeded(db,currentUser,tr)
   if(get('submission')==='false'||get('submission')==='0'){
    await db.prepare('INSERT OR REPLACE INTO user_now(username,id,atMs,client) VALUES(?,?,?,?)').bind(currentUser,id,nowMs,clean(get('c'))||'Subsonic').run()
   }else if(id){
    const stats=db.prepare(`INSERT INTO user_stats(username,id,plays,lastMs,rating) VALUES(?,?,1,?,0)
     ON CONFLICT(username,id) DO UPDATE SET plays=plays+1,lastMs=MAX(COALESCE(lastMs,0),excluded.lastMs)`).bind(currentUser,id,nowMs)
    await savePlay(db,currentUser,stats,nowMs)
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
   const selected=queueSelection(ids,action.endsWith('ByIndex'),get)
   if(!selected||req.method==='HEAD')return reply({error:{code:10,message:'Invalid or missing parameter'}})
   const tracks=await findTracks(db,currentUser,ids)
   if(ids.some(id=>!tracks.has(id)))return reply(missing)
   const save=db.prepare('INSERT OR REPLACE INTO user_queue(username,ids,idx,position,changed,changedBy) VALUES(?,?,?,?,?,?)')
    .bind(currentUser,JSON.stringify(ids),selected.idx,selected.position,new Date().toISOString(),clean(get('c')).slice(0,64)||'Subsonic')
   await persistTracks(db,currentUser,tracks,save)
   return reply({})
  }
  if(action==='getPlayQueue'||action==='getPlayQueueByIndex'){
   const state=await db.prepare('SELECT * FROM user_queue WHERE username=?').bind(currentUser).first()
   const ids=JSON.parse(state?.ids||'[]')
   const tracks=await findTracks(db,currentUser,ids,{warm:true})
   const indexed=action.endsWith('ByIndex')
   const body=restoreQueue(currentUser,state,ids,indexed,id=>tracks.has(id)&&publicSong(toSong(tracks.get(id))))
   return reply({[indexed?'playQueueByIndex':'playQueue']:body})
  }
  if(action==='getCoverArt'){
   const rawId=get('id')===dailyId?(await dailyForUser(false))?.playlist.coverArt||'':get('id')
   const cleanId=rawId.replace(/^(?:al|ar|so)-/,'')
   let imgUrl=null
   for(const cid of [rawId,cleanId]){
    if(cid.startsWith('chart-')){
     const ch=(await ensureCharts()).find(c=>c.id===cid)
     imgUrl=ch?.coverUrl||(ch?.tracks?.[0]?await fetchCoverUrl(ch.tracks[0],currentUser):null)
     if(imgUrl)break
    }
    let tr=await findTrack(db,currentUser,cid)
    if(!tr&&(cid.startsWith('lxa-')||cid.startsWith('lxr-'))){
     const match=(await ensureBaseSongs()).find(s=>cid.startsWith('lxr-')?s.artistId===cid:s.albumId===cid)
     if(match)tr=await findTrack(db,currentUser,match.id)
    }
    if(tr){imgUrl=await fetchCoverUrl(tr,currentUser);if(imgUrl)break}
   }
   return await fetchCoverImage(imgUrl,currentUser,isSafePublicHttpUrl)||reply(missing)
  }
  if(action==='getLyrics'||action==='getLyricsBySongId'){
   const reqArtist=get('artist').trim(),reqTitle=get('title').trim()
   const tr=await findTrack(db,currentUser,get('id'))||(action==='getLyrics'?await findTrackByMeta(reqArtist,reqTitle,currentUser):null)
   const lrc=tr&&await fetchLyrics(tr,currentUser)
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
   let resolved=await waitForLookup(req.signal,null,()=>!cfg&&ctx?.builtin?ctx.builtin(tr):resolveWithFallback(db,tr,ctx))
   if(req.signal.aborted)return cancelled()
   const select=result=>{
    sample.cacheHit=result.src==='lx-mem'||result.src==='lx-cache'
    sample.fallback=result.src?.startsWith('lx-wasm-')||(result.src==='functiongraph'&&tr.source!=='kw')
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
   if(ctx?.forwardAudio){
    select(resolved)
    return ctx.forwardAudio(resolved.url)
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
   const key=action==='getArtistInfo2'?'artistInfo2':'artistInfo'
   const hit=(await ensureBaseSongs()).find(s=>s.artistId===get('id'))
   const live=hit?.artist?await fetchCloudArtistInfo(hit.artist).catch(()=>null):null
   const info={biography:live?.biography||(hit?hit.artist+' · 云端在线曲库':''),similarArtist:[]}
   if(live?.imageUrl)info.smallImageUrl=info.mediumImageUrl=info.largeImageUrl=live.imageUrl
   return reply({[key]:info})
  }
  if(action==='getAlbumInfo'||action==='getAlbumInfo2'){
   return reply({albumInfo:{notes:''}})
  }
  if(['getAlbumList','getAlbumList2','getAlbum','getArtist','getArtists','getIndexes','getMusicDirectory','getSong','getGenres','getSongsByGenre'].includes(action)){
   const [baseSongs,stars,charts]=await Promise.all([ensureBaseSongs(),ensureStars(),(action==='getAlbumList'||action==='getAlbumList2')?ensureCharts():Promise.resolve([])])
   if(poolActions.has(action)&&(action!=='getIndexes'||display.includePoolInSearch!==false)){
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
   if(action==='getSong'&&res?.song){
    const stats=await db.prepare('SELECT rating FROM user_stats WHERE username=? AND id=?').bind(currentUser,get('id')).first()
    if(stats?.rating)res.song.userRating=res.song.averageRating=stats.rating
   }else if(res&&['getArtist','getArtists','getAlbum','getAlbumList','getAlbumList2'].includes(action)){
    const rated=(await db.prepare("SELECT id,rating FROM user_stats WHERE username=? AND rating>0 AND (id GLOB 'lxr-*' OR id GLOB 'lxa-*')").bind(currentUser).all()).results||[]
    if(rated.length){
     const map=new Map(rated.map(r=>[r.id,r.rating]))
     const apply=item=>{const r=item&&map.get(item.id);if(r)item.userRating=item.averageRating=r}
     if(action==='getArtist')apply(res.artist)
     else if(action==='getArtists')for(const idx of res.artists?.index||[])for(const a of idx.artist||[])apply(a)
     else if(action==='getAlbum')apply(res.album)
     else for(const a of (res.albumList||res.albumList2)?.album||[])apply(a)
    }
   }
   if(res){markStars(res,stars);return reply(res)}
  }
  return reply(missing)
 })
}
