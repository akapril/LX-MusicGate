import {createHash,randomBytes} from 'node:crypto'
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join} from 'node:path'
import {invocationBody} from '../../src/shared/functiongraph-invoke.js'
import {signature} from '../../src/shared/functiongraph-protocol.js'

const digest=data=>createHash('sha512').update(data).digest('hex')
const privateFile={flag:'wx',mode:0o600}
const stat=path=>lstatSync(path,{throwIfNoEntry:false})

function readCredentials(file){
 if(stat(dirname(file))?.isSymbolicLink())throw Error('函数配置目录不能是符号链接')
 const info=stat(file)
 if(!info)return
 if(!info.isFile()||info.nlink!==1||(info.mode&0o077))throw Error('函数配置须为权限 0600 的独立文件')
 const match=/^LX_FG_URN=([^\s]+)\r?\nLX_FG_KEY=([0-9a-fA-F]{64})\r?\n?$/.exec(readFileSync(file,'utf8'))
 if(!match)throw Error('函数配置格式错误，请核对 LX_FG_URN 和 LX_FG_KEY')
 return {LX_FG_URN:match[1],LX_FG_KEY:match[2]}
}

function hasKey(data){
 if(typeof data==='string'){
  try{data=JSON.parse(data)}catch{return false}
 }
 return data!=null&&Object.hasOwn(data,'LX_FG_KEY')
}

// ZIP timestamps vary. Retain the exact upload and compare its single entry
// with a fresh build before reusing it. Never replace a live dist/ artifact.
async function bundle(root,run,dir,cache,expected){
 const target=join(dir,'functiongraph.zip')
 await run(process.execPath,['scripts/pack-functiongraph.mjs',target])
 const fresh=readFileSync(target)
 if(expected===digest(fresh)||(!expected&&!stat(cache)))return fresh
 const code=await run('unzip',['-p',target,'index.js'])
 for(const path of [cache,join(root,'dist','functiongraph.zip')]){
  if(!stat(path)?.isFile())continue
  const data=readFileSync(path)
  if(expected&&digest(data)!==expected)continue
  if((await run('unzip',['-Z1',path])).trim()==='index.js'&&await run('unzip',['-p',path,'index.js'])===code)return data
 }
 throw Error('函数 ZIP 校验失败，请核对版本和缓存，未覆盖云端代码')
}

export async function setupFunctionGraph({root,run,region='cn-east-3',name='lx-node22',file,project}){
 if(!isAbsolute(file)||!/^([a-z]{2})-[a-z0-9-]{1,32}$/.test(region)||!/^[a-zA-Z][a-zA-Z0-9_-]{1,59}$/.test(name)){
  throw Error('函数配置路径、区域或名称无效')
 }
 const saved=readCredentials(file)
 const dir=mkdtempSync(join(tmpdir(),'lx-fg-'))
 async function api(action,args=[],input){
  const service=action==='KeystoneListProjects'?'IAM':'FunctionGraph'
  const params=[service,action,'--cli-region='+region,'--cli-output=json','--cli-read-timeout=30',...args]
  if(input){
   const path=join(dir,action+'.json')
   writeFileSync(path,JSON.stringify(input),privateFile)
   params.push('--cli-jsonInput='+path)
  }
  // Never propagate CLI output, including error bodies and echoed secrets.
  try{
   const out=await run('hcloud',params)
   const reply=JSON.parse(out.slice(out.indexOf('{'),out.lastIndexOf('}')+1))
   if(!reply.error&&(!reply.error_code||reply.error_code==='0'))return reply
  }catch{}
  throw Error('KooCLI '+action+' 失败，请核对登录、区域和权限后重试')
 }
 try{
  project??=saved?.LX_FG_URN.split(':')[3]
  if(!project){
   const result=await api('KeystoneListProjects',['--name='+region])
   const matches=result.projects?.filter(p=>p.name===region&&p.enabled!==false)
   if(matches?.length===1)project=matches[0].id
  }
  if(!/^[a-zA-Z0-9]{32}$/.test(project))throw Error('未定位到唯一的华为云区域项目')
  const urn='urn:fss:'+region+':'+project+':function:default:'+name+':latest'
  if(saved&&saved.LX_FG_URN!==urn)throw Error('本机函数配置与目标区域、项目或名称不匹配')
  const path={project_id:project,function_urn:urn}
  const list=await api('ListFunctions',['--project_id='+project,'--package_name=default','--func_name='+name,'--maxitems=400'])
  if(!Array.isArray(list.functions)||list.functions.length>=400)throw Error('无法确认目标函数是否已存在')
  const matches=list.functions.filter(f=>f.func_name===name)
  if(matches.length&&(!saved||matches.length>1||matches[0].func_urn?.replace(/:latest$/,'')!==urn.slice(0,-7))){
   throw Error('已存在同名函数，缺少匹配的本机凭据，未作更改')
  }
  const inspect=()=>api('ShowFunctionConfig',['--project_id='+project,'--function_urn='+urn])
  let cfg=matches.length?await inspect():null
  const cache=file+'.zip'
  const data=await bundle(root,run,dir,cache,cfg?.digest)
  const key=saved?.LX_FG_KEY??randomBytes(32).toString('hex')
  if(!cfg){
   // A create timeout may still mean success. Save the key before sending
   // the request so the next run can authenticate the existing function.
   mkdirSync(dirname(file),{recursive:true,mode:0o700})
   if(!saved)writeFileSync(file,'LX_FG_URN='+urn+'\nLX_FG_KEY='+key+'\n',privateFile)
   if(!stat(cache))writeFileSync(cache,data,privateFile)
   await api('CreateFunction',[],{path:{project_id:project},body:{
    func_name:name,package:'default',runtime:'Node.js22.18',handler:'index.handler',
    type:'v2',memory_size:128,timeout:10,enable_lts_log:false,network_controller:{disable_public_network:false},
    code_type:'zip',func_code:{file:data.toString('base64')},encrypted_user_data:JSON.stringify({LX_FG_KEY:key})
   }})
   cfg=await inspect()
  }
  if(cfg.digest!==digest(data))throw Error('云端 ZIP 校验失败，请核对函数代码')
  if(cfg.func_urn!==urn||cfg.handler!=='index.handler'||cfg.type!=='v2'||cfg.runtime!=='Node.js22.18'||
     cfg.memory_size!==128||cfg.timeout!==10||cfg.network_controller?.disable_public_network!==false||
     !hasKey(cfg.encrypted_user_data)||hasKey(cfg.user_data))throw Error('云端函数配置与部署要求不符')
  const time=String(Date.now()),body=JSON.stringify({v:1,op:'ping'})
  const result=await api('InvokeFunction',[],{path,header:{'X-CFF-Request-Version':'v1'},body:{
   httpMethod:'POST',isBase64Encoded:false,body,headers:{'X-LX-Time':time,'X-LX-Signature':signature(key,time,body)}
  }})
  let reply
  try{reply=invocationBody(result)}catch{}
  if(reply?.v!==1||reply.data!=='pong')throw Error('函数签名验证失败，请核对本机密钥和服务时间')
  return {LX_FG_URN:urn,LX_FG_KEY:key}
 }finally{rmSync(dir,{recursive:true,force:true})}
}
