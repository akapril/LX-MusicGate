import {networkInterfaces} from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync} from 'node:fs'
import {isIPv4} from 'node:net'

const exec=promisify(execFile)
async function tailscale(command){
 const bin=['/usr/local/bin/tailscale','/usr/bin/tailscale','/opt/homebrew/bin/tailscale'].find(p=>existsSync(p))
 if(!bin)throw Error('Tailscale CLI unavailable')
 const args=command==='status'?['status','--json','--peers=false']:['serve','status','--json']
 const {stdout}=await exec(bin,args,{timeout:1500,maxBuffer:256*1024,env:{HOME:process.env.HOME,PATH:process.env.PATH}})
 return JSON.parse(stdout)
}

function privateV4(ip){
 if(!isIPv4(ip))return false
 const [a,b]=ip.split('.').map(Number)
 return a===10||a===192&&b===168||a===172&&b>=16&&b<=31
}

function root(value,kind){
 if(typeof value!=='string'||!/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value))return
 try{
  const url=new URL(value)
  if(url.protocol==='https:'||kind==='lan'&&url.protocol==='http:')return url.origin
 }catch{}
}

// Keep daemon status and peer information server-side. Only expose roots that
// actually proxy the music listener, never arbitrary services on the machine.
export function accessReader({host,port,env=process.env,interfaces=networkInterfaces,query=tailscale}){
 let pending
 async function inspect(){
  const links=[]
  function add(kind,value,manual=false){
   const url=root(value,kind)
   if(!url)return
   const prior=links.findIndex(entry=>entry.url===url)
   if(prior<0)links.push({kind,url,manual})
   else if(!manual)links[prior]={kind,url,manual}
  }
  add('funnel',env.LX_FUNNEL_URL,true)
  add('serve',env.LX_TAILSCALE_URL,true)
  add('lan',env.LX_LAN_URL,true)
  if(env.LX_CONTAINER==='1')return {links,tailscale:'container'}
  const wildcard=host==='0.0.0.0'||host==='::'
  if(wildcard||privateV4(host)){
   for(const [name,rows] of Object.entries(interfaces())){
    if(/^(docker|veth|br-|virbr|utun|tailscale|tun\d)/i.test(name))continue
    for(const {address,internal} of rows||[]){
     if(!internal&&privateV4(address)&&(wildcard||address===host))add('lan','http://'+address+':'+port)
    }
   }
  }
  try{
   const status=await query('status')
   if(status.BackendState!=='Running'||status.Self?.Online===false)return {links,tailscale:'offline'}
   const dns=status.Self?.DNSName?.replace(/\.$/,'').toLowerCase()
   if(!dns||!dns.endsWith('.ts.net'))return {links,tailscale:'unknown'}
   const config=await query('serve')
   for(const rules of [config,...Object.values(config.Foreground||{})]){
    for(const [key,web] of Object.entries(rules.Web||{})){
     const [domain,external]=key.split(':')
     if(domain!==dns||!rules.TCP?.[external]?.HTTPS)continue
     const target=web?.Handlers?.['/']?.Proxy
     if(typeof target!=='string')continue
     const addresses=wildcard||host==='127.0.0.1'?['127.0.0.1','localhost']:[host]
     if(host==='::'||host==='::1')addresses.push('[::1]')
     if(!addresses.some(ip=>target.replace(/\/$/,'')==='http://'+ip+':'+port))continue
     add(rules.AllowFunnel?.[key]||config.AllowFunnel?.[key]?'funnel':'serve','https://'+key)
    }
   }
   return {links,tailscale:'online'}
  }catch{return {links,tailscale:'unavailable'}}
 }
 return ()=>pending??=inspect().finally(()=>{pending=undefined})
}
