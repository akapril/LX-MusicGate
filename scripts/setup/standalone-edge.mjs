import {createHash,randomBytes} from 'node:crypto'
import {lstatSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createInvocation} from '../../src/shared/functiongraph-invoke.js'
import {validKey} from '../../src/shared/functiongraph-protocol.js'

const privateFile={flag:'wx',mode:0o600}
const conflict='独立入口与本机部署记录不匹配，请核对 Worker 及华为云函数'
const validVersion=id=>typeof id==='string'&&/^[a-f0-9-]{32,36}$/i.test(id)

function readState(file,fn){
 const stat=lstatSync(file,{throwIfNoEntry:false})
 if(!stat)return {name:'lx-fg-'+randomBytes(6).toString('hex'),fn}
 if(!stat.isFile())throw Error(conflict)
 const state=JSON.parse(readFileSync(file,'utf8'))
 if(!/^lx-fg-[a-f0-9]{12}$/.test(state?.name)||state.fn!==fn||!validVersion(state.version))throw Error(conflict)
 return state
}

function readDeployment(file,name){
 try{
  const lines=readFileSync(file,'utf8').trim().split('\n')
  const result=lines.map(line=>JSON.parse(line)).findLast(entry=>entry.type==='deploy')
  if(result?.worker_name===name&&validVersion(result.version_id))return result
 }catch{}
 throw Error('未能确认独立入口的发布版本，请检查 Cloudflare 部署记录')
}

export async function deployEdge({root,dir,pass,fg,run,probe}){
 if(!pass||!validKey(fg?.LX_FG_KEY)||!createInvocation(fg))throw Error('独立版登录或调用凭据无效')
 const {LX_FG_KEY,LX_FG_URN,LX_FG_AK,LX_FG_SK}=fg
 const fn=createHash('sha256').update(LX_FG_URN).digest('hex')
 const file=join(dir,'edge.json')
 const state=readState(file,fn)
 const {name}=state
 const tmp=mkdtempSync(join(dir,'edge-'))
 try{
  const config=join(tmp,'wrangler.jsonc')
  const secrets=join(tmp,'secrets.json')
  const output=join(tmp,'deploy.jsonl')
  const bin=join(root,'node_modules/.bin/wrangler')
  const cli=(args,env)=>run(bin,[...args,'-c',config],{cwd:root,env:{
   WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_SANITIZE:'true',WRANGLER_LOG_PATH:join(tmp,'wrangler.log'),...env
  }})
  writeFileSync(config,JSON.stringify({
   name,main:join(root,'src/functiongraph/standalone-edge.js'),
   compatibility_date:'2026-05-01',compatibility_flags:['nodejs_compat'],
   workers_dev:true,preview_urls:false,observability:{enabled:false}
  }),privateFile)
  const deploy=['deploy','--no-autoconfig','--strict']
  await cli([...deploy,'--dry-run'])
  if(state.version){
   const {versions}=JSON.parse(await cli(['deployments','status','--json']))
   if(versions?.length!==1||versions[0].percentage!==100||versions[0].version_id!==state.version)throw Error(conflict)
  }
  writeFileSync(secrets,JSON.stringify({LX_FG_KEY,LX_FG_URN,LX_FG_AK,LX_FG_SK}),privateFile)
  await cli([...deploy,'--secrets-file',secrets],{WRANGLER_OUTPUT_FILE_PATH:output})
  rmSync(secrets)
  const result=readDeployment(output,name)
  // Record the new version even when DNS or login verification needs another try.
  const target=result.targets?.find(url=>typeof url==='string'&&url.startsWith('https://'+name+'.')&&
   /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\/?$/.test(url))
  const url=target&&new URL(target).origin
  const next=join(tmp,'state.json')
  writeFileSync(next,JSON.stringify({name,fn,version:result.version_id,url:state.url||url}),privateFile)
  renameSync(next,file)
  if(!url||state.url&&url!==state.url)throw Error('未能确认独立入口的 workers.dev 地址，已跳过密码验证')
  await probe(url,pass,false)
  return {url}
 }finally{rmSync(tmp,{recursive:true,force:true})}
}
