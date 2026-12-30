import {readFileSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {defaults,validPermissions,restricted,stalePermissions} from '../shared/permissions.js'
import {validName,activityInterval,seal,unseal,validateUserChange,userRow} from '../shared/accounts.js'

export function localAccounts({dataDir,pass,testing,atomic}){
 const file=new URL('users.json',dataDir)
 const keyFile=new URL('users.key',dataDir)
 const activityFile=new URL('users-active.json',dataDir)
 const users=Object.assign(Object.create(null),{lx:pass})
 const saved=Object.create(null),environment=Object.create(null)
 const last=new Map()
 const permissions=name=>saved[name]?.permissions??defaults
 let writable=true,key
 function secret(create){
  if(key)return key
  if(testing)return key=randomBytes(32)
  try{
   const bytes=readFileSync(keyFile)
   if(bytes.length!==32)throw Error('Invalid user encryption key')
   key=bytes
  }
  catch(error){
   if(error.code!=='ENOENT')throw error
   if(!create)return null
   const value=randomBytes(32)
   writeFileSync(keyFile,value,{mode:0o600,flag:'wx',flush:true})
   key=value
  }
  return key
 }
 function credential(name){
  const row=saved[name]
  if(row===null)return null
  if(typeof row==='string')return row
  if(row?.credential)return unseal(secret(false),name,row.credential)
  return environment[name]
 }
 function apply(name){
  delete users[name]
  if(saved[name]?.enabled===false)return
  const value=credential(name)
  if(value)users[name]=value
 }
 if(!testing){
  try{
   for(const [name,value] of Object.entries(JSON.parse(process.env.USERS_JSON||'{}'))){
    if(validName(name)&&typeof value==='string'&&value.length>=4)environment[name]=value
   }
  }catch{}
  try{
   const rows=JSON.parse(readFileSync(file,'utf8'))
   if(!rows||typeof rows!=='object'||Array.isArray(rows))throw Error()
   for(const [name,value] of Object.entries(rows)){
    if(!validName(name))continue
    if(value===null||typeof value==='string'&&value.length>=4||
      typeof value?.enabled==='boolean'&&(value.permissions===undefined||validPermissions(value.permissions))&&
       (value.credential===null||typeof value.credential==='string'&&value.credential)){
     saved[name]=value
    }else throw Error('Invalid user record')
   }
  }catch(error){writable=error.code==='ENOENT'}
  // A broken override file must not reinstate disabled environment accounts.
  if(writable)for(const name of new Set([...Object.keys(environment),...Object.keys(saved)])){
   try{apply(name)}catch{delete users[name]}
  }
  try{
   for(const [name,value] of Object.entries(JSON.parse(readFileSync(activityFile,'utf8')))){
    if((validName(name)||name==='lx')&&Number.isSafeInteger(value)&&value>0&&value<=Date.now())last.set(name,value)
   }
  }catch{}
 }
 function recordActivity(username){
  const now=Date.now()
  if(last.has(username)&&now-last.get(username)<activityInterval)return
  last.set(username,now)
  if(!testing)try{atomic(activityFile,Object.fromEntries(last))}catch{console.warn('Unable to update user activity')}
 }
 function manage(data,accountCollection,send,fail){
  if(!writable)return fail('账号文件不可读，请检查后重启',500)
  if(data.action==='listUsers'){
   const names=new Set([...Object.keys(users),...Object.keys(saved).filter(name=>saved[name]!==null)])
   const rows=[]
   for(const username of names){
    let playlists=null
    try{playlists=accountCollection(username)?.playlistCount?.()||0}catch{}
    const enabled=saved[username]?.enabled!==false
    rows.push(userRow(username,playlists,data.includeActivity===true,enabled,enabled&&!users[username],last.get(username),permissions(username)))
   }
   return send({ok:true,users:rows})
  }
  const {username,action,newPassword}=data
  const exists=!!users[username]||saved[username]!=null
  const error=validateUserChange(data,exists)
  if(error)return fail(error)
  if(stalePermissions(data,permissions(username)))return fail('权限已变更，请刷新列表后重试。',409)
  try{
   const current=saved[username]
   let next=null
   if(action==='setUserEnabled'||action==='setUserPermissions'){
    const legacy=typeof current==='string'?current:!current&&!environment[username]?users[username]:null
    next={enabled:action==='setUserEnabled'?data.enabled:current?.enabled!==false,
     credential:legacy?seal(secret(true),username,legacy):current?.credential||null}
   }else if(action!=='deleteUser'){
    next={enabled:current?.enabled!==false,credential:seal(secret(true),username,newPassword)}
   }
   if(next)Object.assign(next,restricted(action==='setUserPermissions'?data.permissions:permissions(username)))
   if(!next?.enabled||next.permissions?.subscriptions===false){
    // A damaged library cannot be a reason to leave a login enabled.
    try{accountCollection(username)?.subscriptions?.revoke()}catch{console.warn('Subscription lease reset failed')}
   }
   if(!testing)atomic(file,{...saved,[username]:next})
   saved[username]=next
   apply(username)
   return send({ok:true})
  }catch{return fail('账号保存失败，请检查文件和密钥',500)}
 }
 function guardImport(name){
  const before=saved[name]
  return ()=>!!users[name]&&saved[name]===before&&permissions(name).import
 }
 return {users,recordActivity,manage,permissions,guardImport}
}
