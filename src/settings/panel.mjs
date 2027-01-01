import {fallbackJobs} from './fallback-jobs.mjs'
import {probeFunctionGraph} from '../shared/functiongraph.js'
import {failureStats,label} from '../shared/diagnostics.js'
import {audited} from '../shared/admin-audit.js'
import {localAudit} from './admin-audit.mjs'
import {readRecommendations,validRecommendations} from '../shared/recommendations.js'
import {localAccounts} from './accounts.mjs'
import {userActions} from '../shared/accounts.js'
import {denied,restricted} from '../shared/permissions.js'
import {subscriptionActions,subscriptionRequest,runDueSubscriptions,subscribed} from '../providers/subscriptions.js'
import {nodeMaintenance} from './maintenance.mjs'
import {taskActions} from '../shared/maintenance.js'
import {accountBackup,backupActions} from '../shared/account-backup.js'
import {lyricScorer} from '../shared/lyrics.js'
import {dashboard,nodeTotals} from '../shared/admin-dashboard.js'
import {validPlatform,platforms} from '../shared/lx-platforms.js'
import {fetchPool,mergePool} from '../providers/discovery-pool.js'
import {displaySettings,validDisplay} from './display-settings.js'
import {readFileSync,renameSync,writeFileSync,rmSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
import {recording,knownResults} from '../lx/lx-recordings.mjs'
import {aggregateRedirect} from '../lx/lx-redirect.mjs'
import {createLXAdapter} from '../lx/lx-adapter.mjs'
import {scriptList,enabledScripts,metadata,scriptActions,updateScripts,importAddress,readSource} from '../lx/lx-scripts.js'
import {changeScripts} from '../lx/script-updates.js'
import {createLXStream,createLXPort,openPublic} from '../lx/lx-stream.mjs'
import {probeScript} from '../lx/script-probe.js'
import {createLXExtras} from '../lx/lx-extras.mjs'
import {createLXCharts} from '../providers/lx-charts.mjs'
import {searchPlaylistsBySource,importSearchedPlaylist} from '../providers/playlist-search.js'
import {createArtistInfoFetcher} from '../providers/artist-info.js'
import {searchNeteasePlaylists,searchNeteaseUsers} from '../providers/netease-core.js'
import {parseNeteaseInput,fetchNeteaseUserPlaylists,importNeteasePlaylist,readJson as readPlaylistJson} from '../providers/netease-import.mjs'
import {authorizedService} from '../library/authorized-service.mjs'
import {connectedLibrary} from '../library/connected-library.mjs'
import {importScript} from '../lx/source-import.mjs'
import {access} from './panel-auth.mjs'
import {selectScript,publicId,sample,describeScript} from '../lx/panel-library.mjs'
import {settingsPage} from './settings-page.js'

let protocolWorker
async function loadProtocolWorker(){
 try{return (await import('../server/worker.js')).default}
 catch(error){
  // Unbundled Node needs the repository loader for the worker's binary MP3 import.
  if(error.code!=='ERR_UNKNOWN_FILE_EXTENSION')throw error
  const {loadWorker}=await import(new URL('../../scripts/load-worker.mjs',import.meta.url))
  return (await loadWorker()).default
 }
}
async function selfCheck(env){
 const worker=await (protocolWorker??=loadProtocolWorker())
 // In-process form requests use a disposable credential. No provider lookups or daily writes.
 env.MUSIC_PASS=randomBytes(24).toString('hex')
 const results=[]
 async function check(action,params,count,note=''){
  const start=performance.now()
  const row={action,ok:false,status:0,ms:0,count:0,note}
  results.push(row)
  try{
   const response=await worker.fetch(new Request('http://localhost/rest/'+action+'.view',{method:'POST',
    body:new URLSearchParams({u:'lx',p:env.MUSIC_PASS,f:'json',v:'1.16.1',c:'selfCheck',...params})}),env)
   row.status=response.status
   if(action==='getCoverArt'&&response.headers.get('content-type')?.startsWith('image/')){
    row.count=(await response.arrayBuffer()).byteLength?1:0
    row.ok=response.ok&&row.count===1
    return
   }
   const body=(await response.json())['subsonic-response']
   if(!response.ok||body?.status!=='ok'||body.error){
    row.note=action==='getCoverArt'&&body?.error?.code===70?'未找到本地封面':'接口返回错误'
    return
   }
   const size=count(body)
   if(!Number.isSafeInteger(size)||size<0)throw Error()
   row.count=size
   row.ok=true
   return body
  }catch{row.note='请求失败或响应格式异常'}
  finally{row.ms=Math.round(performance.now()-start)}
 }
 const length=items=>Array.isArray(items)?items.length:NaN
 const artists=groups=>groups.reduce((n,g)=>n+length(g.artist),0)
 const songs=body=>length(body.searchResult3.song)
 await check('getScanStatus',{},b=>b.scanStatus.count)
 await check('getIndexes',{},b=>artists(b.indexes.index))
 await check('getArtists',{},b=>artists(b.artists.index))
 const search=await check('search3',{query:''},songs,'空查询')
 const rows=search?.searchResult3.song||[]
 const sample=env.localLibrary?.tracks().find(r=>r.coverArt)||rows.find(r=>r?.coverArt)||rows[0]
 const title=String(sample?.title||'友谊地久天长')
 await check('search3',{query:title.slice(0,32),scope:'local'},songs,'关键词')
 await check('getLyrics',{title,artist:sample?.artist||''},b=>b.lyrics.value?1:0,'按歌名')
 if(sample)await check('getCoverArt',{id:sample.coverArt||sample.id,size:64},()=>null)
 else results.push({action:'getCoverArt',ok:true,status:0,ms:0,count:0,note:'无曲目，已跳过'})
 await check('getPlaylists',{},b=>length(b.playlists.playlist),'不含每日推荐和私人漫游')
 return results
}

async function importPublicScript(value){
 const address=importAddress(value)
 if(address.startsWith('https:'))return importScript(value)
 const res=await openPublic(address)
 try{return await readSource(res,res.statusCode,res.headers['content-length'])}
 finally{res.destroy()}
}
const defaults={providers:['kw','tx','kg'],mode:'library',script:''}
const defaultPrivateOrigin=(process.env.PRIVATE_ORIGIN||'').replace(/\/+$/,'')
function config(raw){
 if(!raw||!['library','public','lx'].includes(raw.mode)||!Array.isArray(raw.providers)||
    raw.providers.length>16||!raw.providers.every(validPlatform)||
    typeof raw.script!=='string'||Buffer.byteLength(raw.script)>262144||raw.script.includes('\0'))return null
 if(raw.quality!=null&&!['auto','128k','320k','flac','flac24bit'].includes(raw.quality))return null
 return {mode:raw.mode,providers:[...new Set(raw.providers)],script:raw.script,...(raw.quality?{quality:raw.quality}:{})}
}
function read(url,fallback=''){
 try{return readFileSync(url,'utf8').trim()}catch{return fallback}
}
function atomic(file,value){
 const temp=new URL('settings.'+randomBytes(8).toString('hex')+'.tmp',file)
 try{
  writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx',flush:true})
  renameSync(temp,file)
 }finally{rmSync(temp,{force:true})}
}
export function createPanel({monitorFactory,accessInfo,dataDir,pass,collectionsFor,testing=false,collections,localLibrary,publicTrack,streamPublic,open,importer=importPublicScript,fallbackSearch,transcodeOgg=true,helper}){
 const {users,recordActivity,manage,permissions,guardImport}=localAccounts({dataDir,pass,testing,atomic})
 const audit=localAudit(dataDir,testing,atomic)
 const recommendationsFile=new URL('recommendations.json',dataDir)
 let recommendations=readRecommendations(!testing&&read(recommendationsFile))
 const displayFile=new URL('display-settings.json',dataDir)
 let display=displaySettings({},process.env.LX_TITLE_SUFFIX==='1')
 if(!testing){
  try{display=displaySettings(JSON.parse(read(displayFile)),display.titleSuffix)}catch{}
 }
 const accountCollection=username=>collectionsFor?.(username)??(username==='lx'?collections:null)
 const supportsNativeWy=()=>lxStream.enabled&&enabledScripts(current,profile,'wy').length>0
 const matchSources=()=>{
  const declared=enabledScripts(current,profile).flatMap(s=>Object.keys(s.profile?.sources||{}))
  const pool=Array.isArray(current.providers)?current.providers:[...new Set(['kw','tx','kg',...declared])]
  const list=[...new Set(pool.filter(s=>validPlatform(s)&&s!=='wy'&&(!lxStream.enabled||enabledScripts(current,profile,s).length>0)))]
  return list.length?list:['kw','tx','kg']
 }
 function subscriptions(username){
  const allowed=()=>users[username]&&permissions(username).subscriptions
  if(!allowed())return null
  const source=accountCollection(username)?.subscriptions
  if(!source)return null
  const store=source.withAccess(allowed)
  return {store,search:fallbackSearch,readJson:url=>readPlaylistJson(url,open),keepNative:supportsNativeWy,searchSources:matchSources}
 }
 async function syncSubscriptions(available=()=>true,budget=8,beforeBatch){
  if(!fallbackSearch)return false
  const rows=[]
  for(const username of Object.keys(users)){
   try{
    if(!available(username))continue
    const service=subscriptions(username)
    if(service)for(const row of await service.store.due(Date.now()))rows.push({username,...row})
   }catch{console.warn('Unable to check playlist subscriptions for one account')}
  }
  rows.sort((a,b)=>a.dueAt-b.dueAt)
  return await runDueSubscriptions(rows,username=>users[username]?subscriptions(username):null,budget,beforeBatch)
 }
 async function runScheduledSync(available,{skipScriptCheck=false,pacing}={}){
  // Keep a failed or outdated script from blocking other users' subscriptions.
  const policy=await jobs.settings()
  const scan=(budget,beforeBatch)=>syncSubscriptions(available,budget,beforeBatch)
  const [hasMore]=await Promise.all([
   policy.subscriptionSync?(pacing?pacing.run(scan):scan()):false,
   !skipScriptCheck&&policy.scriptChecks?editScripts(null).catch(()=>console.warn('Script update deferred')):null
  ])
  return !!hasMore
 }
 const target=new URL('source-settings.json',dataDir)
 const key=read(new URL('panel-key',dataDir))
 let cloudOrigin=read(new URL('panel-origin',dataDir))
 if(!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(cloudOrigin))cloudOrigin=''
 const libraryFile=new URL('connected-library.json',dataDir)
 let current=defaults, profile=null, library=connectedLibrary(null,open),revision=0
 if(!testing){
  try{
   const stored=JSON.parse(read(target))
   current=config(stored)||defaults
   if(Array.isArray(stored.scripts)){
    current={...current,scripts:scriptList(stored)}
    const primary=enabledScripts(current)[0]
    current.script=primary?.script||''
    profile=primary?.profile||null
   }else if(current.mode==='lx')profile=stored.profile||null
  }catch{}
  try{library=connectedLibrary(JSON.parse(read(libraryFile)),open)}catch{}
 }
 const redirectFile=new URL('public-redirect.json',dataDir)
 let publicRedirect=!testing&&read(redirectFile)==='true'
 const lxRedirectFile=new URL('lx-redirect.json',dataDir)
 const lxRedirect=aggregateRedirect({getConfig:()=>current,open,enabled:!testing&&read(lxRedirectFile)==='true',
  persist:value=>{if(!testing)atomic(lxRedirectFile,value)}})
 const matchFile=new URL('lx-match.json',dataDir)
 let matchEnabled=!testing&&read(matchFile)==='true'
 const lxStreamFile=new URL('lx-stream.json',dataDir)
 let savedStream=null
 if(!testing)try{
  const rawStream=JSON.parse(read(lxStreamFile))
  if(typeof rawStream==='boolean')savedStream={enabled:rawStream,mode:'proxy'}
  else if(rawStream&&typeof rawStream==='object')savedStream={enabled:rawStream.enabled===true,mode:['auto','redirect'].includes(rawStream.mode)?rawStream.mode:'proxy'}
 }catch{}
 const lxStream=createLXStream({monitorFactory,getConfig:()=>current,getProfile:()=>profile,enabled:savedStream?.enabled===true,mode:savedStream?.mode||'proxy',
  persist:value=>{if(!testing)atomic(lxStreamFile,value)},fallbackSearch,transcodeOgg,helper})
 const fillFile=new URL('fallback-jobs.json',dataDir)
 let fillState
 if(!testing)try{fillState=JSON.parse(read(fillFile))}catch{}
 const fills=fallbackJobs({state:fillState,save:value=>{if(!testing)atomic(fillFile,value)},guard:guardImport,
  search:fallbackSearch,store:user=>accountCollection(user)?.fallbackFill,
  providers:()=>fallbackSearch&&lxStream.enabled?current.providers.filter(s=>Object.hasOwn(platforms,s)&&enabledScripts(current,profile,s).length):[]})
 async function lxStreamPlay(req,row,{username,canRedirect}={}){
  const finish=fills.foreground()
  try{
   const allowed=username&&guardImport(username)
   const onFallback=alt=>{
    if(allowed?.()&&fills.status(username).learn)setImmediate(()=>{
     try{if(allowed()&&!req.signal.aborted)fills.remember(username,row,alt)}catch{}
    })
   }
   return await lxStream.stream(req,row,{canRedirect,onFallback})
  }finally{finish()}
 }
 const lxExtras=createLXExtras({helper,open})
 const fetchArtistInfo=createArtistInfoFetcher({readText:async url=>{
  const res=await (open||openPublic)(url,{method:'GET',headers:{'User-Agent':'Mozilla/5.0'},timeoutMs:2500})
  try{
   if(res.statusCode!==200)return null
   const chunks=[];let size=0
   for await(const chunk of res){
    const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)
    size+=buf.byteLength
    if(size>262144){res.destroy();return null}
    chunks.push(buf)
   }
   return Buffer.concat(chunks,size).toString('utf8')
  }finally{res.destroy()}
 }})
 const lxArtistInfo=name=>lxStream.enabled&&fallbackSearch?fetchArtistInfo(name):Promise.resolve(null)
 const playlistJson=(url,signal)=>readPlaylistJson(url,open,undefined,signal)
 function primePlaylist(tracks,user){
  for(const t of tracks)if(t.coverUrl)lxExtras.primeCover(t,t.coverUrl,user)
 }
 function playlistSave(user){
  const allowed=guardImport(user),store=accountCollection(user)
  return (key,list)=>{
   if(!allowed())return false
   store.saveSearchedPlaylist(key,list)
   primePlaylist(list.tracks,user)
   return true
  }
 }
 const poolFile=new URL('discovery-pool.json',dataDir)
 let pool={tracks:[],updatedAt:null},poolFlight
 try{
  const saved=JSON.parse(read(poolFile))
  if(Array.isArray(saved.tracks)&&saved.tracks.every(t=>t?.id))pool=saved
 }catch{}
 let poolIndex=new Map(pool.tracks.map(t=>[t.id,t]))
 const poolStatus=()=>({count:pool.tracks.length,updatedAt:pool.updatedAt})
 async function updatePool(){
  try{
   const fresh=await fetchPool()
   if(!fresh.length)throw Error('Empty pool')
   const next={tracks:mergePool([...fresh,...pool.tracks]),updatedAt:new Date().toISOString()}
   if(!testing)atomic(poolFile,next)
   pool=next
   poolIndex=new Map(pool.tracks.map(t=>[t.id,t]))
   return {ok:true,...poolStatus(),message:'底库已刷新'}
  }catch{return {ok:false,...poolStatus(),message:'刷新失败，已保留原底库'}}
 }
 const refreshPool=()=>poolFlight??=updatePool().finally(()=>{poolFlight=null})
 const lxCharts=createLXCharts({open,helper,primeCover:(row,url)=>lxExtras.primeCover(row,url)})
 const loadCharts=async({force=false}={})=>{
  if(!lxStream.enabled)return []
  const list=await lxCharts.listCharts({force,wyWaitMs:force?0:4000,enabledCharts:display.enabledCharts})
  for(const chart of list)collections?.registerTracks?.(chart.tracks)
  return list
 }
 const jobs=nodeMaintenance({dataDir,testing,atomic,users,subscriptions,poolStatus,refreshPool,
  chartCount:()=>lxStream.enabled?display.enabledCharts.length:0,
  async refreshCharts(){
   // A failed fetch returns a cached chart, which is not a successful refresh.
   const cached=new Set(lxCharts.cachedCharts(display.enabledCharts))
   const charts=await loadCharts({force:true})
   return charts.filter(chart=>!cached.has(chart)).length
  }
 })
 const getChart=async id=>{
  if(!lxStream.enabled||!display.enabledCharts.includes(id))return null
  const chart=await lxCharts.getChart(id)
  if(chart)collections?.registerTracks?.(chart.tracks)
  return chart
 }
 let backgroundCharts=null
 function lxRefreshStaleCharts(){
  if(backgroundCharts||!lxStream.enabled||!display.includeChartsInPlaylists)return
  const queue=display.enabledCharts.filter(lxCharts.needsRefresh)
  if(!queue.length)return
  async function refresh(){
   while(queue.length&&display.includeChartsInPlaylists){
    const id=queue.shift()
    if(lxCharts.needsRefresh(id))await getChart(id)
   }
  }
  backgroundCharts=Promise.all(Array.from({length:Math.min(3,queue.length)},refresh))
   .catch(()=>console.warn('Background chart refresh failed')).finally(()=>{backgroundCharts=null})
 }
 const lxCoverForId=async(rawId,songs=[],targetCollections=collections,username)=>{
  if(!lxStream.enabled||!rawId)return null
  const candidates=[rawId]
  const stripped=rawId.replace(/^(?:al|ar|so)-/,'')
  if(stripped!==rawId)candidates.push(stripped)
  for(const id of candidates){
   if(id.startsWith('chart-')){
    const url=lxCharts.coverUrl(id)||(await getChart(id))?.coverUrl
    if(url){
     const img=await lxExtras.getCoverByUrl(url)
     if(img)return img
    }
    const first=(await getChart(id))?.tracks?.[0]
    if(first){
     const img=await lxExtras.getCover(first)
     if(img)return img
    }
    continue
   }
   if(id.startsWith('pl-')){
    const source=targetCollections?.playlistSourceId?.(id)
    if(source){
     const image=await lxExtras.getPlaylistCover(source,username)
     if(image)return image
    }
   }
   const direct=lxCharts.findTrack(id)||poolIndex.get(id)||targetCollections?.identify?.(id)||targetCollections?.coverFor?.(id,songs)
   if(direct){
    const img=await lxExtras.getCover(direct,username)
    if(img)return img
   }
  }
  return null
 }
 const matching=()=>matchEnabled&&lxRedirect.state().lxRedirectAvailable
 const playbackState=()=>({...lxRedirect.state(),lxMatch:matching(),...lxStream.state()})
 const serviceFile=new URL('authorized-service.json',dataDir)
 let saved
 if(!testing)try{saved=JSON.parse(read(serviceFile))}catch{}
 const service=authorizedService({open,saved,
  persist:value=>{if(!testing)atomic(serviceFile,value)},
  remove:()=>{if(!testing)rmSync(serviceFile,{force:true})}
 })
 const adapterFile=new URL('lx-adapter.json',dataDir)
 let adapterState
 if(!testing)try{adapterState=JSON.parse(read(adapterFile))}catch{}
 const adapter=createLXAdapter({saved:adapterState,collections,localLibrary,publicTrack,streamPublic,getLibrary:()=>library,
  persist:value=>{if(!testing)atomic(adapterFile,value)},
  remove:()=>{if(!testing)rmSync(adapterFile,{force:true})}
 })
 const matchService=row=>service.match(row)||adapter.match(row)
 const memo=new Map()
 function reset(){memo.clear();revision++;lxRedirect.reset();lxStream.reset()}
 async function choose(row,localId){
  if(!row)return null
  if(current.mode==='library')return localId
  if(current.mode==='public')return publicId(row)||localId
  const id=JSON.stringify([row.source,row.sourceId,row.refs,localId,row.title,row.artist,row.album,row.duration])
  const pending=memo.get(id)
  if(pending&&pending.expires>Date.now())return pending.work
  const gen=revision
  const work=(async()=>{
   const eligible=enabledScripts(current,profile,row.source)
   if(!eligible.length)return localId||null
   for(const entry of eligible){
    const result=await selectScript(entry.script,row,localId,{quality:current.quality,profile:entry.profile,library}).catch(()=>null)
    if(gen!==revision)return null
    if(result)return result
   }
   return null
  })()
  if(memo.size>=300)memo.delete(memo.keys().next().value)
  memo.set(id,{work,expires:Date.now()+120000})
  const result=await work
  if(!result&&memo.get(id)?.work===work)memo.delete(id)
  return result
 }
 function save(value,nextProfile,metadataOnly=false){
  if(!testing)atomic(target,{...value,...(nextProfile?{profile:nextProfile}:{})})
  current=value
  profile=nextProfile
  if(!metadataOnly)reset()
 }
 async function editScripts(data){
  const before=current
  const result=await changeScripts(scriptList(current,profile),data,{importer,describe:describeScript})
  if(!result||result.preview)return result
  if(current!==before){
   if(!data)return null
   throw Error('SCRIPT_CHANGED')
  }
  const {scripts,metadataOnly}=result
  const primary=scripts.find(s=>s.enabled)
  save({...current,scripts,script:primary?.script||''},primary?.profile||null,metadataOnly)
  return result
 }
 function backupFor(username){
  const data=accountCollection(username)?.backup
  if(!data)return null
  return {
   autoPlayback:true,
   read:data.read,
   settings:()=>({display,quality:current.quality||'auto',streamMode:lxStream.mode}),
   merge(records,options){
    if(!options)return data.merge(records)
    const next={...current,quality:options.quality}
    const files=[
     [target,{...next,...(profile?{profile}:{})}],
     [lxStreamFile,{enabled:lxStream.configured,mode:options.streamMode}],
     [displayFile,options.display]
    ]
    // Stage file changes after the last SQL write. Restore the previous files
    // if a filesystem error or the SQLite commit interrupts this operation.
    const undo=[]
    try{
     data.merge(records,()=>{
      if(!testing)for(const [file,value] of files){
       let previous
       try{previous=JSON.parse(readFileSync(file,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
       atomic(file,value)
       undo.push(()=>previous===undefined?rmSync(file,{force:true}):atomic(file,previous))
      }
     })
    }catch(error){
     for(const restore of undo.reverse())restore()
     throw error
    }
    current=next
    display=options.display
    lxStream.restoreMode(options.streamMode)
    reset()
   }
  }
 }
 function panelState(){
  const {scripts,...config}=current
  return {config,profile,scripts:metadata(scriptList(current,profile),lxStream.scriptStats),...playbackState()}
 }
 const search=provider=>(query,sources)=>{
  const standard=sources.length===3&&defaults.providers.every(s=>sources.includes(s))
  const selected=standard?current.providers.slice():sources.filter(s=>current.providers.includes(s))
  if(!matching())return provider(query,selected)
  const gen=revision
  const combine=rows=>gen===revision?knownResults(query,selected,Array.isArray(rows)?rows:[]):[]
  return Promise.resolve().then(()=>provider(query,selected)).then(combine,()=>combine([]))
 }
 async function handle(request){
  const {pathname,origin}=new URL(request.url)
  const privateOrigin=testing?origin:defaultPrivateOrigin||read(new URL('private-origin',dataDir))||origin
  const {headers,allowed,check}=access(request,{privateOrigin,cloudOrigin,key,users})
  const send=(body,status=200)=>Response.json(body,{status,headers})
  const fail=(message,status=400)=>send({ok:false,message},status)
  if(!allowed)return fail('不允许此来源',403)
  if(pathname==='/'||pathname==='/settings'){
   if(!['GET','HEAD'].includes(request.method))return fail('请求方式无效',405)
   const nonce=randomBytes(20).toString('base64')
   const policy="default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'"
   return new Response(request.method==='HEAD'?null:settingsPage(nonce),{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':policy,'X-Frame-Options':'DENY'}})
  }
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers})
  if(request.method!=='POST'||!/^application\/json\b/i.test(request.headers.get('content-type')||''))return fail('仅接受 JSON 请求',415)
  let data
  try{data=await request.json()}catch{return fail('请求格式错误')}
  if(!check(data?.u,data?.p))return fail('用户名或密码错误，或登录已过期',401)
  recordActivity(data.u)
  return audited(audit,data,()=>dispatch(data,pathname,send,fail),send)
 }
 function cleanupMissing({dryRun=true,preview},send,fail){
  if(typeof dryRun!=='boolean')return fail('请选择预览或清理。')
  if(localLibrary?.scanning)return fail('曲库扫描中，请稍后重试。',409)
  const items=[],changes=[]
  let removed=0
  try{
   const local=localLibrary?.tracks()
   const available=new Set(['s1','live','live-1910','redirect-1910',...(local||[]).map(t=>t.id)])
   const digest=createHash('sha256')
   // Use raw saved IDs, never playlist placeholders, playback failures or the capped adapter list.
   // Keep the scan and index-based updates synchronous so other requests cannot reorder a list.
   for(const username of Object.keys(users)){
    const store=accountCollection(username)
    if(!store?.backup||!store.handle)return fail('账号歌单库暂不可用。',503)
    const {tracks,playlists}=store.backup.read()
    const saved=new Set(tracks.map(t=>t.id))
    for(const list of playlists){
     const params=new URLSearchParams({playlistId:list.id})
     list.entries.forEach((id,index)=>{
      // Disconnected services and an unavailable local index are not proof of deletion.
      if(available.has(id)||saved.has(id)||id.startsWith('svc-')||(!local&&id.startsWith('local-'))||
         publicTrack?.(id)||poolIndex.has(id)||lxCharts.findTrack(id)||store.identify(id))return
      params.append('songIndexToRemove',index)
      items.push({username,playlistId:label(list.id),name:label(list.name),trackId:label(id),index})
     })
     if(!params.has('songIndexToRemove'))continue
     digest.update(JSON.stringify([username,list.id,list.name,list.entries,params.toString()]))
     changes.push({store,params})
    }
   }
   const snapshot=digest.digest('hex')
   if(!dryRun){
    if(preview!==undefined&&preview!==snapshot)return fail('歌单或曲库已变化，请重新检查。',409)
    for(const {store,params} of changes){
     const result=store.handle('updatePlaylist',params,[],'POST')
     if(!result||result.error)throw Error()
     removed+=params.getAll('songIndexToRemove').length
    }
   }
   return send({ok:true,dryRun,preview:snapshot,removed,playlistsAffected:changes.length,items})
  }catch{return fail('歌单检查或清理失败，已移除 '+removed+' 条，请重新检查。',500)}
 }
 async function dispatch(data,pathname,send,fail){
  const admin=data.u==='lx'
  const rights=permissions(data.u),reason=denied(data,rights)
  if(reason)return fail(reason,403)
  if(['fallbackLists','fallbackStatus','fallbackPreview','fallbackStart','fallbackPause','fallbackSave'].includes(data.action)){
   if(!rights.import)return fail('此账号未开放歌单导入。',403)
   const user=data.u,store=accountCollection(user)?.fallbackFill
   if(!store)return fail('账号曲库暂不可用。',503)
   const result={}
   try{
    if(data.action==='fallbackLists')result.lists=store.lists()
    if(data.action==='fallbackSave'){
     if(typeof data.learn!=='boolean'||typeof data.auto!=='boolean')return fail('请选择补齐方式。')
     fills.configure(user,data)
    }
    if(data.action==='fallbackPause'){
     if(typeof data.paused!=='boolean')return fail('请选择暂停或继续。')
     fills.pause(user,data.paused)
    }
    if(data.action==='fallbackStart'||data.action==='fallbackPreview'){
     if(typeof data.id!=='string'||!data.id||data.id.length>256)return fail('请选择歌单。')
     if(data.action==='fallbackStart'){
      if(!fills.start(user,data.id))return fail('请检查音源配置，并重新预览待补齐的曲目。')
     }else{
      result.preview=fills.preview(user,data.id)
      if(!result.preview)return fail('歌单已不存在。')
     }
    }
    return send({ok:true,...result,status:fills.status(user)})
   }catch{return fail('备用音源任务暂不可用。',503)}
  }
  if(data.action==='readLikedSync'||data.action==='saveLikedSync'){
   const store=accountCollection(data.u)?.likedSync
   if(!store)return fail('账号歌单库暂不可用。',503)
   if(['fallbackLists','fallbackStatus','fallbackPreview','fallbackStart','fallbackPause','fallbackSave'].includes(data.action)){
   if(!rights.import)return fail('此账号未开放歌单导入。',403)
   const user=data.u,store=accountCollection(user)?.fallbackFill
   if(!store)return fail('账号曲库暂不可用。',503)
   const result={}
   try{
    if(data.action==='fallbackLists')result.lists=store.lists()
    if(data.action==='fallbackSave'){
     if(typeof data.learn!=='boolean'||typeof data.auto!=='boolean')return fail('请选择补齐方式。')
     fills.configure(user,data)
    }
    if(data.action==='fallbackPause'){
     if(typeof data.paused!=='boolean')return fail('请选择暂停或继续。')
     fills.pause(user,data.paused)
    }
    if(data.action==='fallbackStart'||data.action==='fallbackPreview'){
     if(typeof data.id!=='string'||!data.id||data.id.length>256)return fail('请选择歌单。')
     if(data.action==='fallbackStart'){
      if(!fills.start(user,data.id))return fail('请检查音源配置，并重新预览待补齐的曲目。')
     }else{
      result.preview=fills.preview(user,data.id)
      if(!result.preview)return fail('歌单已不存在。')
     }
    }
    return send({ok:true,...result,status:fills.status(user)})
   }catch{return fail('备用音源任务暂不可用。',503)}
  }
  if(data.action==='readLikedSync')return send({ok:true,enabled:store.enabled()})
   if(typeof data.enabled!=='boolean')return fail('请选择是否自动收藏。')
   return send({ok:true,enabled:store.save(data.enabled)})
  }
  if(subscriptionActions.includes(data.action)){
   const sync=await jobs.settings().then(s=>s.subscriptionSync,()=>false)
   const {body,status}=await subscriptionRequest(data,subscriptions(data.u),sync)
   return send(body,status)
  }
  if(backupActions.includes(data.action)){
   const store=backupFor(data.u)
   if(!store)return fail('账号数据暂不可用。',503)
   const {body,status}=await accountBackup(data,data.u,store)
   return send(body,status)
  }
  if(data.action==='read'){
   const capability=rights.import&&(collectionsFor||admin&&collections?.fallbackFill)?{fallbackFill:true}:{}
   if(!admin)return send({ok:true,user:data.u,admin,display,...capability,scripts:[],...restricted(rights)})
   return send({ok:true,dashboard:true,...capability,pool:poolStatus(),...panelState(),admin,display,library:library.summary,service:service.summary,adapter:adapter.summary,publicRedirect})
  }
  if(data.action==='searchNeteasePlaylists'){
   try{
    const playlists=data.source===undefined?await searchNeteasePlaylists(data.query,playlistJson):
     await searchPlaylistsBySource(data.source,data.query,playlistJson)
    return send({ok:true,playlists})
   }catch(e){
    if(e.code==='INVALID_QUERY')return fail('请输入 1 至 100 个字符的歌单关键词。')
    if(data.source&&data.source!=='wy')return fail('暂时无法搜索该平台歌单，请稍后重试。',502)
    return fail('暂时无法搜索网易云歌单，请稍后重试。',502)
   }
  }
  if(data.action==='listNeteasePlaylists'){
   const parsed=parseNeteaseInput(data.input,'uid')
   if(!parsed||parsed.type!=='uid'){
    try{
     const users=await searchNeteaseUsers(data.input,playlistJson,10)
     return send({ok:true,playlists:[],users,message:users.length?'找到 '+users.length+' 位网易云用户，点击「查看歌单」读取公开歌单。':'未找到匹配该昵称的网易云用户。'})
    }catch(e){
     if(e.code==='INVALID_QUERY')return fail('请输入网易云用户 UID、个人主页链接或昵称。')
     return fail('按昵称搜索网易云用户失败，请稍后重试。',502)
    }
   }
   try{
    const playlists=await fetchNeteaseUserPlaylists(parsed.id,{open})
    const suffix=playlists.incomplete?'（后续分页读取失败，列表可能不完整，请重试。）':''
    return send({ok:true,playlists,incomplete:!!playlists.incomplete,message:playlists.length?'找到 '+playlists.length+' 张公开歌单。'+suffix:'未找到公开歌单（私密歌单无法免登录读取）。'})
   }catch{return fail('读取网易云公开歌单失败，请确认 UID 正确且歌单已设为公开。',502)}
  }
  if(data.action==='importNeteasePlaylist'){
   if(data.source!==undefined&&data.source!=='wy'){
    if(!['tx','kg'].includes(data.source))return fail('无效的歌单平台。')
    try{return send(await importSearchedPlaylist(data.source,data.input,playlistJson,playlistSave(data.u)))}
    catch(e){
     if(e.code==='INVALID_PLAYLIST')return fail('无效的歌单 ID。')
     if(e.code==='IMPORT_DENIED')return fail('账号权限已变化，请重新登录。',403)
     return fail('导入失败，请确认歌单已公开。',502)
    }
   }
   const parsed=parseNeteaseInput(data.input,'playlist')
   if(!parsed||parsed.type!=='playlist')return fail('请输入有效的网易云歌单链接或歌单 ID。')
   if(!fallbackSearch)return fail('当前未开启在线搜索，无法匹配歌单曲目。')
   try{
    const target=accountCollection(data.u)
    if(!target)return fail('当前账号的歌单库不可用。',503)
    const stillAllowed=guardImport(data.u)
    const store=target.netease
    if(await target.subscriptions?.has(parsed.id))return fail(subscribed,409)
    const result=await importNeteasePlaylist(parsed.id,data.next,{open,search:fallbackSearch,keepNative:supportsNativeWy(),searchSources:matchSources(),store:{
     load:store.load,
     save:batch=>{
      if(!stillAllowed()||!store.save(batch))return false
      for(const {track,coverUrl} of batch.hits)if(coverUrl)lxExtras.primeCover(track,coverUrl,data.u)
      return true
     }
    }})
    return send(result,result.ok?200:400)
   }catch{return fail('导入网易云歌单失败，请确认链接有效且歌单已设为公开。',502)}
  }
  if(!admin)return fail('需要管理员权限',403)
  if(data.action==='selfCheck'){
   try{
    const results=await selfCheck({collections:accountCollection('lx'),localLibrary,hideDemoTracks:true,
     panel:{binding,display,recommendations:{enabled:false},serviceTracks:()=>service.tracks().concat(adapter.tracks()),
      discoveryPool:()=>pool,lxStreamEnabled:lxStream.enabled,lxCharts:()=>lxCharts.cachedCharts(display.enabledCharts)}})
    return send({ok:true,results})
   }catch{return fail('协议自检暂不可用。',503)}
  }
  if(data.action==='failureStats')return send({ok:true,...failureStats(lxStream.diagnostics().logs)})
  if(data.action==='cleanupMissing')return cleanupMissing(data,send,fail)
  if(data.action==='getRecommendationSettings'||data.action==='setRecommendationSettings'){
   if(pathname!=='/api/sources')return fail('需要管理员权限',403)
   if(data.action==='setRecommendationSettings'){
    if(!validRecommendations(data.settings))return fail('每日推荐设置无效')
    try{if(!testing)atomic(recommendationsFile,data.settings)}catch{return fail('每日推荐设置保存失败',500)}
    recommendations=data.settings
   }
   return send({ok:true,settings:recommendations})
  }
  if(data.action==='dashboard'){
   const names=Object.keys(users)
   const {counts,hours}=nodeTotals(names,accountCollection)
   try{counts.taskErrors+=await jobs.errors()}catch{counts.tasksUnavailable=true}
   const report=dashboard('Node.js',names.length,counts,hours,scriptList(current,profile),poolStatus(),lxStream.diagnostics())
   if(lxStream.monitor)report.performance=lxStream.monitor.snapshot()
   if(accessInfo){
    try{report.access=await accessInfo()}catch{report.access={links:[],tailscale:'unavailable'}}
   }
   return send({ok:true,dashboard:report})
  }
  if(userActions.includes(data.action)||data.action==='setDisplaySettings'){
   if(pathname!=='/api/sources')return fail('需要管理员权限',403)
   if(data.action!=='setDisplaySettings')return manage(data,accountCollection,send,fail)
   if(!validDisplay(data.display))return fail('显示设置无效')
   const next=displaySettings(data.display)
   try{if(!testing)atomic(displayFile,next)}catch{return fail('保存失败',500)}
   display=next
   return send({ok:true,display})
  }
  if(data.action==='probeFunctionGraph')return send(await probeFunctionGraph(helper))
  if(data.action==='probeTrack')return send(await lxStream.probe(data.query))
  if(taskActions.includes(data.action)){
   const {body,status}=await jobs.request(data)
   return send(body,status)
  }
  if(data.action==='poolStatus')return send({ok:true,...poolStatus()})
  if(data.action==='listScripts')return send({ok:true,scripts:metadata(scriptList(current,profile),lxStream.scriptStats)})
  if(data.action==='probeScript'){
   const result=await probeScript(scriptList(current,profile),data,fallbackSearch,async(entry,row,quality,signal)=>{
    const port=createLXPort(open,undefined,signal)
    const key=await selectScript(entry.script,row,undefined,{quality,profile:entry.profile,port,maxRequests:12})
    return !!port.lookup(key)
   })
   return send(result,result.ok?200:400)
  }
  if(data.action==='resetCircuit')lxStream.resetHostCircuit()
  if(data.action==='clearCache'){lxStream.clearCache();lxExtras.clear()}
  if(['diagnostics','resetCircuit','clearCache'].includes(data.action)){
   return send({ok:true,...lxStream.diagnostics(),functionGraph:helper?.stats()})
  }
  if(data.action==='refreshPool')return send(await jobs.execute('pool'))
  if(scriptActions.includes(data.action)){
   try{
    const {preview}=await editScripts(data)
    if(preview)return send({ok:true,...preview})
    return send({ok:true,...panelState(),message:'脚本列表已保存。'})
   }catch{return fail('操作失败，请检查脚本、公开直链或列表状态。')}
  }
  if(data.action==='setLXMatch'){
   if(typeof data.enabled!=='boolean'||data.enabled&&!lxRedirect.state().lxRedirectAvailable)return fail('请先保存兼容的洛雪脚本。')
   try{if(!testing)atomic(matchFile,data.enabled)}catch{return fail('保存失败，原设置未变。',500)}
   matchEnabled=data.enabled
   reset()
   return send({ok:true,...playbackState(),message:matching()?'已开启自动匹配可播版本。':'已关闭自动匹配。'})
  }
  if(data.action==='setLXStream'){
   if(typeof data.enabled!=='boolean')return fail('请选择是否开启自定义源在线点播。')
   if(data.mode!==undefined&&!['auto','proxy','redirect'].includes(data.mode))return fail('请选择有效的播放方式。')
   try{
    const state=lxStream.set(data.enabled,data.mode)
    if(!state)return fail('请先在「自定义 LX」中保存脚本，再开启在线点播。')
    return send({ok:true,...state,message:state.lxStream?'已开启自定义源在线点播（'+({auto:'自动选择',redirect:'302 直连',proxy:'服务端代理'})[state.lxStreamMode]+'）。':'已关闭自定义源在线点播。'})
   }catch{return fail('保存失败，原设置未变。',500)}
  }
  if(data.action==='testLXStream'){
   const target=data.track&&typeof data.track==='object'?data.track:collections?.adapterTracks?.()?.[0]||sample(localLibrary)[0]
   const result=await lxStream.test(target)
   return send(result,result.ok?200:400)
  }
  if(data.action==='setLXRedirect'){
   try{
    const state=lxRedirect.set(data.enabled)
    if(!state)return fail('请先保存已支持的洛雪脚本，再切换直连。')
    return send({ok:true,...state,message:state.lxRedirect?'已开启洛雪 302 直连，仅限可核验录音。':'已停用洛雪 302 直连。'})
   }catch{return fail('保存失败，原设置未变。',500)}
  }
  if(data.action==='testLXRedirect'){
   const result=await lxRedirect.test()
   if(!result)return fail('请先保存已支持的洛雪脚本。')
   return send({ok:true,status:result.status,ready:!!result.id,message:result.message})
  }
  if(data.action==='setPublicRedirect'){
   if(typeof data.enabled!=='boolean')return fail('请选择是否使用公版录音直连。')
   try{if(!testing)atomic(redirectFile,data.enabled)}catch{return fail('未能保存直连设置，原设置未变。',500)}
   publicRedirect=data.enabled
   return send({ok:true,publicRedirect,message:publicRedirect?'公版录音已开启 302 直连。':'公版录音已恢复服务端转发。'})
  }
  if(['testAdapter','connectAdapter','disconnectAdapter','adapterProgress'].includes(data.action)){
   try{
    const result=await adapter.manage(data)
    return send(result,result.ok?200:400)
   }catch{return fail('未能更新适配器，请检查 Mac 的配置。',500)}
  }
  if(['testService','connectService','refreshService','disconnectService'].includes(data.action)){
   try{
    const result=await service.manage(data.action,data.service)
    return send({ok:true,...result})
   }catch(error){
    const messages={
     SUPERSEDED:'连接已变更，请刷新页面确认。',NO_SERVICE:'请先连接授权音乐服务。',
     CATALOG_INVALID:'曲目清单无效。请检查字段、重复 ID 和重复关联，最多 5000 首。原设置未变。',
     PROBE_FAILED:'清单读取成功，但第一首的音频验证失败。请检查 HEAD、文件大小、音频类型和 Range 分段响应。原设置未变。',
     SERVICE_UNAVAILABLE:'无法读取曲库。请检查公开 HTTPS 地址、令牌和 /v1/tracks 的 JSON 响应。原设置未变。'
    }
    return fail(Object.hasOwn(messages,error.message)?messages[error.message]:'操作失败，请检查 Mac 上的配置。')
   }
  }
  if(data.action==='connectLibrary'){
   try{
    const candidate=connectedLibrary(data.library,open)
    const account=await candidate.connect()
    if(!testing)atomic(libraryFile,account)
    library=candidate
    reset()
    return send({ok:true,library:library.summary,message:'已连接文件库。'})
   }catch{return fail('连接失败。请核对 HTTPS WebDAV 目录、账号和应用密码。原文件库未变。')}
  }
  if(data.action==='disconnectLibrary'){
   try{if(!testing)rmSync(libraryFile,{force:true})}catch{return fail('未能移除连接，请重试。',500)}
   library=connectedLibrary(null,open)
   reset()
   return send({ok:true,library:null,message:'已断开文件库，本机曲库仍可用。'})
  }
  if(data.action==='import'||data.action==='inspect'){
   let script=data.script
   if(data.action==='import'){
    try{script=await importer(data.url)}catch{return fail('无法读取脚本。请使用公开 HTTP(S) 直链，或选择本机 .js 文件。')}
   }
   try{
    const detail=await describeScript(script)
    return send({ok:true,profile:detail,...(data.action==='import'?{script}:{})})
   }catch{return fail('脚本初始化失败。请检查脚本是否注册 musicUrl、在 150ms 内完成 inited 声明（不含联网请求），并至少声明一个支持音质的平台。')}
  }
  const next=config(data.config)
  if(!next||!['save','test'].includes(data.action))return fail('请检查平台、播放模式、音质和脚本大小')
  let nextProfile=null
  if(next.mode==='lx'){
   try{nextProfile=await describeScript(next.script)}
   catch{return fail('脚本初始化失败。请检查平台声明和 musicUrl 处理函数，原设置未变。')}
   const names=Object.keys(nextProfile.sources).map(k=>platforms[k]||k).join('、')
   if(data.action==='test')return send({ok:true,profile:nextProfile,message:'脚本初始化成功，支持'+names+'。实际音频在点播时验证。'})
  }
  const [row,localId]=sample(localLibrary)
  const result=next.mode==='public'?publicId(row):localId
  if(data.action==='test'){
   if(!result)return fail('Mac 曲库中未找到测试用的《友谊地久天长》，原设置未变。')
   const req=new Request('http://localhost/',{headers:{Range:'bytes=0-4095'}})
   const online=!!publicTrack(result)
   try{
    const r=await (online?streamPublic(req,result):localLibrary.stream(req,result))
    if(r?.status!==206||!/^bytes 0-4095\//.test(r.headers.get('Content-Range')||'')){
     await r?.body?.cancel()
     throw Error()
    }
    const bytes=Buffer.from(await r.arrayBuffer())
    if(bytes.length!==4096||online&&bytes.toString('ascii',0,4)!=='OggS')throw Error()
   }catch{return fail('未能读取测试音频，请检查连接。原设置未变。',502)}
   const source=online?'在线公版录音':'Mac 本机文件'
   return send({ok:true,message:'已读到《友谊地久天长》的音频片段，来源为 '+source+'。测试未保存设置。'})
  }
  const scripts=scriptList(current,profile)
  if(next.mode==='lx'&&current.scripts){
   next.scripts=updateScripts(scripts,{action:'saveScript',script:next.script},nextProfile)
  }else if(current.scripts&&next.script===current.script){
   next.scripts=current.scripts
   nextProfile=profile
  }else if(current.scripts?.length>1){
   next.scripts=current.scripts
   next.script=current.script
   nextProfile=profile
  }
  try{save(next,nextProfile)}catch{return fail('Mac 未能写入配置，原设置未变',500)}
  return send({ok:true,...panelState(),admin,display,library:library.summary,message:'已保存，下一次搜索或播放立即生效。'})
 }
 function fallback(row,localId){
  if(!matching()||!row)return null
  if(recording(row))return 'live-1910'
  return localId||null
 }
 function binding(){
  if(current.mode==='library'&&!service.summary&&!adapter.summary)return null
  const mode=current.mode,sources=enabledScripts(current,profile),auto=matching(),onlineStream=lxStream.enabled
  const bind=(row,local)=>{
   const matched=matchService(row)
   if(matched)return matched
   if(onlineStream&&lxStream.supports(row.source)){
    return {id:local?.id,duration:local?.duration||row.duration,pending:true,onlinePlayable:true,coverArt:local?.coverArt||row.id,
     suffix:local?.suffix||'mp3',contentType:local?.contentType||'audio/mpeg',size:local?.size,bitRate:local?.bitRate}
   }
   if(auto){
    if(recording(row))return publicTrack('live-1910')
    return local||null
   }
   if(mode==='library')return local
   const online=publicTrack(publicId(row))
   if(mode==='public')return online||local
   if(!sources.some(s=>!s.profile?.sources||s.profile.sources[row.source]?.length))return local||null
   // Custom sources resolve on play. A declaration alone is not proof of audio.
   return {id:local?.id,duration:local?.duration||row.duration,pending:true}
  }
  // Different requests get fresh closures even when source capabilities match.
  if(!service.summary&&!adapter.summary)bind.browseKey=JSON.stringify([mode,auto,onlineStream,sources.map(s=>s.profile?.sources)])
  return bind
 }
 const lxSearchArtist=async(artist,username='lx')=>{
  if(!lxStream.enabled||!fallbackSearch||!artist)return []
  const cleaned=String(artist).replace(/[（(][^()（）]{0,48}[)）]/gu,' ').trim()||String(artist).trim()
  if(!cleaned)return []
  try{
   const rows=await fallbackSearch(cleaned,current.providers)
   if(!Array.isArray(rows)||!rows.length)return []
   const normalized=rows.slice(0,30)
   accountCollection(username)?.registerTracks?.(normalized)
   return normalized
  }catch{return []}
 }
 const lastPlayedByUser=new Map()
 const recordPlayed=(username,row)=>{
  if(username&&row?.id){
   lastPlayedByUser.set(username,{row,at:Date.now()})
   if(lastPlayedByUser.size>64)lastPlayedByUser.delete(lastPlayedByUser.keys().next().value)
  }
 }
 const lxLyricsByMeta=async(rawArtist,rawTitle,username='lx')=>{
  if(!lxStream.enabled)return null
  const artist=String(rawArtist||'').trim(),title=String(rawTitle||'').trim()
  if(!title)return null
  const strip=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/[|｜].*$/u,' ').replace(/\s+/gu,' ').trim()
  const score=lyricScorer(artist,title)
  const pick=rows=>{
   let best=null,bestScore=-1
   for(const r of rows){const s=score(r);if(s>bestScore){bestScore=s;best=r}}
   return bestScore>=12?best:(bestScore>=10&&!artist?best:null)
  }
  const recent=username?lastPlayedByUser.get(username):null
  let match=(recent&&Date.now()-recent.at<180000&&score(recent.row)>=12)?recent.row:null
  if(!match)match=pick(poolIndex.values())||pick(accountCollection(username)?.adapterTracks?.()||[])
  if(!match&&fallbackSearch){
   const q=(strip(title)+' '+strip(artist)).trim()
   if(q)match=pick(await fallbackSearch(q,['kw','tx','kg']).catch(()=>[]))
  }
  if(!match)return null
  const res=await lxExtras.getLyrics('getLyrics',match,username)
  return res?.lyrics?.value?{lyrics:{artist:artist||res.lyrics.artist,title:title||res.lyrics.title,value:res.lyrics.value}}:null
 }
 return {playlistJson,playlistSave,primePlaylist,primePlaylistCovers:(rows,username)=>lxStream.enabled?lxExtras.primePlaylistCovers(rows,username):Promise.resolve(0),playlistImage:lxExtras.getCoverByUrl,users,recordActivity,permissions,syncSubscriptions,refreshScripts:async()=>!!await editScripts(null),get display(){return display},handle,search,choose,binding,fallback,get lxMatch(){return matching()},lxDirect:lxRedirect.lookup,get publicRedirect(){return publicRedirect},adapterPublicId:adapter.publicTarget,
  get recommendations(){return recommendations},
  get lxStreamEnabled(){return lxStream.enabled},lxStreamPlay,runFallback:fills.tick,limitFallback:fills.onLimit,lxStreamWarm:row=>lxStream.warm(row),
  lxStreamWarmNext:lxStream.warmNext,
  lxCover:(row,username)=>lxStream.enabled?lxExtras.getCover(row,username):null,
  lxCoverForId,
  stopMonitor:lxStream.monitor?.stop,
  runScheduledSync,runMaintenance:()=>Promise.all([jobs.execute('charts',true),jobs.execute('pool',true)]),
  poolStatus,refreshPool:()=>jobs.execute('pool'),discoveryPool:()=>pool,findPoolTrack:id=>poolIndex.get(id),
  lxCharts:loadCharts,
  lxCachedCharts:()=>lxCharts.cachedCharts(display.enabledCharts),
  lxRefreshStaleCharts,
  refreshCharts:()=>loadCharts({force:true}),
  lxChart:getChart,
  lxFindTrack:id=>lxCharts.findTrack(id),
  lxSearchArtist,
  lxArtistInfo,
  lxLyrics:(action,row,username)=>lxStream.enabled?lxExtras.getLyrics(action,row,username):null,
  lxLyricsByMeta,
  recordPlayed,
  serviceTracks:()=>service.tracks().concat(adapter.tracks()),matchService,
  streamService:(request,id)=>adapter.stream(request,id)??service.stream(request,id),adapterRequest:adapter.request,
  stream:(request,id)=>library.stream(request,id)}
}
