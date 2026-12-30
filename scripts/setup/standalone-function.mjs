import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {lstatSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {invocationBody} from '../../src/shared/functiongraph-invoke.js'
import {signature} from '../../src/shared/functiongraph-protocol.js'

const hash=data=>createHash('sha512').update(data).digest('hex')
const privateFile={flag:'wx',mode:0o600}
const namePattern=/^lx-music-[0-9a-f]{12}$/
const projectPattern=/^[a-z0-9]{32}$/
function readState(file){
 const stat=lstatSync(file,{throwIfNoEntry:false})
 if(!stat)return
 if(!stat.isFile()||stat.nlink!==1||stat.mode&0o077)throw Error('请核对独立函数配置文件权限')
 const state=JSON.parse(readFileSync(file,'utf8'))
 if(!namePattern.test(state.name)||!projectPattern.test(state.project)||!/^[0-9a-f]{64}$/.test(state.key))
  throw Error('独立函数配置文件无效')
 return state
}
function hasCredentials(value,encrypted){
 if(!value)return !encrypted
 if(typeof value==='string'){
  try{value=JSON.parse(value)}catch{return false}
 }
 return value!==null&&['MUSIC_PASS','LX_FG_KEY'].every(key=>Object.hasOwn(value,key)===encrypted)
}

export async function provisionStandalone({root,dir,pass,run,region='cn-east-3'}){
 if(!lstatSync(dir).isDirectory()||!pass||!/^[a-z]{2}-[a-z0-9-]{1,32}$/.test(region))throw Error('独立函数配置目录、区域或密码无效')
 const file=join(dir,'function.json')
 let state=readState(file)
 if(state&&(state.region!==region||state.proof!==signature(state.key,'login',pass)))throw Error('独立函数区域或密码与原配置不一致')
 const save=()=>{
  const temp=file+'.'+randomUUID()
  writeFileSync(temp,JSON.stringify(state),privateFile)
  renameSync(temp,file)
 }
 const tmp=mkdtempSync(join(tmpdir(),'lx-standalone-'))
 async function api(op,args=[],input){
  const service=op==='KeystoneListProjects'?'IAM':'FunctionGraph'
  const params=[service,op,'--cli-region='+region,'--cli-output=json','--cli-read-timeout=60',...args]
  if(input){
   const path=join(tmp,randomUUID()+'.json')
   writeFileSync(path,JSON.stringify(input),privateFile)
   params.push('--cli-jsonInput='+path)
  }
  try{
   const out=await run('hcloud',params)
   const reply=JSON.parse(out.slice(out.indexOf('{'),out.lastIndexOf('}')+1))
   if(!reply.error&&(!reply.error_code||reply.error_code==='0'))return reply
  }catch{}
  throw Error('KooCLI '+op+' 失败，请检查权限或重试')
 }
 try{
  if(!state){
   const {projects}=await api('KeystoneListProjects',['--name='+region])
   const matches=projects?.filter(p=>p.name===region&&p.enabled!==false)
   if(matches?.length!==1||!projectPattern.test(matches[0].id))throw Error('无法确定华为云区域项目')
   const key=randomBytes(32).toString('hex')
   state={name:'lx-music-'+randomBytes(6).toString('hex'),region,project:matches[0].id,key,proof:signature(key,'login',pass)}
  }
  const {name,key,project}=state
  const urn='urn:fss:'+region+':'+project+':function:default:'+name+':latest'
  const path={project_id:project,function_urn:urn}
  const inspect=()=>api('ShowFunctionConfig',['--project_id='+project,'--function_urn='+urn])
  const check=async()=>{
   const time=String(Date.now()),body=JSON.stringify({v:1,op:'ping'})
   const result=await api('InvokeFunction',[],{path,header:{'X-CFF-Request-Version':'v1'},body:{
    httpMethod:'POST',isBase64Encoded:false,body,headers:{'X-LX-Time':time,'X-LX-Signature':signature(key,time,body)}
   }})
   let reply
   try{reply=invocationBody(result)}catch{}
   if(reply?.v!==1||reply.data!=='pong')throw Error('独立函数签名验证失败')
  }
  const validate=cfg=>{
   if(cfg.func_urn!==urn||cfg.handler!=='index.handler'||cfg.type!=='v2'||cfg.runtime!=='Node.js22.18'||
      cfg.memory_size!==512||cfg.timeout!==45||cfg.network_controller?.disable_public_network!==false||
      !hasCredentials(cfg.encrypted_user_data,true)||!hasCredentials(cfg.user_data,false))throw Error('独立函数配置不匹配')
  }
  const list=await api('ListFunctions',['--project_id='+project,'--package_name=default','--func_name='+name,'--maxitems=400'])
  if(!Array.isArray(list.functions)||list.functions.length>=400)throw Error('无法确认目标函数是否存在')
  const matches=list.functions.filter(f=>f.func_name===name)
  if(matches.length&&(!state.current&&!state.pending||matches.length>1||matches[0].func_urn?.replace(/:latest$/,'')!==urn.slice(0,-7)))
   throw Error('已有同名函数，未作修改')
  if(!matches.length&&state.current)throw Error('原独立函数不存在，已停止部署')

  const archive=join(tmp,'standalone.zip')
  await run(process.execPath,['scripts/pack-standalone.mjs',archive],{cwd:root})
  if((await run('unzip',['-Z1',archive])).trim()!=='index.js')throw Error('独立函数包内容无效')
  const bytes=readFileSync(archive)
  const next={digest:hash(bytes),code:hash(await run('unzip',['-p',archive,'index.js']))}
  const payload={code_type:'zip',code_filename:'standalone.zip',func_code:{file:bytes.toString('base64')}}
  if(!matches.length){
   // Record the package before writing so a lost CLI response is recoverable.
   state.pending=next
   save()
   await api('CreateFunction',[],{path:{project_id:project},body:{
    ...payload,func_name:name,package:'default',runtime:'Node.js22.18',handler:'index.handler',
    type:'v2',memory_size:512,timeout:45,enable_lts_log:false,network_controller:{disable_public_network:false},
    encrypted_user_data:JSON.stringify({LX_FG_KEY:key,MUSIC_PASS:pass})
   }})
  }
  let cfg=await inspect()
  validate(cfg)
  let live=[state.current,state.pending].find(v=>v&&v.digest===cfg.digest)
  if(!live)throw Error('云端代码已变化，未覆盖现有函数')
  // Never change capacity or code on the basis of the function name alone.
  if(matches.length)await check()
  if(!state.current&&cfg.strategy_config?.concurrency!==1){
   await api('UpdateFunctionMaxInstanceConfig',[],{path,body:{max_instance_num:1}})
   cfg=await inspect()
   validate(cfg)
  }
  if(cfg.strategy_config?.concurrency!==1||cfg.digest!==live.digest)throw Error('独立函数最大实例数或代码校验失败')
  if(live.code!==next.code){
   cfg=await inspect()
   validate(cfg)
   if(cfg.digest!==live.digest||cfg.strategy_config?.concurrency!==1)throw Error('部署期间代码或实例配置已经变化')
   state.current=live
   state.pending=next
   save()
   await api('UpdateFunctionCode',[],{path,body:payload})
   cfg=await inspect()
   validate(cfg)
   if(cfg.digest!==next.digest||cfg.strategy_config?.concurrency!==1)throw Error('更新后代码或实例数校验失败')
   live=next
  }
  if(!matches.length||live===next||!state.current)await check()
  state.current=live
  delete state.pending
  save()
  return {LX_FG_URN:urn,LX_FG_KEY:key}
 }finally{rmSync(tmp,{recursive:true,force:true})}
}
