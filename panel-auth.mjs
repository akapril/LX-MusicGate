import {createHash,createHmac,timingSafeEqual} from 'node:crypto'

const same=(a,b)=>{
 const hash=s=>createHash('sha256').update(s).digest()
 return timingSafeEqual(hash(a),hash(b))
}
export function access(request,{privateOrigin,cloudOrigin,key,pass,passes}){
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
 const list=Array.isArray(passes)&&passes.length?passes.filter(Boolean):(pass?[pass]:[])
 return {allowed,headers,check(value){
  if(!allowed||typeof value!=='string'||value.length>1024)return false
  if(!cloud)return list.some(candidate=>same(value,candidate))
  const m=/^panel1\.(\d{13})\.([a-f0-9]{64})$/.exec(value)
  if(!key||!m)return false
  const age=Date.now()-Number(m[1])
  if(age< -60000||age>15*60000)return false
  return same(m[2],createHmac('sha256',key).update('panel1.'+m[1]).digest('hex'))
 }}
}
