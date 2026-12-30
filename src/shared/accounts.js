import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {validPermissions,restricted} from './permissions.js'

export const userActions=['listUsers','addUser','deleteUser','resetUserPassword','setUserEnabled','setUserPermissions']
export const validName=name=>typeof name==='string'&&/^[a-z0-9_-]{1,32}$/i.test(name)&&name!=='lx'
export const activityInterval=5*60*1000

// Subsonic clients choose their own salt. Validating the protocol token needs
// the original credential. Bind each encrypted record to its owner.
function derive(secret,nonce){
 if(!secret)throw Error('Missing user encryption key')
 return Buffer.from(hkdfSync('sha256',secret,nonce,'LX-MusicGate user v1',32))
}
export function seal(secret,username,pass){
 const nonce=randomBytes(12)
 const cipher=createCipheriv('aes-256-gcm',derive(secret,nonce),nonce)
 cipher.setAAD(Buffer.from(username))
 const body=Buffer.concat([cipher.update(pass,'utf8'),cipher.final()])
 return Buffer.concat([nonce,cipher.getAuthTag(),body]).toString('base64')
}
export function unseal(secret,username,value){
 try{
  const bytes=Buffer.from(value,'base64'),nonce=bytes.subarray(0,12)
  const cipher=createDecipheriv('aes-256-gcm',derive(secret,nonce),nonce)
  cipher.setAAD(Buffer.from(username))
  cipher.setAuthTag(bytes.subarray(12,28))
  return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8')
 }catch{return null}
}

export function validateUserChange({action,username,newPassword,enabled,permissions},exists){
 if(!validName(username))return '用户名无效或主账号受保护'
 if(action==='addUser'?exists:!exists)return exists?'用户已存在':'用户不存在'
 if(action==='setUserEnabled'&&typeof enabled!=='boolean')return '账号状态无效'
 if(action==='setUserPermissions'&&!validPermissions(permissions))return '账号权限无效'
 if(['addUser','resetUserPassword'].includes(action)&&
   (typeof newPassword!=='string'||newPassword.length<6||newPassword.length>1024))return '密码长度应为 6 至 1024 位'
}

export function userRow(username,playlists,details,enabled,needsReset,lastMs,permissions){
 const row={username,primary:username==='lx',playlists}
 if(details)Object.assign(row,{enabled,needsReset,lastActive:lastMs?new Date(lastMs).toISOString():null,...restricted(permissions)})
 return row
}
