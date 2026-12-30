import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {parseEnv} from 'node:util'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath,pathToFileURL} from 'node:url'

const directory=root=>join(root,'.release','setup')
const nodeState=root=>join(directory(root),'node.json')
const address=port=>'http://127.0.0.1:'+port

function prepare(root){
 if(existsSync(join(root,'release.local.json')))throw Error('已有本机发布配置，请使用 npm run deploy:node')
 mkdirSync(directory(root),{recursive:true,mode:0o700})
}

function serviceEnv(pass,fg){
 // Clear inherited values belonging to the other FunctionGraph connection mode.
 return {LX_FG_URL:'',LX_FG_KEY:'',LX_FG_URN:'',LX_FG_AK:'',LX_FG_SK:'',...fg,MUSIC_PASS:pass}
}

async function available(port,tries=1){
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('PORT 必须为有效端口')
 for(let i=0;i<tries;i++){
  const server=createServer()
  try{
   server.listen(port,'127.0.0.1')
   await once(server,'listening')
   server.close()
   return
  }catch(error){
   if(error.code!=='EADDRINUSE'||i+1===tries)throw Error('本机端口 '+port+' 不可用')
   await delay(100)
  }
 }
}

// The detached process watches its own marker. No PID from disk is ever
// signalled, even if the previous process crashed and its PID was reused.
if(process.argv[1]===fileURLToPath(import.meta.url)&&process.argv[2]==='serve'&&process.send){
 const file=nodeState(process.cwd())
 await import(pathToFileURL(join(process.cwd(),'.release','private.mjs')))
 const marker=JSON.stringify({id:randomUUID(),port:Number(process.env.PORT)})
 writeFileSync(file,marker,{flag:'wx',mode:0o600})
 setInterval(()=>{
  try{if(readFileSync(file,'utf8')===marker)return}catch{}
  process.kill(process.pid,'SIGTERM')
 },500).unref()
 process.send('ready')
}

export async function stopNode({root}){
 const file=nodeState(root)
 if(!existsSync(file))return
 const {port}=JSON.parse(readFileSync(file,'utf8'))
 rmSync(file)
 await available(port,60)
}

export async function setupNode({root,pass,fg={},run,probe,port=Number(process.env.PORT||18726)}){
 prepare(root)
 const file=nodeState(root)
 if(!existsSync(file)||JSON.parse(readFileSync(file,'utf8')).port!==port)await available(port)
 const stage=mkdtempSync(join(directory(root),'build-'))
 try{
  await run('npm',['run','build','--','--outdir='+stage])
  await stopNode({root})
  // The server reads ../data/ relative to the bundle. A sibling of dist/
  // keeps this location stable without touching a manual installation.
  for(const name of ['lx-runtime.mjs','private.mjs'])renameSync(join(stage,name),join(root,'.release',name))
 }finally{rmSync(stage,{recursive:true,force:true})}
 const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
  /^(PATH|HOME|USERPROFILE|SystemRoot|TEMP|TMP|TMPDIR|USERS_JSON|PRIVATE_ORIGIN|LX_.*)$/i.test(name)))
 const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'serve'],{
  cwd:root,detached:true,stdio:['ignore','ignore','ignore','ipc'],
  env:{...env,...serviceEnv(pass,fg),LX_TAILSCALE_SERVE:'0',LX_HOST:'127.0.0.1',PORT:String(port)}
 })
 const url=address(port)
 try{
  const [ready]=await Promise.race([once(child,'message',{signal:AbortSignal.timeout(15000)}),once(child,'exit')])
  if(ready!=='ready')throw Error('Node 服务启动失败，请检查端口及 Node 版本')
  child.disconnect()
  await probe(url,pass,Boolean(fg.LX_FG_KEY))
  child.unref()
  return {url}
 }catch(error){
  child.kill()
  await stopNode({root})
  throw error
 }
}

const service='lx-music-gate'
async function dockerProject(root,run,create){
 const file=join(directory(root),'docker-project')
 if(!existsSync(file)){
  if(!create)return
  writeFileSync(file,'lxmg-'+randomUUID(),{flag:'wx',mode:0o600})
 }
 const project=readFileSync(file,'utf8')
 if(!/^lxmg-[a-f0-9-]{36}$/.test(project))throw Error('Docker 项目标识无效')
 const list=await run('docker',['ps','-a','--filter','name='+service,'--format','{{.Names}}|{{.Label "com.docker.compose.project"}}'])
 for(const line of list.trim().split('\n')){
  const [name,owner]=line.trim().split('|')
  if(name===service&&owner!==project)throw Error('已有同名容器，请使用原部署方式更新')
 }
 return ['compose','-p',project,'-f','docker-compose.yml']
}

export async function setupDocker({root,pass,fg={},run,probe,port}){
 prepare(root)
 const file=join(root,'.env')
 const configured=process.env.LX_DOCKER_PORT||(existsSync(file)&&parseEnv(readFileSync(file,'utf8')).LX_DOCKER_PORT)
 port??=Number(configured||18726)
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('LX_DOCKER_PORT 必须为有效端口')
 const compose=await dockerProject(root,run,true)
 await run('docker',[...compose,'up','-d','--build',service],{env:{...serviceEnv(pass,fg),LX_DOCKER_PORT:String(port)}})
 const url=address(port)
 await probe(url,pass,Boolean(fg.LX_FG_KEY))
 return {url}
}

export async function stopDocker({root,run}){
 const compose=await dockerProject(root,run,false)
 // Compose still interpolates required variables for 'stop'.
 if(compose)await run('docker',[...compose,'stop',service],{env:{MUSIC_PASS:'unused'}})
}
