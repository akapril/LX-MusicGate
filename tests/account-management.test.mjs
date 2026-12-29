import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createHash,randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,statSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createPanel} from '../src/settings/panel.mjs'
import entry from '../src/cloud/cloud-entry.js'
import {loadWorker} from '../scripts/load-worker.mjs'

const {default:cloud}=await loadWorker('src/cloud/cloud-music-worker.js')
const {default:node}=await loadWorker()
const origin='https://console.private.ts.net:10443'
const panelOrigin='https://settings.test.workers.dev'
const random=()=>randomBytes(14).toString('hex')
const sha=s=>createHash('sha256').update(s).digest('hex')
const md5=s=>createHash('md5').update(s).digest('hex')

function fixture(t,platform){
 const main=random(),guest=random(),key=randomBytes(32).toString('hex')
 const dir=mkdtempSync(join(tmpdir(),'lx-account-'))
 const file=name=>join(dir,name)
 const env={MUSIC_PASS:main,USERS_JSON:JSON.stringify({guest}),USERS_KEY:random()}
 let sql,dispatch,reopen,panel,stored,rotate
 t.after(()=>{sql?.close();rmSync(dir,{recursive:true,force:true})})
 if(platform==='Cloud'){
  sql=new DatabaseSync(':memory:')
  sql.exec(readFileSync('cloud-schema.sql','utf8'))
  sql.exec('DROP TABLE IF EXISTS account_users; DROP TABLE IF EXISTS account_activity')
  sql.exec("INSERT INTO user_playlists(id,username,name,created,changed,entries) VALUES('p','guest','Example','','','[]')")
  const DB={batch:queries=>Promise.all(queries.map(q=>q.run())),prepare(query){
   const s=sql.prepare(query)
   function bind(...args){
    return {bind,first:async()=>s.get(...args),all:async()=>({results:s.all(...args)}),run:async()=>s.run(...args)}
   }
   return bind()
  }}
  reopen=()=>{env.DB={...DB}}
  dispatch=req=>cloud.fetch(req,env)
  stored=()=>JSON.stringify(sql.prepare('SELECT * FROM account_users').all())
  rotate=()=>{env.USERS_KEY=random()}
 }else{
  const old=process.env.USERS_JSON
  t.after(()=>{if(old===undefined)delete process.env.USERS_JSON;else process.env.USERS_JSON=old})
  process.env.USERS_JSON=env.USERS_JSON
  writeFileSync(file('panel-origin'),panelOrigin)
  writeFileSync(file('panel-key'),key)
  writeFileSync(file('users.json'),JSON.stringify({old:'legacy-user'}))
  reopen=()=>{
   panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass:main,
    collectionsFor:user=>({playlistCount:()=>Number(user==='guest')})})
  }
  dispatch=req=>req.url.includes('/rest/')?node.fetch(req,{users:panel.users,panel}):panel.handle(req)
  stored=()=>readFileSync(file('users.json'),'utf8')
  rotate=()=>unlinkSync(file('users.key'))
 }
 reopen()
 async function send(action,fields={},extra={},source=origin){
  const response=await dispatch(new Request(origin+'/api/sources',{method:'POST',
   headers:{'content-type':'application/json',origin:source},body:JSON.stringify({action,u:'lx',p:main,...fields,...extra})}))
  return {...await response.json(),status:response.status}
 }
 async function ping(u,p,token=false){
  const salt=random()
  const body=new URLSearchParams({u,...(token?{t:md5(p+salt),s:salt}:{p}),f:'json'})
  const response=await dispatch(new Request(origin+'/rest/ping.view',{method:'POST',body}))
  return (await response.json())['subsonic-response'].status
 }
 async function list(){
  const response=await send('listUsers',{includeActivity:true})
  assert.equal(response.status,200)
  return response.users
 }
 async function pair(user,pass){
  const auth=user+':'+pass
  const config={AUTH_HASH:sha('lx:'+main),AUTH_HASHES:sha(auth),PANEL_KEY:key,PRIVATE_ORIGIN:origin}
  const page=await entry.fetch(new Request(panelOrigin+'/settings',{headers:{Authorization:'Basic '+Buffer.from(auth).toString('base64')}}),config)
  return JSON.parse((await page.text()).match(/window.SETTINGS_AUTH=(\{[^}]+\})/)[1])
 }
 return {main,guest,env,send,ping,list,pair,reopen,stored,rotate,file,sql,users:()=>panel?.users}
}

test('Node rejects every attempt to write a new account with a damaged key',async t=>{
 const {send,file,reopen}=fixture(t,'Node')
 writeFileSync(file('users.key'),'broken')
 reopen()
 for(const username of ['first','second']){
  assert.equal((await send('addUser',{username,newPassword:random()})).status,500)
 }
})

for(const platform of ['Node','Cloud']){
 test(platform+' manages live accounts across restarts and preserves an environment account override after deletion',async t=>{
  const {send,ping,guest,reopen,list,stored,file}=fixture(t,platform)
  const username='guest',next=random()
  const find=async()=> (await list()).find(u=>u.username===username)
  if(platform==='Node')assert.equal(await ping('old','legacy-user'),'ok')
  assert.equal((await find()).enabled,true)
  assert.equal((await find()).playlists,1)
  assert.equal((await find()).lastActive,null)
  assert.equal(await ping(username,'wrong'),'failed')
  assert.equal((await find()).lastActive,null)
  assert.equal(await ping(username,guest,true),'ok')
  assert.ok(Date.parse((await find()).lastActive)>0)
  assert.equal((await send('setUserEnabled',{username,enabled:false})).status,200)
  reopen()
  assert.equal((await find()).enabled,false)
  assert.equal((await find()).playlists,1)
  assert.ok(Date.parse((await find()).lastActive)>0)
  assert.equal(await ping(username,guest,true),'failed')
  assert.equal((await send('read',{u:username,p:guest})).status,401)
  assert.equal((await send('resetUserPassword',{username,newPassword:next})).status,200)
  assert.equal(await ping(username,next),'failed','reset must not re-enable a disabled account')
  assert.equal((await send('setUserEnabled',{username,enabled:true})).status,200)
  reopen()
  assert.equal(await ping(username,guest),'failed')
  assert.equal(await ping(username,next,true),'ok')
  assert.equal((await send('read',{u:username,p:next})).status,200)
  assert.equal((await send('addUser',{username,newPassword:next})).status,400)
  assert.equal(stored().includes(next),false)
  assert.equal(stored().includes(guest),false)
  if(platform==='Node')assert.equal(statSync(file('users.key')).mode&0o777,0o600)
  assert.equal((await send('deleteUser',{username})).status,200)
  reopen()
  assert.equal(await find(),undefined)
  assert.equal(await ping(username,next,true),'failed')
  assert.equal(await ping(username,guest),'failed')
  assert.equal((await send('setUserEnabled',{username,enabled:true})).status,400)
  assert.equal((await send('addUser',{username,newPassword:next})).status,200)
  assert.equal((await find()).playlists,1)
 })
 test(platform+' validates changes and keeps credentials out of admin responses',async t=>{
  const {send,ping,guest,main,list,reopen,stored}=fixture(t,platform)
  const username='listener',newPassword=random()
  for(const action of ['addUser','deleteUser','resetUserPassword','setUserEnabled']){
   const data={username:'lx',enabled:false,newPassword}
   assert.equal((await send(action,data,{u:'guest',p:guest})).status,403)
   assert.equal((await send(action,data)).status,400)
  }
  for(const data of [{username:'../bad',newPassword},{username,newPassword:'short'},{username,newPassword:'a'.repeat(1025)}]){
   assert.equal((await send('addUser',data)).status,400)
  }
  const added=await send('addUser',{username,newPassword})
  assert.equal(added.status,200)
  assert.equal(stored().includes(newPassword),false)
  const json=JSON.stringify([added,await list()])
  for(const value of [newPassword,main,guest])assert.equal(json.includes(value),false)
  assert.equal((await send('setUserEnabled',{username,enabled:'false'})).status,400)
  reopen()
  assert.equal((await send('read',{u:username,p:newPassword})).status,200)
  assert.ok(Date.parse((await list()).find(u=>u.username===username).lastActive)>0)
  assert.equal(await ping(username,newPassword,true),'ok')
  assert.equal(await ping(username,'enc:'+Buffer.from(newPassword).toString('hex')),'ok')
 })
 test(platform+' changed encryption key fails closed until an administrator resets the affected login',async t=>{
  const {send,ping,guest,main,reopen,rotate,list}=fixture(t,platform)
  const username='guest',newPassword=random()
  assert.equal((await send('resetUserPassword',{username,newPassword})).status,200)
  rotate()
  reopen()
  assert.equal(await ping('lx',main),'ok')
  assert.equal(await ping(username,guest),'failed')
  assert.equal(await ping(username,newPassword),'failed')
  assert.equal((await list()).find(u=>u.username===username).needsReset,true)
  const next=random()
  assert.equal((await send('resetUserPassword',{username,newPassword:next})).status,200)
  reopen()
  assert.equal(await ping(username,next),'ok')
 })
}

test('Node rejects old paired grants and stale pairing credentials after a reset',async t=>{
 const {pair,send,guest}=fixture(t,'Node')
 const username='guest',newPassword=random()
 const auth=await pair(username,guest)
 const read=token=>send('read',token,{},panelOrigin)
 assert.equal((await read(auth)).status,200)
 await send('setUserEnabled',{username,enabled:false})
 assert.equal((await read(auth)).status,401)
 await send('setUserEnabled',{username,enabled:true})
 assert.equal((await send('resetUserPassword',{username,newPassword})).status,200)
 assert.equal((await read(auth)).status,401)
 assert.equal((await read(await pair(username,guest))).status,401)
 assert.equal((await read(await pair(username,newPassword))).status,200)
})
