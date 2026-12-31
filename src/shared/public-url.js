const blockedHost=/^(?:localhost|.*\.local|.*\.internal|0\.\d+\.\d+\.\d+|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|169\.254\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[::1\])$/i

export function isSafePublicHttpUrl(value){
 if(typeof value!=='string'||value.length>4096||!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value))return false
 if(/[\s\u0000-\u001f\u007f\\]/.test(value))return false
 try{
  const u=new URL(value)
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return false
  if(blockedHost.test(u.hostname))return false
  if(!u.hostname.includes('.')&&!u.hostname.startsWith('['))return false
  return true
 }catch{return false}
}
