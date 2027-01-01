import {virtualPlaylistActions,virtualPlaylists,implicitPlaylistSearch,appendVirtualPlaylistAlbums} from '../shared/virtual-playlists.js'
import {readJson} from '../providers/netease-import.mjs'
import {isMix} from '../shared/recommendations.js'
import {poolActions} from '../providers/discovery-pool.js'
import {routeSearch} from '../providers/search-routing.js'
import {catalog} from '../shared/catalog.js'
import {adapter} from '../providers/adapter.js'
import {directSource,directTracks} from '../providers/direct-source.js'
import {createHash,timingSafeEqual} from 'node:crypto'
import audio from '../../assets/sample.mp3'
const original='https://upload.wikimedia.org/wikipedia/commons/c/cd/MeekerBallGame.ogg'
const title='Take Me Out to the Ball Game', artist='Edward Meeker'
const album={id:'a1',name:'Edison 1908',artist,artistId:'r1',songCount:2,duration:258,year:1908}
const song={id:'s1',parent:'a1',isDir:false,title,album:album.name,albumId:'a1',artist,artistId:'r1',duration:129,year:1908,created:'2026-12-28T05:27:13.000Z',size:audio.byteLength,suffix:'mp3',contentType:'audio/mpeg',bitRate:80,type:'music',track:1,path:'Edison/1908.mp3'}
const live={...song,id:'live',title:title+' (在线公版)',size:2601437,suffix:'ogg',contentType:'application/ogg',bitRate:161,track:2,path:'Edison/1908.ogg'}
// Indestructible Record #1267, original recording in the public domain.
// https://commons.wikimedia.org/wiki/File:Auld_Lang_Syne.ogg
const stanley={id:'live-1910',parent:'a1910',isDir:false,title:'友谊地久天长 (Auld Lang Syne) (在线公版)',
 artist:"Frank C. Stanley",artistId:'r1910',album:'Indestructible Record 1267',albumId:'a1910',
 duration:142,year:1910,created:'2026-12-28T06:46:42.000Z',size:1943425,suffix:'ogg',contentType:'application/ogg',bitRate:110,
 type:'music',track:1,path:'Indestructible/1267.ogg'}
// A separate catalog ID avoids changing playback (and client caches) for the original recording.
const trial={...stanley,id:'redirect-1910',title:'友谊地久天长 (Auld Lang Syne) 〔302 直连〕',
 track:2,created:'2026-12-28T10:30:00.000Z',contentType:'audio/ogg',path:'Indestructible/1267-direct.ogg'}
const origins=new Map([live,stanley,...directTracks].map(track=>[track.id,track]))
export const publicTrack=id=>origins.get(id)
export function streamPublic(req,id){
 const entry=origins.get(id)
 return entry?directSource.stream(req,entry):null
}
const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}
const lastListByUser=new Map()
const plBurst=[]
const plPrewarmAt=new Map()
function shouldPrewarmList(listId){
 const now=Date.now()
 while(plBurst.length&&now-plBurst[0]>1200)plBurst.shift()
 plBurst.push(now)
 if(plBurst.length>2)return false
 if(now-(plPrewarmAt.get(listId)||0)<60000)return false
 plPrewarmAt.set(listId,now)
 return true
}
function rememberList(username,songs){
 // Keep only IDs. Resolve upcoming songs in the requesting account, on demand.
 lastListByUser.delete(username)
 lastListByUser.set(username,songs.map(song=>song.id))
 if(lastListByUser.size>64)lastListByUser.delete(lastListByUser.keys().next().value)
}
function prewarmNextLocal(panel,collections,username,trackId){
 if(!trackId||(!panel.lxStreamWarmNext&&!panel.lxStreamWarm))return
 const upcoming=[]
 function schedule(){
  if(panel.lxStreamWarmNext)panel.lxStreamWarmNext(upcoming,username)
  else for(const row of upcoming)panel.lxStreamWarm(row)
 }
 const queue=lastListByUser.get(username)||[]
 const index=queue.indexOf(trackId)
 const seen=new Set([trackId])
 if(index>=0){
  for(let i=index+1;i<queue.length&&upcoming.length<5;i++){
   const id=queue[i]
   if(!id?.startsWith('lx-')||seen.has(id))continue
   const row=collections?.identify(id)||panel.lxFindTrack?.(id)||panel.findPoolTrack?.(id)
   if(row){seen.add(id);upcoming.push(row)}
  }
  return schedule()
 }
 // Refreshing a chart may take seconds. Playback can only consult the in-memory snapshot.
 for(const {tracks} of panel.lxCachedCharts?.()||[]){
  const idx=tracks.findIndex(t=>t.id===trackId)
  if(idx<0)continue
  for(let i=idx+1;i<tracks.length&&upcoming.length<5;i++){
   const row=tracks[i]
   if(row.id&&!seen.has(row.id)){seen.add(row.id);upcoming.push(row)}
  }
  break
 }
 schedule()
}
// Only public, reviewed editions have client-facing destinations. Never copy
// a user-supplied URL, Subsonic parameter or authenticated storage link here.
function clientRedirect(location,source){
 return new Response(null,{status:302,headers:{...headers,Location:location,'Content-Length':'0',...(source?{'X-LX-Source':source}:{})}})
}
async function redirectRecording(id,source){
 if(!origins.has(id))return new Response(null,{status:404,headers})
 try{
  // The previously verified test edition has a stable canonical URL. Keep
  // this one hop independent of the metadata API on cold client startup.
  const location=id==='live-1910'?'https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg'
   :(await directSource.info(id)).url
  return clientRedirect(location,source)
 }catch{return new Response(null,{status:502,headers})}
}
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')
function xml(k,v){
 if(Array.isArray(v)){
  if(k==='openSubsonicExtensions')return '<openSubsonicExtensions>'+v.map(x=>xml('openSubsonicExtension',x)).join('')+'</openSubsonicExtensions>'
  return v.map(x=>xml(k,x)).join('')
 }
 if(typeof v!=='object')return '<'+k+'>'+esc(v)+'</'+k+'>'
 let a='',b=''
 for(const [n,x] of Object.entries(v)){
  if(x==null)continue
  if(n==='value'&&['lyrics','line','genre'].includes(k))b+=esc(x)
  else if(typeof x==='object')b+=xml(n,x)
  else a+=' '+n+'="'+esc(x)+'"'
 }
 return '<'+k+a+'>'+b+'</'+k+'>'
}
function equal(x,y){const hash=s=>createHash('sha256').update(s).digest();return timingSafeEqual(hash(x),hash(y))}
function media(req){
 const h={...headers,'Content-Type':'audio/mpeg','Accept-Ranges':'bytes'}
 const n=audio.byteLength,r=req.headers.get('Range')
 let start=0,end=n-1
 if(r){
  const m=/^bytes=(\d*)-(\d*)$/.exec(r)
  if(m){start=m[1]?Number(m[1]):Math.max(0,n-Number(m[2]));if(m[1]&&m[2])end=Math.min(end,Number(m[2]))}
  if(!m||start>end)return new Response(null,{status:416,headers:{...h,'Content-Range':'bytes */'+n}})
  h['Content-Range']='bytes '+start+'-'+end+'/'+n
 }
 h['Content-Length']=String(end-start+1)
 return new Response(req.method==='HEAD'?null:audio.slice(start,end+1),{status:r?206:200,headers:h})
}
// Handled below using the requested ID. Automatic covers need their playlists.
const directActions=new Set(['getCoverArt','getLyrics','getLyricsBySongId','getOpenSubsonicExtensions'])
const playlistJson=(url,signal)=>readJson(url,undefined,undefined,signal)
export default {async fetch(req,env){
 const u=new URL(req.url),p=u.searchParams
 if(req.method==='POST'&&req.headers.get('Content-Type')?.includes('application/x-www-form-urlencoded')){
  const body=new URLSearchParams(await req.text())
  for(const key of new Set(body.keys()))p.delete(key)
  for(const [k,v] of body)p.append(k,v)
 }
 const get=k=>p.get(k)||''
 function reply(obj){
  const v={status:obj.error?'failed':'ok',version:'1.16.1',type:'LX-Check',serverVersion:'0.9.2',...(env.collections?{openSubsonic:true}:{}),...obj}
  return get('f')==='json'?new Response(JSON.stringify({'subsonic-response':v}),{headers:{...headers,'Content-Type':'application/json; charset=utf-8'}}):new Response('<?xml version="1.0" encoding="UTF-8"?>'+xml('subsonic-response',{xmlns:'http://subsonic.org/restapi',...v}),{headers:{...headers,'Content-Type':'application/xml; charset=utf-8'}})
 }
 const reqUser=get('u')
 const userMap=env.users&&typeof env.users==='object'?env.users:(env.MUSIC_PASS?{lx:env.MUSIC_PASS}:{})
 const pass=Object.hasOwn(userMap,reqUser)?userMap[reqUser]:''
 let pw=get('p')
 if(/^enc:(?:[\da-f]{2})+$/i.test(pw))pw=Buffer.from(pw.slice(4),'hex').toString()
 if(!pass||!(get('t')?get('s')&&equal(get('t'),createHash('md5').update(pass+get('s')).digest('hex')):equal(pw,pass)))return reply({error:{code:40,message:'Authentication failed'}})
 const currentUser=reqUser
 env.panel?.recordActivity?.(currentUser)
 const action=u.pathname.match(/^\/rest\/(\w+)(?:\.view)?$/)?.[1]
 const permissions=env.panel?.permissions?.(currentUser)
 const downloadRole=permissions?.download!==false
 if(action==='download'&&!downloadRole)return reply({error:{code:50,message:'Not authorized'}})
 const userCollections=env.collectionsFor?.(currentUser)??(currentUser==='lx'?env.collections:null)
 const readPlaylist=env.panel?.playlistJson||playlistJson
 const virtual=virtualPlaylistActions.has(action)&&await virtualPlaylists(action,p,req.method,{
  readJson:readPlaylist,canImport:permissions?.import!==false,
  save:action==='star'&&env.panel?.playlistSave?env.panel.playlistSave(currentUser):(key,list)=>userCollections.saveSearchedPlaylist(key,list),
  register:tracks=>{
   const rows=userCollections.previewPlaylist(tracks)
   env.panel?.primePlaylist?.(rows,currentUser)
   return rows
  },
  image:env.panel?.playlistImage,suffix:env.panel?.display?.titleSuffix
 })
 if(virtual)return virtual instanceof Response?virtual:reply(virtual)
 const local=env.localLibrary
 // Keep the original English tags for matching imported lists. Give clients
 // that only index the track title the Chinese name of the public MP3 too.
 const localSongs=(local?.tracks()||[]).map(row=>
  row.title==='Auld Lang Syne'&&row.artist===stanley.artist&&row.album==='友谊地久天长 · Indestructible Record 1267'
    ?{...row,displayTitle:'友谊地久天长 (Auld Lang Syne) (MP3)'}:row)
 if(action==='startScan'&&local){
  if(req.method==='HEAD')return reply({error:{code:10,message:'Invalid method'}})
  void local.refresh()
 }
 const isSearch=['search','search2','search3'].includes(action)
 // An explicit null disables online catalog search (LX_CATALOG_SEARCH=0).
 const playlists=isSearch&&env.providerSearch!==null&&implicitPlaylistSearch(action,p,env.panel?.display,req.method,readPlaylist)
 const scope=await routeSearch(action,p,env.providerSearch,req.method)
 const includePoolInSearch=env.panel?.display?.includePoolInSearch!==false
 if(env.panel?.lxStreamEnabled&&req.method==='GET'&&['getSong','getLyrics','getLyricsBySongId'].includes(action)){
  const rawId=get('id')
  if(rawId.startsWith('lx-')){
   const warmRow=userCollections?.identify(rawId)||env.panel.lxFindTrack?.(rawId)||env.panel.findPoolTrack?.(rawId)
   if(warmRow)env.panel.lxStreamWarm?.(warmRow)
  }
 }
 let charts=[]
 const discoverNeedsCharts=new Set(['getScanStatus','startScan','getSimilarSongs','getSimilarSongs2','getTopSongs','getRandomSongs','getAlbumList','getAlbumList2','getAlbum','getArtists','getArtist','getArtistInfo','getArtistInfo2','getSong'])
 if(env.panel?.lxStreamEnabled){
  const cachedBrowse=['getScanStatus','startScan','getAlbum','getArtist','getAlbumList','getAlbumList2','getArtists'].includes(action)||
   (!includePoolInSearch&&(action==='getIndexes'||(isSearch&&!get('query')&&!scope?.selected)))
  if(cachedBrowse&&env.panel.lxCachedCharts){
   charts=env.panel.lxCachedCharts()
   env.panel.lxRefreshStaleCharts?.()
  }else if(action==='getPlaylists'&&env.panel.display?.includeChartsInPlaylists!==false){
   charts=env.panel.lxCachedCharts?.()||[]
   env.panel.lxRefreshStaleCharts?.()
  }else if((!includePoolInSearch&&(action==='getIndexes'||(isSearch&&!get('query')&&!scope?.selected)))||
     (discoverNeedsCharts.has(action)&&!(action==='getSong'&&userCollections?.identify?.(get('id'))))){
   charts=await env.panel.lxCharts?.()||[]
  }else if(action==='getPlaylist'&&get('id').startsWith('chart-')){
   const chart=await env.panel.lxChart?.(get('id'))
   charts=chart?[chart]:[]
   if(chart?.tracks?.length){
    if(shouldPrewarmList(chart.id))for(const t of chart.tracks.slice(0,2))env.panel.lxStreamWarm?.(t)
   }
  }
  if(action==='getTopSongs'){
   const targetId=get('id')
   const artistName=get('artist')||(targetId?(userCollections?.coverFor?.(targetId,localSongs)?.artist||''):'')
   if(artistName){
    const extra=await env.panel.lxSearchArtist?.(artistName,currentUser)||[]
    if(extra.length)charts=[...charts,{id:'virtual-top',tracks:extra,updated:new Date().toISOString()}]
   }
  }else if(action==='getSimilarSongs'||action==='getSimilarSongs2'){
   const targetId=get('id')
   const seed=targetId&&(userCollections?.identify?.(targetId)||env.panel.lxFindTrack?.(targetId)||userCollections?.coverFor?.(targetId,localSongs))
   if(seed?.artist){
    const extra=await env.panel.lxSearchArtist?.(seed.artist,currentUser)||[]
    if(extra.length)charts=[...charts,{id:'virtual-similar',tracks:extra,updated:new Date().toISOString()}]
   }
  }
 }
 const demoSongs=env.hideDemoTracks?[]:[song,...origins.values(),trial]
 const songs=[...demoSongs,...localSongs,...(env.panel?.serviceTracks?.()||[])]
 const mixCover=action==='getCoverArt'&&isMix(get('id'))
 const routed=mixCover?'getPlaylist':action==='startScan'?'getScanStatus':action
 const syncAction=isSearch||routed==='getIndexes'||routed==='getScanStatus'
 const includePool=routed==='getSong'||(poolActions.has(routed)&&(!syncAction||includePoolInSearch)&&
  (!isSearch||(!scope?.rows?.length&&!['local','service'].includes(scope?.selected||''))))
 if(includePool){
  const pool=env.panel?.discoveryPool?.()
  const tracks=routed==='getSong'?[env.panel?.findPoolTrack?.(get('id'))].filter(Boolean):pool?.tracks
  if(tracks?.length)charts=[...charts,{id:'discovery',updated:pool.updatedAt,tracks}]
 }
 // Mix generation consumes only the discovery snapshot and already cached charts.
 const dailyRows=settings=>{
  if(!env.panel?.lxStreamEnabled)return []
  const pool=settings.includePool?env.panel.discoveryPool?.()?.tracks||[]:[]
  if(!settings.includeCharts)return pool
  const cached=charts.length?charts:env.panel.lxCachedCharts?.()||[]
  return pool.concat(cached.flatMap(chart=>chart.tracks||[]))
 }
 const result=directActions.has(routed)?null:userCollections?userCollections.handle(routed,p,songs,req.method,scope,env.panel?.binding(),charts,env.panel?.display,dailyRows,env.panel?.recommendations):catalog(songs,routed,get)
 if(playlists)appendVirtualPlaylistAlbums(result,action,await playlists)
 if(action==='getPlaylist'&&env.panel?.lxStreamEnabled&&Array.isArray(result?.playlist?.entry)){
  rememberList(currentUser,result.playlist.entry)
  const picked=result.playlist.entry.map(s=>userCollections?.identify?.(s.id)||env.panel.lxFindTrack?.(s.id)||env.panel.findPoolTrack?.(s.id)).filter(Boolean)
  if(picked.length)void env.panel.primePlaylistCovers?.(picked,currentUser)
 }
 if(action==='getRandomSongs'&&env.panel?.lxStreamEnabled&&Array.isArray(result?.randomSongs?.song)){
  const picked=result.randomSongs.song.map(s=>userCollections?.identify?.(s.id)||env.panel.lxFindTrack?.(s.id)).filter(Boolean)
  if(picked.length){
   rememberList(currentUser,picked)
   if(shouldPrewarmList('random:'+currentUser))for(const t of picked.slice(0,3))env.panel.lxStreamWarm?.(t)
  }
 }
 if(result?.scanStatus)result.scanStatus.scanning=!!local?.scanning
 if(result&&!mixCover){
  if((action==='getArtistInfo'||action==='getArtistInfo2')&&env.panel?.lxArtistInfo){
   const key=action==='getArtistInfo2'?'artistInfo2':'artistInfo'
   const info=result[key]
   if(info&&typeof info.biography==='string'){
    const name=info.biography.replace(/ · 当前曲库收录 \d+ 张专辑、\d+ 首歌曲$/,'').trim()
    const live=name&&await env.panel.lxArtistInfo(name).catch(()=>null)
    if(live?.biography)info.biography=live.biography
    if(live?.imageUrl)info.smallImageUrl=info.mediumImageUrl=info.largeImageUrl=live.imageUrl
   }
  }
  return reply(result)
 }
 const missing={error:{code:70,message:'Not found'}}
 switch(action){
 case 'ping':return reply({})
 case 'getOpenSubsonicExtensions':{
  const names=userCollections?['formPost','songLyrics','indexBasedQueue','topSongsByArtistId']:['formPost']
  return reply({openSubsonicExtensions:names.map(name=>({name,versions:[1]}))})
 }
 case 'getCoverArt':case 'getLyrics':case 'getLyricsBySongId':{
  const rawId=mixCover?result?.playlist?.coverArt||'':get('id')
  let id=rawId
  const lxRow=rawId.startsWith('lx-')?(userCollections?.identify(rawId)||env.panel?.lxFindTrack?.(rawId)||env.panel?.findPoolTrack?.(rawId)):null
  if(id.startsWith('lx-'))id=userCollections?.resolve(id,songs)||''
  const value=await local?.extra?.(action,p,id)
  if(value instanceof Response)return value
  if(value)return reply(value)
  if(env.panel?.lxStreamEnabled){
   if(action==='getCoverArt'){
    const online=lxRow?await env.panel.lxCover?.(lxRow,currentUser):await env.panel.lxCoverForId?.(rawId,songs,userCollections,currentUser)
    if(online instanceof Response)return online
   }else if(lxRow){
    const online=await env.panel.lxLyrics?.(action,lxRow,currentUser)
    if(online)return reply(online)
   }else if(action==='getLyrics'){
    const online=await env.panel.lxLyricsByMeta?.(get('artist'),get('title'),currentUser)
    if(online)return reply(online)
   }
  }
  if(action==='getLyrics')return reply({lyrics:{}})
  if(action==='getLyricsBySongId')return reply({lyricsList:{structuredLyrics:[]}})
  return reply(missing)
 }
 case 'getLicense':return reply({license:{valid:true}})
 case 'getUser':{
  if(get('username')&&get('username')!==currentUser)return reply({error:{code:50,message:'Not authorized'}})
  return reply({user:{username:currentUser,streamRole:true,downloadRole,adminRole:false,settingsRole:false,
   uploadRole:false,playlistRole:true,coverArtRole:false,commentRole:false,podcastRole:false,
   jukeboxRole:false,shareRole:false,videoConversionRole:false,scrobblingEnabled:!!userCollections,folder:[1]}})
 }
 case 'getPlaylists':return reply({playlists:{playlist:[]}})
 case 'getStarred2':return reply({starred2:{song:[],album:[],artist:[]}})
 case 'lxProbe':return Response.json(await adapter(original).probe(),{headers})
 case 'stream':case 'download':{
 // Do not redirect POST bodies or change the download API.
 const canRedirect=action==='stream'&&['GET','HEAD'].includes(req.method)
 const useRedirect=canRedirect&&env.panel?.publicRedirect===true
 const playPublic=id=>useRedirect?redirectRecording(id):streamPublic(req,id)
 const playService=async id=>{
  const target=useRedirect&&env.panel?.adapterPublicId?.(id)
  if(target&&origins.has(target))return redirectRecording(target)
  return await env.panel?.streamService?.(req,id)??reply(missing)
 }
 if(get('id')===trial.id)return canRedirect?redirectRecording(stanley.id):streamPublic(req,stanley.id)
 if(origins.has(get('id')))return playPublic(get('id'))
 if(get('id')==='s1')return media(req)
 if(get('id').startsWith('svc-'))return playService(get('id'))
 if(get('id').startsWith('lx-')){
  const row=userCollections?.identify(get('id'))||env.panel?.lxFindTrack?.(get('id'))||env.panel?.findPoolTrack?.(get('id'))
  const matched=env.panel?.matchService?.(row)
  if(matched)return playService(matched.id)
  const streaming=env.panel?.lxStreamEnabled
  if(streaming){
   if(row)env.panel.recordPlayed?.(currentUser,row)
   const streamed=await env.panel.lxStreamPlay?.(req,row,{canRedirect,username:action==='stream'?currentUser:undefined})
   if(streamed){
    const range=req.headers.get('range')
    if(action==='stream'&&req.method!=='HEAD'&&!req.signal.aborted&&(!range||/^bytes=0-/i.test(range))&&
       (streamed.ok||streamed.status===302)){
     prewarmNextLocal(env.panel,userCollections,currentUser,get('id'))
    }
    return streamed
   }
  }
  // Matching the local library builds an index. Only pay for it when a fallback is needed.
  const linked=userCollections?.resolve(get('id'),songs)
  const backup=env.panel?.fallback?.(row,linked)
  if(streaming){
   if(backup&&env.panel.fallback(row,linked)===backup){
    if(origins.has(backup))return canRedirect?redirectRecording(backup,'public-match'):streamPublic(req,backup)
    if(backup===linked)return await local?.stream(req,linked)??reply(missing)
   }
   if(linked)return await local?.stream(req,linked)??reply(missing)
   return reply({error:{code:70,message:'音源未能解析出可播放的音频地址，请稍后重试或切换平台版本'}})
  }
  if(canRedirect&&env.panel?.lxDirect){
   // Give the original resolver a bounded head start. Its own network budget
   // continues to apply; a later success can be reused only for this exact track.
   let timer,resolved
   try{
    const direct=env.panel.lxDirect(row)
    resolved=backup?await Promise.race([direct,new Promise(done=>{timer=setTimeout(()=>done(null),1600)})]):await direct
   }finally{clearTimeout(timer)}
   if(resolved?.id&&resolved.location)return clientRedirect(resolved.location,'lx-aggregate')
   if(resolved&&!backup)return reply({error:{code:70,message:resolved.message}})
  }
  if(backup&&env.panel.fallback(row,linked)===backup){
   if(origins.has(backup))return canRedirect?redirectRecording(backup,'public-match'):streamPublic(req,backup)
   if(backup===linked)return await local?.stream(req,linked)??reply(missing)
  }
  if(env.panel?.lxMatch)return reply({error:{code:70,message:'仅记录，未匹配已连接的音频文件或已核验的公版录音。'}})
  if(env.panel?.binding()){
   const target=await env.panel.choose(row,linked)
   if(!target)return reply({error:{code:70,message:'音源未返回已连接文件库中的音频或对应的公版录音，请检查音源和库连接'}})
   if(origins.has(target))return playPublic(target)
   if(target.startsWith('dav-'))return await env.panel.stream(req,target)??reply({error:{code:70,message:'连接的文件库没有返回对应的音频'}})
   if(target!==linked)return reply(missing)
  }
  if(!linked)return reply({error:{code:70,message:'仅有歌单记录，未匹配到本地音频'}})
  return await local?.stream(req,linked)??reply(missing)
 }
 return await local?.stream(req,get('id'))??reply(missing)
 }
 case 'probe':{
  const res=await fetch(original,{method:'HEAD',headers:{'User-Agent':'LX-Subsonic-Check/0.1 (https://commons.wikimedia.org/wiki/File:MeekerBallGame.ogg)'},redirect:'manual'})
  return Response.json({status:res.status,type:res.headers.get('content-type'),size:res.headers.get('content-length')},{headers})
 }
 default:return reply(missing)
 }
}}
