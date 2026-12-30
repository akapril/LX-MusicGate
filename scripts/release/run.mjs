import {spawnSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {appendFileSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {verifyHealth} from './health.mjs'

process.umask(0o077)
const [mode,...extra]=process.argv.slice(2)
const root=process.cwd(),store='.release',pending=store+'/pending.json',last=store+'/last.json'
const files=['lx-runtime.mjs','private.mjs']
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const config=read('release.local.json')
const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
const say=message=>console.log('▸ '+message)
const ensure=(ok,reason)=>{if(!ok)throw Error(reason)}
const agent='gui/'+process.getuid()+'/'+config.launchAgent
const log=store+'/latest.log'
const targetFile=name=>'wrangler.'+name+'.jsonc'
const workers=['cloud','settings']
const session=randomUUID()

function save(file,state){
 writeFileSync(file+'.tmp',JSON.stringify(state,null,2))
 renameSync(file+'.tmp',file)
}

function run(command,args,{cwd=root,env=process.env,quiet=false}={}){
 const result=spawnSync(command,args,{cwd,env,encoding:'utf8',timeout:600000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']})
 const title=command+' '+args.slice(0,2).join(' ')
 if(!quiet)appendFileSync(log,'\n$ '+title+'\n'+(result.stdout||'')+(result.stderr||''))
 ensure(result.status===0,title+' 失败'+(result.error?' ('+result.error.code+')':''))
 return result.stdout.trim()
}
const git=(...args)=>run('git',args,{quiet:true})
const wrangler=(name,cwd,...args)=>run(resolve('node_modules/.bin/wrangler'),[...args,'-c',targetFile(name)],{cwd,quiet:args[0]==='deployments'})

function cleanHead(){
 ensure(git('branch','--show-current')==='main','请切换到 main 分支')
 ensure(!git('status','--porcelain'),'请先提交工作区改动')
 ensure(!git('ls-files','release.local.json','secret.json','.release','wrangler.cloud.jsonc','wrangler.settings.jsonc'),'请先取消跟踪本机发布配置和凭据')
 return git('rev-parse','HEAD')
}
const remote=()=>git('ls-remote','--exit-code','origin','refs/heads/main').split(/\s/)[0]

function build(dir,sha,cloud){
 const env={...process.env}
 if(config.buildNodeBin)env.PATH=dirname(config.buildNodeBin)+':'+env.PATH
 if(config.playwrightModule)env.PLAYWRIGHT_MODULE=config.playwrightModule
 const tar=join(dir,'source.tar')
 git('archive','--format=tar','-o',tar,sha)
 run('tar',['-xf',tar],{cwd:dir})
 unlinkSync(tar)
 symlinkSync(resolve('node_modules'),join(dir,'node_modules'),'dir')
 say('在独立目录运行核心测试')
 const output=run('npm',['run','test:core'],{cwd:dir,env})
 say(output.match(/# pass \d+/)?.[0]||'核心测试通过')
 run('npm',['run','check:build'],{cwd:dir,env})
 if(cloud)for(const name of workers){
  copyFileSync(targetFile(name),join(dir,targetFile(name)))
  wrangler(name,dir,'deploy','--dry-run')
 }
 say('构建检查通过')
}

function current(name){
 const {id,versions,annotations}=JSON.parse(wrangler(name,root,'deployments','status','--json'))
 ensure(id&&versions?.length===1&&versions[0].percentage===100&&versions[0].version_id,name+' 未处于单版本 100% 部署状态')
 return {id,version:versions[0].version_id,message:annotations?.['workers/message']}
}

async function verify(scope,legacy){
 const credentials={...config,password:process.env.MUSIC_PASS||read('secret.json').MUSIC_PASS,
  cloudPassword:process.env.CLOUD_MUSIC_PASS||undefined,
  nodeFunction:existsSync(store+'/setup/node.fg.json'),cloudFunction:existsSync(store+'/setup/cloud.fg.json')}
 await verifyHealth(credentials,{...scope,legacy},fetch,undefined,(reason,ms)=>say(reason+'，'+ms/1000+' 秒后重试'))
 say('页面、登录及接口验证通过')
}

async function backupNode(state,dir){
 const {DatabaseSync}=await import('node:sqlite')
 const dest=state.backup
 mkdirSync(dest+'/data/users',{recursive:true})
 for(const name of files){
  copyFileSync('dist/'+name,dest+'/'+name)
  state.files[name]={before:digest(dest+'/'+name),after:digest(join(dir,'dist',name))}
 }
 const users='data/users'
 const databases=['data/music.db']
 if(existsSync(users))for(const name of readdirSync(users))if(name.endsWith('.db'))databases.push(users+'/'+name)
 for(const file of databases)if(existsSync(file)){
  const db=new DatabaseSync(file,{readOnly:true})
  try{db.prepare('VACUUM INTO ?').run(resolve(dest,file))}finally{db.close()}
 }
 for(const name of ['users.json','users.key','users-active.json','maintenance.json','recommendations.json','admin-audit.json']){
  if(existsSync('data/'+name))copyFileSync('data/'+name,dest+'/data/'+name)
 }
}

function replaceNode(state,dir,undo){
 for(const name of files){
  const {before,after}=state.files[name]
  ensure(digest(join(dir,name))===(undo?before:after),name+' 发布文件校验失败')
  const actual=digest('dist/'+name)
  ensure(actual===before||undo&&actual===after,name+' 已被其他发布替换')
 }
 for(const name of files){
  const source=join(dir,name),target='dist/'+name
  const tmp=target+'.'+session
  copyFileSync(source,tmp)
  renameSync(tmp,target)
 }
 run('launchctl',['kickstart','-k',agent])
}

function checkAgent(){
 ensure(/^[a-zA-Z0-9_.-]+$/.test(config.launchAgent||''),'请配置 launchAgent')
 const service=run('launchctl',['print',agent],{quiet:true})
 ensure(service.includes(resolve('dist/private.mjs')),'launchd 服务未指向当前仓库的 dist/private.mjs')
}

// A deploy can fail after switching traffic. Only undo versions owned by this transaction.
function owns(state,name,live){
 const record=state.workers[name]
 return record.after?live.id===record.after.id&&live.version===record.after.version:live.message===state.message
}

async function restore(state,manual){
 say('准备恢复上一个版本')
 const changed=state.started.slice().reverse()
 function validate(name){
  if(name==='node'){
   checkAgent()
   for(const file of files){
    const {before,after}=state.files[file]
    ensure(digest(state.backup+'/'+file)===before&&[before,after].includes(digest('dist/'+file)),file+' 版本不匹配')
   }
   return
  }
  const live=current(name),old=state.workers[name].before
  if(live.version===old.version)return false
  ensure(owns(state,name,live),name+' 线上已有其他版本，拒绝覆盖')
  return true
 }
 if(manual)for(const name of changed)validate(name)
 const errors=[]
 for(const name of changed){
  try{
   if(validate(name)===false)continue
   if(name==='node')replaceNode(state,state.backup,true)
   else{
    const version=state.workers[name].before.version
    wrangler(name,root,'rollback',version,'--yes','--message','Restore before '+state.message)
    ensure(current(name).version===version,name+' 回滚校验失败')
   }
   say(name+' 已恢复')
  }catch(error){errors.push(error.message)}
 }
 ensure(!errors.length,errors.join(' / '))
 await verify(state.scope,true)
}

async function publish(scope,dir){
 ensure(!existsSync(pending),'有未完成的发布，请先运行 npm run rollback')
 const sha=cleanHead(),short=sha.slice(0,8)
 say('检查 '+short+' · '+mode)
 if(mode==='release'||mode==='check')git('merge-base','--is-ancestor',remote(),sha)
 if(scope.node)checkAgent()
 await verify(scope,true)
 build(dir,sha,scope.cloud)
 const state={scope,sha,message:'LX-MusicGate '+short+' '+session,backup:store+'/'+session,workers:{},files:{},started:[]}
 if(scope.cloud)for(const name of workers)state.workers[name]={before:current(name)}
 ensure(cleanHead()===sha,'测试期间 HEAD 已更改')
 if(mode==='check')return say('预检通过，未推送或部署')
 if(mode==='release'){
  git('push','origin',sha+':refs/heads/main')
  ensure(remote()===sha,'远端 main 校验失败')
  say('已推送 '+short)
 }
 if(scope.node)await backupNode(state,dir)
 say('已记录上一版本'+(scope.node?' · '+state.backup:''))
 try{
  if(scope.node){
   state.started.push('node')
   save(pending,state)
   replaceNode(state,join(dir,'dist'),false)
   say('Node 已重启')
  }
  if(scope.cloud)for(const name of workers){
   const record=state.workers[name]
   ensure(digest(targetFile(name))===digest(join(dir,targetFile(name))),name+' 配置已改变')
   ensure(current(name).id===record.before.id,name+' 线上版本已改变')
   state.started.push(name)
   save(pending,state)
   const file=resolve(store,'setup/cloud.fg.json')
   const secrets=name==='cloud'&&existsSync(file)?['--secrets-file',file]:[]
   wrangler(name,dir,'deploy','--strict','--message',state.message,...secrets)
   const live=current(name)
   ensure(live.message===state.message&&live.id!==record.before.id,name+' 发布标记不匹配')
   record.after=live
   save(pending,state)
   say(name+' · '+live.version+' · 100%')
  }
  await verify(scope,false)
  if(scope.cloud)for(const name of workers){
   ensure(owns(state,name,current(name)),name+' 发布期间线上版本已改变')
  }
  if(scope.node)for(const name of files)ensure(digest('dist/'+name)===state.files[name].after,name+' 版本已改变')
  renameSync(pending,last)
 }catch(error){
  if(state.started.length){
   try{
    await restore(state,false)
    unlinkSync(pending)
   }catch(rollback){
    throw Error(error.message+'。恢复未完成，'+rollback.message+'。请检查后运行 npm run rollback')
   }
   throw Error(error.message+'，已恢复上一版本')
  }
  throw error
 }
 say('发布成功 · '+short)
}

async function main(){
 ensure(['release','deploy','check','node','cloud','rollback'].includes(mode)&&!extra.length,'无效的发布参数')
 ensure(!process.env.npm_config_check&&!process.env.npm_config_dry_run,'只做预检请运行 npm run release:check')
 mkdirSync(store,{recursive:true})
 const lock=store+'/lock'
 ensure(!existsSync(lock),'发布锁已存在，请核实 .release/lock 中的进程，详见 docs/release.md')
 writeFileSync(lock,String(process.pid),{flag:'wx'})
 try{
  writeFileSync(log,'')
  if(mode==='rollback'){
   const file=existsSync(pending)?pending:last
   ensure(existsSync(file),'没有可回滚的发布记录')
   await restore(read(file),true)
   unlinkSync(file)
   say('回滚成功，已保留 Git 记录和业务数据')
  }else{
   const dir=mkdtempSync(join(tmpdir(),'lx-release-'))
   try{await publish({node:mode!=='cloud',cloud:mode!=='node'},dir)}
   finally{rmSync(dir,{recursive:true,force:true})}
  }
 }finally{unlinkSync(lock)}
}
main().catch(error=>{
 console.error('发布中止 · '+error.message+' · 详情见 '+log)
 process.exitCode=1
})
