import {validMaintenance} from '../../src/shared/maintenance.js'
import {validRecommendations} from '../../src/shared/recommendations.js'
import {setTimeout as wait} from 'node:timers/promises'

export async function verifyHealth(config,scope,fetchImpl=fetch,sleep=wait,onRetry=()=>{}){
 // A Worker deployment can reach different edges at different times.
 // Repeat the entire check so a mixed set of versions never counts as a pass.
 const delays=scope.cloud&&!scope.legacy?[2000,4000,8000,12000,16000,20000]:[1000,2000]
 for(let attempt=0;;attempt++){
  try{return await checkHealth(config,scope,fetchImpl)}
  catch(error){
   if(attempt>=delays.length)throw error
   onRetry(error.message,delays[attempt])
   await sleep(delays[attempt])
  }
 }
}

function serviceOrigin(value){
 const url=URL.parse(value)
 const local=url?.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)
 if(!url||(!local&&url.protocol!=='https:')||url.username||url.password||url.search||url.hash||
    !['/','/settings'].includes(url.pathname))throw Error('发布检查仅接受 HTTPS 或本机回环地址')
 return url.origin
}

export async function checkHealth({nodeUrl,cloudUrl,settingsUrl,password,cloudPassword=password,nodeFunction,cloudFunction},{node,cloud,legacy=false},fetchImpl=fetch){
 const local=serviceOrigin(nodeUrl)
 const remote=cloud&&serviceOrigin(cloudUrl)
 const paired=cloud&&serviceOrigin(settingsUrl)
 if(!password||(cloud&&!cloudPassword))throw Error('缺少发布检查的登录凭据')

 // Never forward a password on redirect or include upstream error text in release logs.
 async function request(label,url,options,validate){
  let res
  try{
   res=await fetchImpl(url,{...options,redirect:'error',signal:AbortSignal.timeout(15000)})
   if(res.ok){
    const result=await validate(res)
    if(result)return result
   }else await res.body?.cancel()
  }catch{}
  throw Error(label+' 检查失败'+(res?' (HTTP '+res.status+')':'，请求失败或超时'))
 }
 async function page(label,origin,headers={}){
  return request(label+' /settings',origin+'/settings',{headers},async res=>{
   const html=await res.text()
   return html.includes('LX-MusicGate')&&(legacy||html.includes('id="dashboard"')&&html.includes('id="tasks"')&&html.includes('id="system"')&&html.includes('id="audit"'))&&html
  })
 }
 function api(label,origin,p,action,validate,from){
  const headers={'content-type':'application/json'}
  if(from)headers.origin=from
  const body=JSON.stringify({u:'lx',p,action})
  return request(label+' '+action,origin+'/api/sources',{method:'POST',headers,body},async res=>{
   if(from&&res.headers.get('access-control-allow-origin')!==from)return false
   const data=await res.json()
   return data?.ok===true&&validate(data)
  })
 }
 async function music(label,origin,p){
  await page(label,origin)
  const body=new URLSearchParams({u:'lx',p,f:'json',v:'1.16.1',c:'lx-release'})
  await request(label+' ping',origin+'/rest/ping.view',{method:'POST',body},
   async res=>(await res.json())?.['subsonic-response']?.status==='ok')
  await api(label,origin,p,'read',data=>data.admin===true)
  if(legacy)return
  if(label==='Node'?nodeFunction:cloudFunction)await api(label,origin,p,'probeFunctionGraph',data=>data.available===true)
  await api(label,origin,p,'dashboard',data=>data.dashboard?.hourly?.length===24&&data.dashboard?.trend?.days?.length===90)
  for(const [action,key] of Object.entries({listUsers:'users',listTasks:'tasks',listScripts:'scripts',listSubscriptions:'subscriptions',listAudit:'entries'})){
   await api(label,origin,p,action,data=>Array.isArray(data[key]))
  }
  await api(label,origin,p,'getRecommendationSettings',data=>validRecommendations(data.settings))
  await api(label,origin,p,'getMaintenanceSettings',data=>validMaintenance(data.settings))
 }
 if(node)await music('Node',local,password)
 if(cloud){
  await music('Cloud',remote,cloudPassword)
  const html=await page('配对',paired,{authorization:'Basic '+Buffer.from('lx:'+password).toString('base64')})
  const grant=html.match(/window\.SETTINGS_AUTH=\{"u":"lx","p":"(panel2\.\d{13}\.[a-f0-9]{64})"\}/)?.[1]
  if(!grant)throw Error('配对页面未签发凭据')
  await api('配对',local,grant,'read',data=>data.admin===true,paired)
 }
}
