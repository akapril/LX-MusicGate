// All persistent configuration and library access remain on the private server.
import {Buffer} from 'node:buffer'
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import {panelGrant} from '../settings/panel-auth.mjs'
import {settingsPage} from '../settings/settings-page.js'

const privateHost=/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net:10443$/
const strict="default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none';"
const security={
 'Cache-Control':'private, no-store, max-age=0',
 'Referrer-Policy':'no-referrer',
 'X-Content-Type-Options':'nosniff',
 'X-Frame-Options':'DENY',
 'Cross-Origin-Resource-Policy':'same-origin',
 'Cross-Origin-Opener-Policy':'same-origin',
 'Content-Security-Policy':strict
}
function ready(env){
 return typeof env?.AUTH_HASH==='string'&&/^[a-f0-9]{64}$/.test(env.AUTH_HASH)&&
   typeof env.PANEL_KEY==='string'&&/^[a-f0-9]{64}$/i.test(env.PANEL_KEY)&&
   typeof env.PRIVATE_ORIGIN==='string'&&privateHost.test(env.PRIVATE_ORIGIN)
}
function authorized(value,expected,extraHashes){
 if(!value||value.length>4096||!/^Basic [a-z0-9+/]+={0,2}$/i.test(value))return null
 const encoded=value.slice(6),input=Buffer.from(encoded,'base64')
 if(input.length<=2||input.toString('base64')!==encoded)return null
 const text=input.toString('utf8')
 const sep=text.indexOf(':')
 if(sep<=0||sep>=text.length-1)return null
 const user=text.slice(0,sep)
 const digest=createHash('sha256').update(input).digest()
 if(user==='lx')return timingSafeEqual(digest,Buffer.from(expected,'hex'))?{username:'lx'}:null
 if(typeof extraHashes==='string'&&extraHashes.trim()&&/^[a-zA-Z0-9_-]{1,32}$/.test(user)){
  for(const item of extraHashes.split(/[,\s]+/)){
   if(/^[a-f0-9]{64}$/i.test(item)&&timingSafeEqual(digest,Buffer.from(item,'hex')))return {username:user,proof:digest.toString('hex')}
  }
 }
 return null
}
function initScript(env,nonce,{username,proof}){
 // The private service checks the HMAC and expiry against its own clock.
 const pair=JSON.stringify({u:username,p:panelGrant(env.PANEL_KEY,username,Date.now(),proof)})
 return '<script nonce="'+nonce+'">window.SETTINGS_BASE='+JSON.stringify(env.PRIVATE_ORIGIN)+
  ';window.SETTINGS_AUTH='+pair+';</script>'
}

export default {
 fetch(request,env){
  const url=new URL(request.url),headers=request.headers,head=request.method==='HEAD'
  function error(status,message,extra={}){
   return new Response(head?null:message,{status,headers:{...security,'Content-Type':'text/plain; charset=utf-8',...extra}})
  }
  if(!['/','/settings'].includes(url.pathname))return error(404,'未找到页面')
  if(!head&&request.method!=='GET')return error(405,'不支持该请求方式',{Allow:'GET, HEAD'})
  if(url.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname)){
   return error(403,'请使用 HTTPS 打开设置页')
  }
  const documentLink=!headers.has('Origin')&&headers.get('Sec-Fetch-Mode')==='navigate'&&
    headers.get('Sec-Fetch-Dest')==='document'
  if((headers.has('Origin')&&headers.get('Origin')!==url.origin)||
     (!documentLink&&headers.has('Sec-Fetch-Site')&&!['same-origin','none'].includes(headers.get('Sec-Fetch-Site')))){
   return error(403,'请在浏览器地址栏直接打开设置页')
  }
  if(!ready(env))return error(503,'设置服务尚未配置完成')
  const authedUser=authorized(headers.get('Authorization'),env.AUTH_HASH,env.AUTH_HASHES)
  if(!authedUser){
   return error(401,'请使用音流的账号和密码登录',{'WWW-Authenticate':'Basic realm="LX Settings", charset="UTF-8"'})
  }
  const nonce=randomBytes(18).toString('base64')
  const csp=strict+" script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src "+env.PRIVATE_ORIGIN+';'
  const html=head?null:settingsPage(nonce).replace('<head>','<head>'+initScript(env,nonce,authedUser))
  return new Response(html,{headers:{...security,
   'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':csp}})
 }
}
