import {createHash,timingSafeEqual} from 'node:crypto'

export const privateHeaders={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}
export const md5Hex=value=>createHash('md5').update(value).digest('hex')
export const safeEq=(a,b)=>{
 const ha=createHash('sha256').update(String(a)).digest()
 const hb=createHash('sha256').update(String(b)).digest()
 return timingSafeEqual(ha,hb)
}

export function parseUsers(env){
 const users=Object.create(null)
 if(env?.MUSIC_PASS)users.lx=String(env.MUSIC_PASS)
 if(typeof env?.USERS_JSON==='string'&&env.USERS_JSON.trim()){
  try{
   const extra=JSON.parse(env.USERS_JSON)
   if(extra&&typeof extra==='object'){
    for(const [k,v] of Object.entries(extra)){
     if(/^[a-zA-Z0-9_-]{1,32}$/.test(k)&&k!=='lx'&&typeof v==='string'&&v.length>=4)users[k]=v
    }
   }
  }catch{}
 }
 return users
}
