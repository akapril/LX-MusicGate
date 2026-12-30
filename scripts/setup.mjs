import {existsSync,lstatSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve,delimiter} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'
import {setupPassword,makeRunner,writeLogin,probe} from './setup/common.mjs'
import {setupCaller} from './setup/iam.mjs'
import {setupFunctionGraph} from './setup/functiongraph.mjs'
import {provisionStandalone} from './setup/standalone-function.mjs'
import {deployEdge} from './setup/standalone-edge.mjs'
import {setupCloud} from './setup/cloud.mjs'
import {setupNode,setupDocker,stopNode,stopDocker} from './setup/local.mjs'
import {createFunctionGraph} from '../src/shared/functiongraph.js'

function privateDir(path){
 mkdirSync(path,{recursive:true,mode:0o700})
 const stat=lstatSync(path)
 if(!stat.isDirectory()||process.platform!=='win32'&&(stat.mode&0o022))throw Error('部署目录不安全，请检查 .release 权限')
}
function json(file){
 try{
  if(lstatSync(file).isFile())return JSON.parse(readFileSync(file,'utf8'))
 }catch{}
 throw Error('本机部署配置读取失败，请核对文件和权限')
}
async function checkCaller(fg){
 const helper=createFunctionGraph(fg)
 if(!helper)throw Error('辅助节点凭据不完整')
 for(const delay of [0,2000,5000,10000,15000,25000]){
  if(delay)await sleep(delay)
  if(await helper.ping(true)==='pong')return
 }
 throw Error('专用身份暂时无法调用函数，请稍后重试同一命令')
}

export async function setup(args,root=process.cwd(),env=process.env){
 const [mode,option,...extra]=args
 const installers={node:setupNode,docker:setupDocker,cloud:setupCloud}
 const targets=mode==='all'?['node','cloud']:Object.hasOwn(installers,mode)?[mode]:[]
 const stop=mode==='stop-node'||mode==='stop-docker'
 const standalone=mode==='functiongraph'
 if(extra.length||env.npm_config_dry_run||env.npm_config_check||
   !targets.length&&mode!=='huawei'&&!stop&&!standalone||option&&(!targets.length||option!=='--with-huawei')){
  throw Error('用法：npm run setup -- node|docker|cloud|functiongraph|huawei|all [--with-huawei]')
 }
 const useFG=mode==='all'||mode==='huawei'||!!option
 const store=join(root,'.release'),dir=join(store,'setup')
 const releaseFile=join(root,'release.local.json')
 const managed=existsSync(releaseFile)&&targets.length>0
 const run=makeRunner(root)
 privateDir(store)
 privateDir(dir)
 const lock=join(store,'setup.lock')
 if(existsSync(join(store,'lock'))||existsSync(join(store,'pending.json')))throw Error('存在进行中或待恢复的发布')
 writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600})
 try{
  if(stop)return await (mode==='stop-node'?stopNode:stopDocker)({root,run})
  if(managed&&mode==='docker')throw Error('已有托管服务，请使用独立目录运行 Docker')
  const settings=managed?json(releaseFile):{}
  if(!managed&&targets.includes('cloud')&&existsSync(join(root,'wrangler.cloud.jsonc'))&&!existsSync(join(dir,'cloud.json'))){
   throw Error('Cloudflare 已有手工配置，未覆盖。请按 docs/release.md 更新原服务')
  }
  const pass=targets.length||standalone?setupPassword(root,env):null
  if((mode!=='docker'||useFG)&&(!existsSync(join(root,'node_modules/esbuild'))||
    (standalone||targets.includes('cloud'))&&!existsSync(join(root,'node_modules/.bin/wrangler')))){
   console.log('安装项目依赖')
   await run('npm',['ci'])
  }
  if(standalone){
   const folder=join(dir,'standalone')
   privateDir(folder)
   console.log('部署 FunctionGraph 独立版 · 实例回收会清空临时数据')
   const config=await provisionStandalone({root,dir:folder,pass,run})
   console.log('验证独立函数的专用调用身份')
   const fg=await setupCaller({dir:folder,target:'cloud',config,run})
   await checkCaller(fg)
   console.log('部署独立 HTTPS 入口并验证登录')
   const {url}=await deployEdge({root,dir:folder,pass,fg,run,probe})
   console.log('服务器 '+url+' · 后台 '+url+'/settings · 用户名 lx')
   console.log('登录密码保存在 '+writeLogin(folder,[{url,pass}]))
   return
  }
  let config
  if(useFG){
   console.log('准备并校验华为云事件函数')
   const file=env.LX_SETUP_FUNCTION_FILE?resolve(root,env.LX_SETUP_FUNCTION_FILE):join(dir,'functiongraph.env')
   config=await setupFunctionGraph({root,run,file})
   console.log('华为云函数签名验证通过')
  }
  const entries=[]
  for(const target of targets){
   const saved=join(dir,target+'.fg.json')
   let fg={}
   if(config)fg=await setupCaller({dir,target,config,run})
   else if(existsSync(saved))fg=json(saved)
   if(fg.LX_FG_KEY){
    console.log('验证 '+target+' 专用调用身份')
    await checkCaller(fg)
   }
   const login=managed&&target==='cloud'&&env.CLOUD_MUSIC_PASS||pass
   if(managed)entries.push({url:settings[target+'Url'],pass:login})
   else{
    console.log('部署并验证 '+target)
    const {url}=await installers[target]({root,pass:login,fg,run,probe})
    entries.push({url,pass:login})
    writeLogin(dir,entries)
   }
  }
  if(managed){
   const child=spawnSync(process.execPath,['scripts/release.mjs',mode==='all'?'deploy':mode],{cwd:root,stdio:'inherit'})
   if(child.status!==0)throw Error('部署失败，请检查 .release/latest.log')
  }
  if(entries.length){
   for(const {url} of entries)console.log('服务器 '+url+' · 后台 '+url+'/settings · 用户名 lx')
   console.log('登录密码保存在 '+writeLogin(dir,entries))
  }
 }finally{unlinkSync(lock)}
}

export function standaloneProxy(config,env){
 if(!config.proxy)return {}
 const skip=[env.NO_PROXY,env.no_proxy,'localhost','127.0.0.1','::1','.myhuaweicloud.com'].filter(Boolean).join(',')
 return {NODE_USE_ENV_PROXY:'1',HTTP_PROXY:config.proxy,HTTPS_PROXY:config.proxy,NO_PROXY:skip,no_proxy:skip}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 process.umask(0o077)
 const file='release.local.json'
 const local=existsSync(file)?json(file):{}
 const runtime=local.nodeBin||process.execPath
 const proxy=process.argv[2]==='functiongraph'?standaloneProxy(local,process.env):{}
 if((runtime!==process.execPath||proxy.NODE_USE_ENV_PROXY)&&!process.env.LX_SETUP_CHILD){
  const env={...process.env,...proxy,LX_SETUP_CHILD:'1',PATH:dirname(runtime)+delimiter+process.env.PATH}
  const child=spawnSync(runtime,process.argv.slice(1),{env,stdio:'inherit'})
  process.exitCode=child.status??1
 }else await setup(process.argv.slice(2)).catch(error=>{
  console.error('部署中止 · '+(error instanceof SyntaxError?'请核对配置格式':error.message))
  process.exitCode=1
 })
}
