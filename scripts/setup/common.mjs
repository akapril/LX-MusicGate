import {spawnSync} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync,lstatSync,renameSync} from 'node:fs'
import {basename,join} from 'node:path'
import {parseEnv} from 'node:util'
import {setTimeout as sleep} from 'node:timers/promises'

export function makeRunner(root){
 return async(bin,args,{cwd=root,env,input}={})=>{
  const r=spawnSync(bin,args,{cwd,input,encoding:'utf8',env:{...process.env,WRANGLER_SEND_METRICS:'false',...env},
   timeout:600000,maxBuffer:16*1024*1024,stdio:[input===undefined?'ignore':'pipe','pipe','pipe']})
  if(r.status!==0){
   const step=bin==='hcloud'?args.slice(0,2).join(' '):basename(bin)
   throw Error(step+' 执行失败，请检查工具、网络和登录状态'+(r.error?.code?' ('+r.error.code+')':''))
  }
  return r.stdout
 }
}

function local(file){
 const st=lstatSync(file,{throwIfNoEntry:false})
 if(!st)return
 if(!st.isFile())throw Error('凭据必须保存在普通文件中')
 return readFileSync(file,'utf8')
}
export function setupPassword(root,env){
 const secret=join(root,'secret.json')
 const text=local(secret)
 let saved
 try{saved=text==null?null:JSON.parse(text).MUSIC_PASS}catch{throw Error('secret.json 格式无效')}
 const options=[saved,env.MUSIC_PASS,parseEnv(local(join(root,'.env'))||'').MUSIC_PASS].filter(Boolean)
 if(new Set(options).size>1)throw Error('MUSIC_PASS 配置不一致，已保留原密码')
 if(options.length){
  const pass=options[0]
  if(typeof pass!=='string'||/[\n\r\0]/.test(pass)||/^replace[-_]/i.test(pass))throw Error('请设置有效的 MUSIC_PASS')
  return pass
 }
 if(text!=null)throw Error('secret.json 缺少 MUSIC_PASS')
 const pass=randomBytes(24).toString('base64url')
 writeFileSync(secret,JSON.stringify({MUSIC_PASS:pass})+'\n',{mode:0o600,flag:'wx'})
 return pass
}

export function writeLogin(dir,entries){
 const file=join(dir,'login.txt'),temp=file+'.'+randomUUID()
 const text=entries.map(({url,pass})=>['服务器地址　'+url,'管理后台　'+url+'/settings','用户名　lx','密码　'+pass].join('\n')).join('\n\n')
 writeFileSync(temp,'LX-MusicGate · Subsonic / OpenSubsonic\n\n'+text+'\n\n客户端地址不加 /rest。\n',{mode:0o600,flag:'wx'})
 renameSync(temp,file)
 return file
}

export async function probe(origin,pass,fg,send=fetch){
 const u=new URL(origin)
 if(u.origin!==origin||!(u.protocol==='https:'||u.protocol==='http:'&&u.hostname==='127.0.0.1'))throw Error('不安全的服务地址')
 async function post(path,body,headers){
  const r=await send(origin+path,{method:'POST',body,headers,redirect:'error',signal:AbortSignal.timeout(10000)})
  if(!r.ok)throw Error('HTTP '+r.status)
  return r.json()
 }
 const api=action=>post('/api/sources',JSON.stringify({u:'lx',p:pass,action}),{'content-type':'application/json'})
 for(const delay of [0,500,1500,3000,5000,10000,15000]){
  if(delay)await sleep(delay)
  try{
   const ping=await post('/rest/ping.view',new URLSearchParams({u:'lx',p:pass,c:'lx-setup',f:'json',v:'1.16.1'}))
   if(ping?.['subsonic-response']?.status!=='ok')continue
   const user=await api('read')
   if(user?.ok&&user.admin&&(!fg||(await api('probeFunctionGraph'))?.available===true))return
  }catch{}
 }
 throw Error(origin+' 登录或辅助节点验证失败，原密码已保留')
}
