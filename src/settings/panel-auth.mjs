import {createHash,createHmac,timingSafeEqual} from 'node:crypto'

const same=(a,b)=>{
 const hash=s=>createHash('sha256').update(s).digest()
 return timingSafeEqual(hash(a),hash(b))
}
export function panelGrant(key,username,time=Date.now(),proof){
 const stamp=(proof?'panel3.':'panel2.')+time
 return stamp+'.'+createHmac('sha256',key).update(stamp+'.'+username+(proof?'.'+proof:'')).digest('hex')
}
export function access(request,{privateOrigin,cloudOrigin,key,users}){
 const origin=request.headers.get('origin')
 const headers={'Cache-Control':'private, no-store','Vary':'Origin','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}
 const cloud=!!cloudOrigin&&origin===cloudOrigin
 const allowed=cloud||origin===privateOrigin||!origin
 if(cloud)Object.assign(headers,{
  'Access-Control-Allow-Origin':origin,
  'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'Content-Type',
  'Access-Control-Allow-Private-Network':'true',
  'Access-Control-Max-Age':'300'
 })
 return {allowed,headers,check(username,value){
  if(!allowed||typeof username!=='string'||!Object.hasOwn(users,username)||!users[username])return false
  if(typeof value!=='string'||!value||value.length>1024)return false
  if(!cloud)return same(value,users[username])
  const m=/^panel[23]\.(\d{13})\.[a-f0-9]{64}$/.exec(value)
  if(!key||!m)return false
  const age=Date.now()-Number(m[1])
  if(age< -60000||age>15*60000)return false
  const proof=username==='lx'?null:createHash('sha256').update(username+':'+users[username]).digest('hex')
  return same(value,panelGrant(key,username,m[1],proof))
 }}
}
