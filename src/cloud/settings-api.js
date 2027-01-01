import {probeFunctionGraph} from '../shared/functiongraph.js'
import {audited} from '../shared/admin-audit.js'
import {functionGraph} from './functiongraph.js'
import {cloudAudit} from './admin-audit.js'
import {readRecommendations,validRecommendations} from '../shared/recommendations.js'
import {subscriptionActions,subscriptionRequest,subscribed} from '../providers/subscriptions.js'
import {likedSync} from './liked-sync.js'
import {cloudSubscriptions} from './subscriptions.js'
import {taskActions} from '../shared/maintenance.js'
import {cloudMaintenance} from './maintenance.js'
import {accountBackup,backupActions} from '../shared/account-backup.js'
import {cloudBackup} from './account-backup.js'
import {cloudDashboard} from './admin-dashboard.js'
import {searchPlaylistsBySource,importSearchedPlaylist} from '../providers/playlist-search.js'
import {parseNeteaseInput,searchNeteasePlaylists} from '../providers/netease-core.js'
import {importCloudPlaylist,readJson} from './netease-import.js'
import {displaySettings,validDisplay} from '../settings/display-settings.js'
import {probeTrack,failure} from '../shared/diagnostics.js'
import {probeScript} from '../lx/script-probe.js'
import {scriptList,enabledScripts,metadata,scriptActions,importAddress,readSource} from '../lx/lx-scripts.js'
import {changeCloudScripts} from './script-store.js'
import {describeWasmLX,resolveWasmLX,isSafePublicHttpUrl,getHostCircuit,resetHostCircuit} from './cloud-lx-wasm.js'
import {searchAll,clearSearchCache} from './search.js'
import {collect,readProviderText} from '../providers/provider-search.mjs'
import {platforms} from '../shared/lx-platforms.js'
import {privateHeaders,safeEq} from './auth.js'
import {activeUsers,accountIdentity,recordActivity,manageAccounts} from './accounts.js'
import {denied,restricted} from '../shared/permissions.js'
import {userActions} from '../shared/accounts.js'
import {clearTrackCache,trackCacheSize,saveSearchedPlaylist} from './track-store.js'
import {clearCoverCache} from './extras.js'
import {preferences,poolStatus,hasFreshCharts,clearChartCache} from './discovery.js'
import {history,playback,sourceHealth,getActiveScript,ensureCircuitHydrated,checkAudio,clearPlaybackCache,playbackCacheStats} from './playback.js'

// Normal search caches results and collapses errors into empty lists. Probe
// the same helper/direct route with a fixed public query and a fresh deadline.
async function probeSearch(source){
 const start=Date.now(),query='恋人',budget=source==='wy'||source==='mg'?1200:1800
 const ctl=new AbortController()
 const parse=text=>collect(source,text)
 const request=async(url,{headers,signal})=>{
  const res=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0',...headers},redirect:'manual',signal})
  if(res.status===408||res.status===504){
   await res.body?.cancel()
   throw Error('Timeout')
  }
  return res
 }
 const search=async()=>{
  const rows=await functionGraph()?.search(source,query,ctl.signal,budget,parse)
  if(rows)return rows
  ctl.signal.throwIfAborted()
  return parse(await readProviderText(source,query,request,ctl.signal))
 }
 let timer
 try{
  const timeout=new Promise((_,reject)=>{
   timer=setTimeout(()=>{ctl.abort();reject(Error('Timeout'))},budget)
  })
  const rows=await Promise.race([search(),timeout])
  return {source,rows,status:rows.length?'ok':'empty',ms:Date.now()-start}
 }catch(error){
  const status=failure(error)==='timeout'?'timeout':'restricted'
  return {source,rows:[],status,ms:Date.now()-start}
 }finally{clearTimeout(timer)}
}

async function importCloudScript(value){
 if(!isSafePublicHttpUrl(value))throw Error('无效地址')
 const response=await fetch(importAddress(value),{redirect:'manual',signal:AbortSignal.timeout(10000)})
 try{return await readSource(response.body,response.status,response.headers.get('content-length'))}
 finally{if(response.body&&!response.body.locked)await response.body.cancel().catch(()=>{})}
}

const tools={importer:importCloudScript,describe:describeWasmLX}
export async function refreshCloudScripts(db){
 return !!await changeCloudScripts(db,null,tools)
}

export async function handleApi(req,env,ctx){
 if(req.method!=='POST')return Response.json({ok:false,message:'Method not allowed'},{status:405})
 let data
 try{data=await req.json()}catch{return Response.json({ok:false,message:'Invalid JSON'},{status:400})}
 const {u,p}=data||{}
 let identity
 try{identity=await accountIdentity(env,u)}
 catch{return Response.json({ok:false,message:'账号服务暂时不可用'},{status:503,headers:privateHeaders})}
 const pass=identity?.pass
 if(typeof u!=='string'||typeof p!=='string'||!pass||!safeEq(p,pass))return Response.json({ok:false,message:'账号或密码错误'},{status:401})
 await recordActivity(env.DB,u,ctx)
 const send=(body,status=200)=>Response.json(body,{status,headers:privateHeaders})
 return audited(cloudAudit(env.DB),data,()=>dispatch(env,data,identity),send)
}

async function dispatch(env,data,identity){
 const db=env.DB,u=data.u
 const admin=u==='lx'
 const reason=denied(data,identity.permissions)
 if(reason)return Response.json({ok:false,message:reason},{status:403,headers:privateHeaders})
 if(data.action==='readLikedSync'||data.action==='saveLikedSync'){
  const save=data.action==='saveLikedSync'
  if(save&&typeof data.enabled!=='boolean')return Response.json({ok:false,message:'喜爱同步设置无效'},{status:400,headers:privateHeaders})
  try{
   const enabled=await likedSync(db,u,save?data.enabled:undefined)
   return Response.json({ok:true,enabled},{headers:privateHeaders})
  }catch{return Response.json({ok:false,message:'喜爱同步设置暂不可用'},{status:503,headers:privateHeaders})}
 }
 if(subscriptionActions.includes(data.action)){
  const service=await cloudSubscriptions(db,u).catch(()=>null)
  const sync=await cloudMaintenance(env).settings().then(s=>s.subscriptionSync,()=>false)
  const {body,status}=await subscriptionRequest(data,service,sync)
  return Response.json(body,{status,headers:privateHeaders})
 }
 if(backupActions.includes(data.action)){
  const {body,status}=await accountBackup(data,u,cloudBackup(env,u))
  return Response.json(body,{status,headers:privateHeaders})
 }
 if(data.action==='read'){
  const display=await preferences(env)
  if(!admin)return Response.json({ok:true,user:u,admin,display,scripts:[],...restricted(identity.permissions)},{headers:privateHeaders})
  const cfg=await getActiveScript(db,true)
  const {results}=await db.prepare('SELECT id FROM charts').all()
  return Response.json({ok:true,dashboard:true,pool:await poolStatus(db),user:u,admin,display,chartCount:results.filter(c=>display.enabledCharts.includes(c.id)).length,scripts:metadata(scriptList(cfg),sourceHealth.summary),config:cfg?{name:cfg.name,version:cfg.version,quality:cfg.quality,streamMode:cfg.streamMode,profile:cfg.profile,script:cfg.script}:null},{headers:privateHeaders})
 }
 if(data.action==='searchNeteasePlaylists'){
  try{
   const playlists=data.source===undefined?await searchNeteasePlaylists(data.query,readJson):
    await searchPlaylistsBySource(data.source,data.query,readJson)
   return Response.json({ok:true,playlists},{headers:privateHeaders})
  }catch(e){
   const invalid=e.code==='INVALID_QUERY'
   const message=invalid?'请输入 1 至 100 个字符的歌单关键词。':data.source&&data.source!=='wy'?'云端节点暂无法搜索该平台歌单。':'云端节点暂无法搜索网易云歌单，可改用链接/ID 导入或在本机端搜索。'
   return Response.json({ok:false,message},{status:invalid?400:502,headers:privateHeaders})
  }
 }
 if(data.action==='importNetease'){
  if(data.source!==undefined&&data.source!=='wy'){
   const fail=(message,status)=>Response.json({ok:false,message},{status,headers:privateHeaders})
   if(!['tx','kg'].includes(data.source))return fail('无效的歌单平台。',400)
   try{
    const save=(key,list)=>saveSearchedPlaylist(db,u,identity.revision,key,list)
    return Response.json(await importSearchedPlaylist(data.source,data.input,readJson,save),{headers:privateHeaders})
   }catch(e){
    if(e.code==='INVALID_PLAYLIST')return fail('无效的歌单 ID。',400)
    if(e.code==='IMPORT_DENIED')return fail('账号权限已变化，请重新登录。',403)
    return fail('导入失败，请确认歌单已公开。',502)
   }
  }
  const parsed=parseNeteaseInput(data.input,'playlist')
  if(parsed?.type!=='playlist')return Response.json({ok:false,message:'请输入有效网易云歌单链接或 ID'},{status:400})
  try{
   const {store}=await cloudSubscriptions(db,u)
   if(await store.has(parsed.id))return Response.json({ok:false,message:subscribed},{status:409,headers:privateHeaders})
   const result=await importCloudPlaylist(db,u,parsed.id,data.next,identity.revision)
   return Response.json(result,{status:result.ok?200:400,headers:privateHeaders})
  }catch{return Response.json({ok:false,message:'导入网易云歌单失败，请确认歌单已公开并重新导入。'},{status:502})}
 }
 if(!admin)return Response.json({ok:false,message:'需要管理员权限'},{status:403})
 if(data.action==='getRecommendationSettings'||data.action==='setRecommendationSettings'){
  try{
   let settings=data.settings
   if(data.action==='setRecommendationSettings'){
    if(!validRecommendations(settings))return Response.json({ok:false,message:'每日推荐设置无效'},{status:400,headers:privateHeaders})
    await db.prepare("INSERT OR REPLACE INTO lx_scripts(id,script,updatedAt) VALUES('recommendations',?,?)")
     .bind(JSON.stringify(settings),new Date().toISOString()).run()
   }else{
    const saved=await db.prepare("SELECT script FROM lx_scripts WHERE id='recommendations'").first()
    settings=readRecommendations(saved?.script)
   }
   return Response.json({ok:true,settings},{headers:privateHeaders})
  }catch{return Response.json({ok:false,message:'每日推荐设置暂不可用'},{status:503,headers:privateHeaders})}
 }
 if(data.action==='dashboard'){
  const dashboard=await cloudDashboard(db,await activeUsers(env))
  try{dashboard.taskErrors+=await cloudMaintenance(env).errors()}catch{dashboard.tasksUnavailable=true}
  return Response.json({ok:true,dashboard},{headers:privateHeaders})
 }
 if(userActions.includes(data.action))return manageAccounts(env,data)
 if(data.action==='setDisplaySettings'){
  if(!validDisplay(data.display))return Response.json({ok:false,message:'显示设置无效'},{status:400})
  const display=displaySettings(data.display)
  await db.prepare("INSERT OR REPLACE INTO lx_scripts(id,script,updatedAt) VALUES('preferences',?,?)")
   .bind(JSON.stringify(display),new Date().toISOString()).run()
  return Response.json({ok:true,display})
 }
 if(data.action==='probeFunctionGraph')return Response.json(await probeFunctionGraph(functionGraph()),{headers:privateHeaders})
 if(data.action==='probeTrack')return Response.json(await probeTrack(data.query,searchAll,row=>checkAudio(db,row),history),{headers:privateHeaders})
 if(['diagnostics','resetCircuit','clearCache'].includes(data.action)){
  if(data.action==='resetCircuit'){
   await db.prepare("DELETE FROM track_cache WHERE key GLOB '__circuit__:*'").run()
   resetHostCircuit()
   sourceHealth.reset()
  }else await ensureCircuitHydrated(db)
  if(data.action==='clearCache'){
   await db.prepare("DELETE FROM track_cache WHERE key NOT GLOB '__circuit__:*'").run()
   clearPlaybackCache()
   clearTrackCache()
   clearSearchCache()
   clearCoverCache()
   clearChartCache()
  }
  const cache={...playbackCacheStats(),memTracks:trackCacheSize(),chartsCache:hasFreshCharts()}
  const health=sourceHealth.snapshot(enabledScripts(await getActiveScript(db)))
  return Response.json({ok:true,circuit:getHostCircuit(),logs:history.read(),cache,playback:playback.snapshot(),health,
   functionGraph:functionGraph()?.stats()},{headers:privateHeaders})
 }
 if(taskActions.includes(data.action)){
  const {body,status}=await cloudMaintenance(env).request(data)
  return Response.json(body,{status,headers:privateHeaders})
 }
 if(data.action==='poolStatus')return Response.json({ok:true,...await poolStatus(db)})
 if(data.action==='refreshPool'){
  return Response.json(await cloudMaintenance(env).execute('pool'))
 }
 if(data.action==='listScripts')return Response.json({ok:true,scripts:metadata(scriptList(await getActiveScript(db,true)),sourceHealth.summary)},{headers:privateHeaders})
 if(data.action==='probeScript'){
  const scripts=scriptList(await getActiveScript(db,true))
  const result=await probeScript(scripts,data,searchAll,({script},row,quality,signal)=>
   resolveWasmLX(script,row,{quality,signal,maxRequests:12,timeoutMs:2500}))
  return Response.json(result,{status:result.ok?200:400,headers:privateHeaders})
 }
 if(scriptActions.includes(data.action)){
  try{
   const {scripts,preview}=await changeCloudScripts(db,data,tools)
   if(preview)return Response.json({ok:true,...preview},{headers:privateHeaders})
   const primary=scripts.find(s=>s.enabled)
   return Response.json({ok:true,scripts:metadata(scripts,sourceHealth.summary),script:primary?.script||'',profile:primary?.profile||null,message:'脚本列表已保存到 D1。'},{headers:privateHeaders})
  }catch{
   return Response.json({ok:false,message:'保存失败，请检查脚本、公开直链或列表状态。'},{status:400})
  }
 }
 if(data.action==='refreshCharts'){
  return Response.json(await cloudMaintenance(env).execute('charts'))
 }
 if(data.action==='probe'){
  const t0=Date.now()
  const results=await Promise.all(Object.keys(platforms).map(probeSearch))
  const searchMs=Date.now()-t0
  const searchHealth=Object.fromEntries(results.map(({source,status,ms})=>[source,{status,ms}]))
  const searchCounts=Object.fromEntries(results.map(({source,rows})=>[source,rows.length]))
  const kw=results.find(r=>r.source==='kw').rows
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
  return Response.json({ok:true,searchMs,searchCounts,searchHealth,wasmInit,firstResolve,secondResolve},{headers:privateHeaders})
 }
 return Response.json({ok:false,message:'Unknown action'},{status:400})
}
