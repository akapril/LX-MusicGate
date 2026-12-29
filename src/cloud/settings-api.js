import {subscriptionActions,subscriptionRequest,subscribed} from '../providers/subscriptions.js'
import {cloudSubscriptions} from './subscriptions.js'
import {accountBackup,backupActions} from '../shared/account-backup.js'
import {cloudBackup} from './account-backup.js'
import {cloudDashboard} from './admin-dashboard.js'
import {parseNeteaseInput} from '../providers/netease-core.js'
import {importCloudPlaylist} from './netease-import.js'
import {displaySettings,validDisplay} from '../settings/display-settings.js'
import {probeTrack,failure} from '../shared/diagnostics.js'
import {scriptList,enabledScripts,metadata,scriptActions,updateScripts,checkSource,importAddress,readSource} from '../lx/lx-scripts.js'
import {describeWasmLX,resolveWasmLX,isSafePublicHttpUrl,getHostCircuit,resetHostCircuit} from './cloud-lx-wasm.js'
import {searchProvider,searchAll,clearSearchCache} from './search.js'
import {privateHeaders,parseUsers,safeEq} from './auth.js'
import {clearTrackCache,trackCacheSize} from './track-store.js'
import {clearCoverCache} from './extras.js'
import {preferences,poolStatus,refreshPool,refreshChartsInD1,hasFreshCharts,clearChartCache} from './discovery.js'
import {history,playback,sourceHealth,getActiveScript,ensureCircuitHydrated,checkAudio,clearPlaybackCache,playbackCacheStats} from './playback.js'

async function importCloudScript(value){
 if(!isSafePublicHttpUrl(value))throw Error('无效地址')
 const response=await fetch(importAddress(value),{redirect:'manual',signal:AbortSignal.timeout(10000)})
 try{return await readSource(response.body,response.status,response.headers.get('content-length'))}
 finally{if(response.body&&!response.body.locked)await response.body.cancel().catch(()=>{})}
}

export async function handleApi(req,env){
 if(req.method!=='POST')return Response.json({ok:false,message:'Method not allowed'},{status:405})
 const users=parseUsers(env)
 let data
 try{data=await req.json()}catch{return Response.json({ok:false,message:'Invalid JSON'},{status:400})}
 const {u,p}=data||{}
 if(typeof u!=='string'||typeof p!=='string'||!users[u]||!safeEq(p,users[u]))return Response.json({ok:false,message:'账号或密码错误'},{status:401})
 const db=env.DB
 const admin=u==='lx'
 if(subscriptionActions.includes(data.action)){
  const service=await cloudSubscriptions(db,u).catch(()=>null)
  const {body,status}=await subscriptionRequest(data,service)
  return Response.json(body,{status,headers:privateHeaders})
 }
 if(backupActions.includes(data.action)){
  const {body,status}=await accountBackup(data,u,cloudBackup(env,u))
  return Response.json(body,{status,headers:privateHeaders})
 }
 if(data.action==='read'){
  const display=await preferences(env)
  if(!admin)return Response.json({ok:true,user:u,admin,display,scripts:[]},{headers:privateHeaders})
  const cfg=await getActiveScript(db,true)
  const {results}=await db.prepare('SELECT id FROM charts').all()
  return Response.json({ok:true,dashboard:true,pool:await poolStatus(db),user:u,admin,display,chartCount:results.filter(c=>display.enabledCharts.includes(c.id)).length,scripts:metadata(scriptList(cfg)),config:cfg?{name:cfg.name,version:cfg.version,quality:cfg.quality,streamMode:cfg.streamMode,profile:cfg.profile,script:cfg.script}:null},{headers:privateHeaders})
 }
 if(data.action==='importNetease'){
  const parsed=parseNeteaseInput(data.input,'playlist')
  if(parsed?.type!=='playlist')return Response.json({ok:false,message:'请输入有效网易云歌单链接或 ID'},{status:400})
  try{
   const {store}=await cloudSubscriptions(db,u)
   if(await store.has(parsed.id))return Response.json({ok:false,message:subscribed},{status:409,headers:privateHeaders})
   const result=await importCloudPlaylist(db,u,parsed.id,data.next)
   return Response.json(result,{status:result.ok?200:400,headers:privateHeaders})
  }catch{return Response.json({ok:false,message:'导入网易云歌单失败，请确认歌单已公开并重新导入。'},{status:502})}
 }
 if(!admin)return Response.json({ok:false,message:'需要管理员权限'},{status:403})
 if(data.action==='dashboard'){
  const dashboard=await cloudDashboard(db,Object.keys(users))
  return Response.json({ok:true,dashboard},{headers:privateHeaders})
 }
 if(data.action==='listUsers'){
  const {results}=await db.prepare('SELECT username,COUNT(*) AS n FROM user_playlists GROUP BY username').all()
  const counts=new Map(results.map(r=>[r.username,r.n]))
  return Response.json({ok:true,users:Object.keys(users).map(username=>({username,primary:username==='lx',playlists:counts.get(username)||0}))},{headers:privateHeaders})
 }
 if(data.action==='setDisplaySettings'){
  if(!validDisplay(data.display))return Response.json({ok:false,message:'显示设置无效'},{status:400})
  const display=displaySettings(data.display)
  await db.prepare("INSERT OR REPLACE INTO lx_scripts(id,script,updatedAt) VALUES('preferences',?,?)")
   .bind(JSON.stringify(display),new Date().toISOString()).run()
  return Response.json({ok:true,display})
 }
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
  return Response.json({ok:true,circuit:getHostCircuit(),logs:history.read(),cache,playback:playback.snapshot(),health},{headers:privateHeaders})
 }
 if(data.action==='poolStatus')return Response.json({ok:true,...await poolStatus(db)})
 if(data.action==='refreshPool'){
  return Response.json(await refreshPool(db))
 }
 if(data.action==='listScripts')return Response.json({ok:true,scripts:metadata(scriptList(await getActiveScript(db,true)))})
 if(scriptActions.includes(data.action)){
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
   sourceHealth.reset()
   return Response.json({ok:true,scripts:metadata(scripts),script:primary?.script||'',profile:primary?.profile||null,message:'脚本列表已保存到 D1。'})
  }catch{
   return Response.json({ok:false,message:'保存失败，请检查脚本、公开直链或列表状态。'},{status:400})
  }
 }
 if(data.action==='refreshCharts'){
  const n=await refreshChartsInD1(env)
  clearChartCache()
  return Response.json({ok:true,count:n,message:'已刷新 '+n+' 张榜单写入 D1。'})
 }
 if(data.action==='probe'){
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
 return Response.json({ok:false,message:'Unknown action'},{status:400})
}
