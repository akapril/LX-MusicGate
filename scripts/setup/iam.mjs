import {randomBytes,randomUUID} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync,renameSync,lstatSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {join} from 'node:path'
import {createInvocation} from '../../src/shared/functiongraph-invoke.js'
import {validKey} from '../../src/shared/functiongraph-protocol.js'

function read(file){
 const st=lstatSync(file)
 if(!st.isFile()||process.platform!=='win32'&&(st.mode&0o077))throw Error('请检查部署凭据的文件权限')
 return JSON.parse(readFileSync(file,'utf8'))
}
function save(file,data){
 const temp=file+'.'+randomUUID()
 writeFileSync(temp,JSON.stringify(data),{flag:'wx',mode:0o600})
 renameSync(temp,file)
}

// Persist the opaque identifiers returned by IAM. Never adopt an existing identity by name.
export async function setupCaller({dir,config,target,run}){
 const {LX_FG_URN:urn,LX_FG_KEY:key}=config
 const match=/^urn:fss:([a-z]{2}-[a-z0-9-]+):([a-z0-9]{32}):function:([\w-]+):([\w-]+):latest$/.exec(urn)
 if(!match||!validKey(key)||!['node','cloud','docker'].includes(target))throw Error('函数或调用端无效')
 const [,region,project,group,name]=match
 async function iam(op,params){
  const args=Object.entries(params).map(([k,v])=>'--'+k+'='+v)
  const out=await run('hcloud',['IAM',op,'--cli-region='+region,'--cli-output=json',...args])
  if(!out.trim()&&op==='AttachUserPolicyV5')return
  let data
  try{data=JSON.parse(out.slice(out.indexOf('{'),out.lastIndexOf('}')+1))}catch{throw Error('IAM '+op+' 未返回有效结果')}
  if(data.error_code||data.error)throw Error('IAM '+op+' 失败')
  return data
 }
 const stateFile=join(dir,'iam.json'),file=join(dir,target+'.fg.json')
 const state=existsSync(stateFile)?read(stateFile):{urn,label:'lxmg-'+randomBytes(6).toString('hex'),users:{}}
 if(urn!==state.urn)throw Error('已绑定其他函数，请先核对 IAM 设置')
 if(existsSync(file)){
  const data=read(file)
  if(!state.users[target]?.attached||data.LX_FG_URN!==urn||data.LX_FG_KEY!==key||!createInvocation(data))throw Error('已存调用凭据与函数不匹配')
  return data
 }
 const {project:info}=await iam('KeystoneShowProject',{project_id:project})
 if(info?.id!==project||!/^[a-z0-9]{32}$/.test(info.domain_id))throw Error('无法确认函数所属账号')
 const doc={Version:'5.0',Statement:[{Effect:'Allow',Action:['functiongraph:function:invokeSync'],
  Resource:['functiongraph:'+region+':'+info.domain_id+':function:'+group+'/'+name]}]}
 if(!state.policy){
  const {policy}=await iam('CreatePolicyV5',{policy_name:state.label+'-invoke',policy_document:JSON.stringify(doc)})
  if(!policy?.policy_id)throw Error('未取得 IAM 策略 ID')
  state.policy=policy.policy_id
  save(stateFile,state)
 }
 const policy_id=state.policy
 const {policy}=await iam('GetPolicyV5',{policy_id})
 if(policy?.policy_id!==policy_id||!policy.default_version_id)throw Error('无法确认 IAM 策略')
 const {policy_version:v}=await iam('GetPolicyVersionV5',{policy_id,version_id:policy.default_version_id})
 if(!v?.is_default||!isDeepStrictEqual(JSON.parse(v.document),doc))throw Error('IAM 策略范围不符')
 if(!state.users[target]){
  const username=state.label+'-'+target
  const {user}=await iam('CreateUserV5',{name:username,enabled:true})
  if(user?.user_name!==username||!user.user_id)throw Error('无法确认专用 IAM 用户')
  state.users[target]={id:user.user_id}
  save(stateFile,state)
 }
 const infoUser=state.users[target],user_id=infoUser.id
 if(!infoUser.attached){
  await iam('AttachUserPolicyV5',{policy_id,user_id})
  infoUser.attached=true
  save(stateFile,state)
 }
 if(infoUser.keyRequested)throw Error('专用密钥已申请过，请先核对 IAM 记录和本机文件')
 infoUser.keyRequested=true
 save(stateFile,state)
 const {access_key:ak}=await iam('CreateAccessKeyV5',{user_id})
 const data={LX_FG_URN:urn,LX_FG_KEY:key,LX_FG_AK:ak?.access_key_id,LX_FG_SK:ak?.secret_access_key}
 if(ak?.user_id!==user_id||!createInvocation(data))throw Error('IAM 密钥返回异常')
 save(file,data)
 return data
}
