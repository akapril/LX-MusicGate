import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

const manual='检测到已有或手动修改的 wrangler.cloud.jsonc，已停止一键安装。已有发布环境请运行 npm run deploy:cloud'
const mismatch='D1 与首次安装记录不匹配，请确认 Cloudflare 账号及数据库，已停止写入'
const unique={mode:0o600,flag:'wx'}
const idPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function readJSON(path,error){
 try{
  if(lstatSync(path).isFile())return JSON.parse(readFileSync(path,'utf8'))
 }catch{}
 throw Error(error)
}

function workerConfig(template,name,db){
 // Copy only the music Worker's public settings. Never claim the example domain.
 const {compatibility_date,compatibility_flags,triggers,rules}=JSON.parse(
  readFileSync(template,'utf8').replace(/^[ \t]*\/\/.*$/gm,''))
 return {
  name,main:'cloud-music-worker.js',compatibility_date,compatibility_flags,
  workers_dev:true,preview_urls:false,observability:{enabled:false},triggers,rules,
  d1_databases:[{binding:'DB',database_name:name+'-db',database_id:db}]
 }
}

function deployedURL(file,name){
 // A deploy can also list cron triggers and unrelated URLs. Only send the
 // login details to the generated Worker on its own workers.dev host.
 try{
  const entries=readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line))
  const result=entries.findLast(x=>x.type==='deploy'&&x.worker_name===name)
  const target=result?.targets.find(url=>typeof url==='string'&&
   /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\/?$/.test(url)&&url.startsWith('https://'+name+'.'))
  if(target)return new URL(target).origin
 }catch{}
 throw Error('未能确认本次部署的 workers.dev 地址，请核对账号子域并重新运行')
}

export async function setupCloud({root,pass,fg={},run,probe}){
 const directory=join(root,'.release/setup')
 const stateFile=join(directory,'cloud.json')
 const config=join(root,'wrangler.cloud.jsonc')
 const template=join(root,'wrangler.cloud.example.jsonc')
 const bin=join(root,'node_modules/.bin/wrangler')
 const managed=existsSync(stateFile)
 if(!managed&&existsSync(config))throw Error(manual)
 if(!pass)throw Error('缺少 Cloudflare 登录密码')
 const state=managed?readJSON(stateFile,mismatch):{name:'lx-music-'+randomBytes(8).toString('hex')}
 if(!/^lx-music-[0-9a-f]{16}$/.test(state?.name)||(state.db!==undefined&&!idPattern.test(state.db)))throw Error(mismatch)
 const {name}=state
 if(existsSync(config)&&(!state.db||JSON.stringify(readJSON(config,manual))!==JSON.stringify(workerConfig(template,name,state.db))))throw Error(manual)
 mkdirSync(directory,{recursive:true,mode:0o700})
 const tmp=mkdtempSync(join(directory,'upload-'))
 try{
  const cli=(args,env)=>run(bin,args,{cwd:root,env:{WRANGLER_SEND_METRICS:'false',...env}})
  await cli(['deploy','--dry-run','--no-autoconfig','-c',template])
  const lookup=async()=>{
   const raw=await cli(['d1','list','--json','-c',template])
   let rows
   try{rows=JSON.parse(raw)}catch{}
   if(!Array.isArray(rows))throw Error('无法读取 D1 列表，请检查 Wrangler 登录及 D1 权限')
   return rows.find(row=>row.name===name+'-db')
  }
  let db=await lookup()
  if((!managed&&db)||(state.db&&state.db!==db?.uuid))throw Error(mismatch)
  // Keep the random name before creation so an interrupted CLI request can
  // be resumed by looking up the same database instead of allocating another.
  if(!managed)writeFileSync(stateFile,JSON.stringify(state),unique)
  if(!db){
   await cli(['d1','create',name+'-db','--no-update-config','-c',template])
   db=await lookup()
  }
  if(!idPattern.test(db?.uuid))throw Error('尚未查到新建的 D1 数据库，请稍后重新运行')
  if(!state.db){
   state.db=db.uuid
   writeFileSync(join(tmp,'state.json'),JSON.stringify(state),unique)
   renameSync(join(tmp,'state.json'),stateFile)
  }
  const expected=workerConfig(template,name,state.db)
  if(!existsSync(config))writeFileSync(config,JSON.stringify(expected,null,2)+'\n',unique)
  if(JSON.stringify(readJSON(config,manual))!==JSON.stringify(expected))throw Error(manual)
  await cli(['d1','execute','DB','--remote','--yes','--file',join(root,'cloud-schema.sql'),'-c',config])
  const secrets=join(tmp,'secrets.json'),output=join(tmp,'deployment.jsonl')
  const values={MUSIC_PASS:pass}
  for(const key of ['LX_FG_KEY','LX_FG_URN','LX_FG_AK','LX_FG_SK','LX_FG_URL']){
   if(fg[key])values[key]=fg[key]
  }
  writeFileSync(secrets,JSON.stringify(values),unique)
  await cli(['deploy','--no-autoconfig','--keep-vars','-c',config,'--secrets-file',secrets],{WRANGLER_OUTPUT_FILE_PATH:output})
  rmSync(secrets)
  const url=deployedURL(output,name)
  await probe(url,pass,Boolean(fg.LX_FG_KEY))
  return {url}
 }finally{rmSync(tmp,{recursive:true,force:true})}
}
