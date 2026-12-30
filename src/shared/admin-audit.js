import {validName} from './accounts.js'

// Project onto a fixed set of fields. Request bodies can contain passwords,
// script text, signed URLs and private subscription IDs.
const accounts={addUser:'新增账号',resetUserPassword:'重置密码',deleteUser:'删除账号',setUserEnabled:'调整账号状态',setUserPermissions:'修改账号权限'}
export const operationNames={
 ...accounts,save:'保存音源配置',addScript:'新增音源',saveScript:'保存音源',toggleScript:'切换音源状态',
 moveScript:'调整音源顺序',deleteScript:'删除音源',applyScriptUpdate:'更新音源',rollbackScript:'回退音源',
 setScriptAutoUpdate:'调整自动更新',setLXStream:'调整在线点播',setLXMatch:'调整在线匹配',
 setLXRedirect:'调整音源直连',setPublicRedirect:'调整公版直连',
 connectLibrary:'连接文件库',disconnectLibrary:'断开文件库',connectAdapter:'连接适配器',
 disconnectAdapter:'断开适配器',connectService:'连接授权服务',disconnectService:'断开授权服务',
 refreshService:'刷新授权服务',runTask:'执行任务',pauseTask:'暂停任务',resumeTask:'恢复任务',
 refreshCharts:'刷新榜单',refreshPool:'刷新发现池',clearCache:'清除缓存',resetCircuit:'重置熔断',
 restoreBackup:'恢复备份',setDisplaySettings:'保存显示设置',setRecommendationSettings:'保存推荐设置',
 setMaintenanceSettings:'保存维护设置'
}
export const auditLimit=200
function target({action,username,id}){
 if(Object.hasOwn(accounts,action)&&validName(username))return username
 if(['runTask','pauseTask','resumeTask'].includes(action)&&['charts','pool'].includes(id))return id
 return ''
}
export async function audited(store,data,run,send){
 if(data.u!=='lx')return run()
 const {action}=data
 if(action==='listAudit'){
  try{return send({ok:true,entries:await store.read()})}
  catch{return send({ok:false,message:'暂时无法读取操作日志。'},503)}
 }
 if(typeof action!=='string'||!Object.hasOwn(operationNames,action))return run()
 let response
 try{
  response=await run()
  return response
 }finally{
  try{
   let success=!!response?.ok
   if(success&&['runTask','refreshPool','refreshCharts'].includes(action)){
    const body=await response.clone().json()
    success=body.ok===true&&body.tasks?.find(row=>row.id===data.id)?.status!=='error'
   }
   await store.append({at:new Date().toISOString(),actor:'lx',action,target:target(data),success})
  }catch{console.warn('Admin audit write failed')}
 }
}
