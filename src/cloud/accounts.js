import {randomUUID} from 'node:crypto'
import {validName,seal,unseal,validateUserChange,userRow,activityInterval} from '../shared/accounts.js'
import {privateHeaders,parseUsers} from './auth.js'
import {subscriptionSchema,revokeLeases} from '../shared/subscription-store.js'
import {defaults,validPermissions,restricted,stalePermissions} from '../shared/permissions.js'

const schema=[
 `CREATE TABLE IF NOT EXISTS account_users (
  username TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK(state IN ('active','disabled','deleted')),
  credential TEXT,
  permissions TEXT,
  revision TEXT NOT NULL
)`,
 `CREATE TABLE IF NOT EXISTS account_activity (
  username TEXT PRIMARY KEY,
  lastMs INTEGER NOT NULL
)`
]
const activity=new WeakMap()

// Old databases pay the schema cost only when the table is missing.
async function query(db,run){
 try{return await run()}
 catch(e){
  if(/no such column: permissions\b/i.test(String(e.message))){
   try{await db.prepare('ALTER TABLE account_users ADD COLUMN permissions TEXT').run()}
   catch(error){if(!/duplicate column name: permissions\b/i.test(String(error.message)))throw error}
  }else{
   if(!/no such table: (?:main\.)?account_(?:users|activity)\b/i.test(String(e.message)))throw e
   for(const sql of schema)await db.prepare(sql).run()
  }
  return run()
 }
}

function credential(env,username,row,base){
 if(row?.state==='deleted')return null
 if(!row||row.credential===null)return base[username]
 return unseal(env.USERS_KEY||env.MUSIC_PASS,username,row.credential)
}
function account(db,user){
 return query(db,()=>db.prepare('SELECT state,credential,revision,permissions FROM account_users WHERE username=?').bind(user).first())
}
function permissions(row){
 if(row?.permissions==null)return defaults
 const value=JSON.parse(row.permissions)
 if(!validPermissions(value))throw Error('Invalid account permissions')
 return value
}

// Re-read the single override on every extra-user request. A disabled user
// must not keep access through an isolate-local cache or USERS_JSON fallback.
export async function accountIdentity(env,username){
 if(username==='lx')return {pass:env.MUSIC_PASS,permissions:defaults}
 if(!validName(username))return null
 const row=await account(env.DB,username)
 if(row&&row.state!=='active')return null
 return {pass:credential(env,username,row,parseUsers(env)),permissions:permissions(row),revision:row?.revision??null}
}

async function directory(env){
 const db=env.DB,base=parseUsers(env)
 const {results}=await query(db,()=>db.prepare('SELECT username,state,credential,permissions FROM account_users').all())
 const users=new Map(Object.keys(base).map(username=>[username,{enabled:true,needsReset:false}]))
 for(const row of results){
  if(!validName(row.username))continue
  if(row.state==='deleted')users.delete(row.username)
  else users.set(row.username,{enabled:row.state==='active',needsReset:!credential(env,row.username,row,base),permissions:permissions(row)})
 }
 return users
}

export async function activeUsers(env,capability){
 const rows=await directory(env)
 return [...rows].filter(([,row])=>row.enabled&&!row.needsReset&&row.permissions?.[capability]!==false).map(([username])=>username)
}

export function recordActivity(db,user,ctx){
 if(!db)return
 if(!activity.has(db))activity.set(db,new Map())
 const times=activity.get(db),now=Date.now()
 if(times.has(user)&&now-times.get(user)<activityInterval)return
 times.set(user,now)
 const write=query(db,()=>db.prepare(`INSERT INTO account_activity(username,lastMs) VALUES(?,?)
  ON CONFLICT(username) DO UPDATE SET lastMs=excluded.lastMs WHERE lastMs<=?`)
  .bind(user,now,now-activityInterval).run()).catch(()=>times.delete(user))
 if(ctx?.waitUntil)ctx.waitUntil(write)
 else return write
}

async function list(env,details){
 const db=env.DB,users=await directory(env)
 const playlists=await db.prepare('SELECT username,COUNT(*) AS n FROM user_playlists GROUP BY username').all()
 const counts=new Map(playlists.results.map(r=>[r.username,r.n]))
 const last=new Map()
 if(details){
  const {results}=await query(db,()=>db.prepare('SELECT username,lastMs FROM account_activity').all())
  for(const r of results)last.set(r.username,r.lastMs)
 }
 return [...users].map(([name,{enabled,needsReset,permissions}])=>userRow(name,counts.get(name)||0,details,enabled,needsReset,last.get(name),permissions))
}

export async function manageAccounts(env,data){
 const respond=(body,status=200)=>Response.json(body,{status,headers:privateHeaders})
 const fail=(message,status=400)=>respond({ok:false,message},status)
 const {action,username,newPassword}=data
 try{
  if(action==='listUsers')return respond({ok:true,users:await list(env,data.includeActivity===true)})
  if(!validName(username))return fail('用户名无效或主账号受保护')
  const db=env.DB,previous=await account(db,username)
  const exists=previous?previous.state!=='deleted':!!parseUsers(env)[username]
  const error=validateUserChange(data,exists)
  if(error)return fail(error)
  if(stalePermissions(data,permissions(previous)))return fail('权限已变更，请刷新列表后重试。',409)
  let state='active',value=null
  if(action==='deleteUser')state='deleted'
  else if(action==='setUserEnabled'||action==='setUserPermissions'){
   state=action==='setUserEnabled'?(data.enabled?'active':'disabled'):(previous?.state??'active')
   value=previous?.credential??null
  }else{
   if(previous?.state==='disabled')state='disabled'
   value=seal(env.USERS_KEY||env.MUSIC_PASS,username,newPassword)
  }
  // An admin may edit an account in a second tab between the read and write.
  const revision=randomUUID()
  let rights=defaults
  if(action==='setUserPermissions')rights=data.permissions
  else if(action!=='deleteUser'&&action!=='addUser')rights=permissions(previous)
  const stored=JSON.stringify(restricted(rights).permissions)??null
  const write=previous?
   db.prepare('UPDATE account_users SET state=?,credential=?,revision=?,permissions=? WHERE username=? AND revision=?')
    .bind(state,value,revision,stored,username,previous.revision):
   db.prepare('INSERT OR IGNORE INTO account_users(username,state,credential,revision,permissions) VALUES(?,?,?,?,?)')
    .bind(username,state,value,revision,stored)
  let result
  if(state==='active'&&rights.subscriptions)result=await write.run()
  else{
   // Older databases may have no subscriptions yet. Commit the revocation
   // and the account state together, conditional on winning the account edit.
   await db.prepare(subscriptionSchema[0]).run()
   const revoke=db.prepare(revokeLeases+' AND EXISTS(SELECT 1 FROM account_users WHERE username=? AND revision=?)')
    .bind(randomUUID(),username,username,revision)
   const results=await db.batch([write,revoke])
   result=results[0]
  }
  if(!(result.meta?.changes??result.changes))return fail('账号已被修改，请刷新后重试。',409)
  return respond({ok:true})
 }catch{return fail('账号操作暂时不可用，请稍后重试。',503)}
}
