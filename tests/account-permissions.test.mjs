import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {collection} from '../src/library/collection.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'
import {cloudSubscriptions} from '../src/cloud/subscriptions.js'
import {openTab} from './settings-navigation.mjs'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'

const {default:node}=await loadWorker()
const {default:cloud}=await loadWorker('src/cloud/cloud-music-worker.js')
const all={import:true,subscriptions:true,backup:true,download:true}
const none={import:false,subscriptions:false,backup:false,download:false}
const username='guest'
const origin='https://example.org'
function fixture(t,remote){
 const env={MUSIC_PASS:'fixture',USERS_JSON:'{"guest":"fixture"}'}
 const dir=mkdtempSync(join(tmpdir(),'lx-permissions-'))
 const stores={},file=join(dir,'guest.db')
 let sql,dispatch,restart
 if(remote){
  sql=new DatabaseSync(':memory:')
  sql.exec(readFileSync('cloud-schema.sql','utf8'))
  // Pre-permissions D1 with an existing environment override.
  sql.exec(`DROP TABLE account_users;
   CREATE TABLE account_users(username TEXT PRIMARY KEY,state TEXT NOT NULL,credential TEXT,revision TEXT NOT NULL);
   INSERT INTO account_users VALUES('guest','active',NULL,'before')`)
  restart=()=>{env.DB={
   prepare(query){
    const s=sql.prepare(query)
    function bind(...args){
     return {bind,first:async()=>s.get(...args),all:async()=>({results:s.all(...args)}),
      run:async()=>query.startsWith('SELECT')?{results:s.all(...args)}:s.run(...args)}
    }
    return bind()
   },batch:stmts=>Promise.all(stmts.map(s=>s.run()))
  }}
  dispatch=req=>cloud.fetch(req,env)
 }else{
  const prev=process.env.USERS_JSON
  t.after(()=>{if(prev===undefined)delete process.env.USERS_JSON;else process.env.USERS_JSON=prev})
  process.env.USERS_JSON=env.USERS_JSON
  writeFileSync(join(dir,'users.json'),'{"old":"legacy-pass"}')
  for(const u of ['lx','guest','old'])stores[u]=collection(join(dir,u+'.db'),{username:u})
  sql=new DatabaseSync(file)
  restart=()=>{
   const panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass:'fixture',collectionsFor:u=>stores[u]})
   dispatch=req=>req.url.includes('/rest/')?node.fetch(req,{users:panel.users,panel}):panel.handle(req)
  }
 }
 t.after(()=>{sql.close();for(const s of Object.values(stores))s.close();rmSync(dir,{recursive:true,force:true})})
 restart()
 const api=async(action,fields={},u='lx',p='fixture')=>{
  const r=await dispatch(new Request(origin+'/api/sources',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({u,p,action,...fields})}))
  return {...await r.json(),code:r.status}
 }
 const subsonic=async(action,u=username,p='fixture')=>{
  const r=await dispatch(new Request(origin+'/rest/'+action+'.view',{method:'POST',body:new URLSearchParams({u,p,f:'json',id:'missing'})}))
  return (await r.json())['subsonic-response']
 }
 const change=(permissions,who=username)=>api('setUserPermissions',{username:who,permissions})
 return {api,subsonic,change,restart,sql,env}
}

for(const remote of [false,true]){
 const side=remote?'Cloud':'Node'
 test(side+' only the administrator can grant exactly four personal permissions',async t=>{
  const {api,change}=fixture(t,remote)
  assert.equal((await api('setUserPermissions',{username,permissions:none},username)).code,403)
  for(const who of ['lx','unknown','../bad',['guest']])assert.equal((await change(none,who)).code,400)
  for(const value of [null,[],{},'admin',{...all,admin:true},{...all,backup:1},{...all,download:'false'}]){
   assert.equal((await change(value)).code,400)
  }
  assert.equal((await api('read',{},username)).permissions,undefined)
  if(!remote){
   assert.equal((await change(none,'old')).code,200)
   assert.deepEqual((await api('read',{},'old','legacy-pass')).permissions,none)
  }
 })
 test(side+' stale admin tabs cannot silently re-enable another restricted feature',async t=>{
  const {api,change}=fixture(t,remote)
  assert.equal((await change({...all,subscriptions:false})).code,200)
  const stale={username,permissions:{...all,backup:false},expectedPermissions:all}
  assert.equal((await api('setUserPermissions',stale)).code,409)
  assert.deepEqual((await api('read',{},username)).permissions,{...all,subscriptions:false})
 })
 test(side+' persists permissions through restart, password reset and suspension, clears them on recreation',async t=>{
  const {api,change,subsonic,restart}=fixture(t,remote)
  assert.equal((await subsonic('getUser')).user.downloadRole,true)
  assert.equal((await change(none)).code,200)
  assert.equal((await api('setUserEnabled',{username,enabled:false})).code,200)
  assert.equal((await api('resetUserPassword',{username,newPassword:'replaced'})).code,200)
  restart()
  const row=(await api('listUsers',{includeActivity:true})).users.find(r=>r.username===username)
  assert.deepEqual(row.permissions,none)
  assert.equal(row.enabled,false)
  assert.equal((await api('setUserEnabled',{username,enabled:true})).code,200)
  restart()
  assert.deepEqual((await api('read',{},username,'replaced')).permissions,none)
  assert.equal((await subsonic('getUser',username,'replaced')).user.downloadRole,false)
  assert.equal((await api('deleteUser',{username})).code,200)
  assert.equal((await api('addUser',{username,newPassword:'fixture'})).code,200)
  assert.equal((await api('read',{},username)).permissions,undefined)
  assert.equal((await subsonic('getUser')).user.downloadRole,true)
 })
 test(side+' denies restricted actions before calling the provider and without disabling streaming',async t=>{
  const {api,change,subsonic}=fixture(t,remote)
  assert.equal((await change(none)).code,200)
  const actions=['exportBackup','previewBackup','restoreBackup','listSubscriptions','subscribePlaylist','syncSubscription',
   'unsubscribePlaylist','pauseSubscription','resumeSubscription',...(remote?['importNetease']:['listNeteasePlaylists','importNeteasePlaylist'])]
  for(const action of actions){
   assert.equal((await api(action,{admin:true,permissions:all},username)).code,403,action)
  }
  assert.equal((await subsonic('getUser')).user.streamRole,true)
  assert.equal((await subsonic('download')).error.code,50)
  assert.equal((await subsonic('getUser','lx')).user.downloadRole,true)
  assert.equal((await change({...all,import:false})).code,200)
  assert.equal((await api('listSubscriptions',{},username)).code,200)
  const {backup}=await api('exportBackup',{},username)
  assert.ok(backup)
  assert.equal((await api('previewBackup',{backup},username)).code,200)
  backup.playlists.push({id:'list',name:'old',entries:[],shared:0,comment:'',created:backup.createdAt,changed:backup.createdAt,importKey:null})
  for(const action of ['previewBackup','restoreBackup']){
   assert.equal((await api(action,{backup,confirm:true},username)).code,403)
  }
  assert.equal((await api('exportBackup',{},username)).backup.playlists.length,0)
  assert.equal((await change(all)).code,200)
  assert.equal((await api('restoreBackup',{backup,confirm:true},username)).code,200)
 })
 test(side+' subscription restrictions revoke active leases and block admin task dispatch until re-enabled',async t=>{
  const {api,change,sql}=fixture(t,remote)
  const summary=JSON.stringify({id:'45',taskId:'stable',status:'ready',name:'private'})
  sql.prepare("INSERT INTO playlist_subscriptions(username,sourceId,revision,leaseUntil,summary) VALUES('guest','45','prior',?,?)")
   .run(Date.now()+30000,summary)
  const tasks=async()=>(await api('listTasks')).tasks.filter(row=>row.owner===username)
  const [before]=await tasks()
  assert.ok(before)
  assert.equal((await change({...all,subscriptions:false})).code,200)
  assert.deepEqual(await tasks(),[])
  for(const action of ['pauseTask','resumeTask','runTask'])assert.equal((await api(action,{id:before.id})).code,404)
  const item=sql.prepare("SELECT revision,leaseUntil,summary FROM playlist_subscriptions WHERE username='guest'").get()
  assert.equal(item.summary,summary)
  assert.equal(item.leaseUntil,0)
  assert.notEqual(item.revision,'prior')
  assert.equal((await change(all)).code,200)
  assert.equal((await tasks())[0].id,before.id)
 })
}

test('a queued Cloud subscription cannot claim a stale snapshot after permission revocation',async t=>{
 const {api,change,env}=fixture(t,true)
 assert.equal((await api('listSubscriptions',{},username)).code,200)
 const {store}=await cloudSubscriptions(env.DB,username)
 await store.add('333')
 assert.equal((await change({...all,subscriptions:false})).code,200)
 assert.equal(await store.claim('333',true),null)
 assert.equal(await store.add('444'),0)
 assert.equal(await store.pause('333',true),0)
 await store.remove('333')
 assert.equal((await store.list()).length,1)
})

for(const remote of [false,true])test((remote?'Cloud':'Node')+' mobile admin can restrict guest controls without changing playback',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){
  if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e
  return t.skip('Provide a local Playwright installation')
 }
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:375,height:812}})
 page.setDefaultTimeout(6000)
 const {api}=fixture(t,remote),errors=[]
 const html=remote?cloudSettingsHtml():settingsPage('test')
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/*',async route=>{
  const req=route.request()
  if(req.url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:html})
  if(!req.url().endsWith('/api/sources'))return route.abort()
  const {action,u,p,...fields}=req.postDataJSON()
  const {code,...result}=await api(action,fields,u,p)
  return route.fulfill({status:code,json:result})
 })
 await page.goto(origin+'/settings')
 const login=async u=>{
  await page.fill('input[autocomplete=username]',u)
  await page.fill('input[autocomplete=current-password]','fixture')
  await page.click(remote?'#loginBtn':'#connect')
  await page.waitForSelector('#logout')
 }
 await login('lx')
 await openTab(page,'users')
 await page.locator('#userList').getByText('guest',{exact:true}).waitFor()
 const row=page.locator('#userList article').filter({hasText:'guest'})
 const button=label=>row.getByRole('button',{name:label,exact:true})
 assert.equal(await button('权限').count(),1)
 await button('权限').click()
 for(const key of ['歌单导入','备份与恢复','下载']){
  await row.locator('label').getByText(key,{exact:true}).click()
 }
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await button('保存权限').click()
 await button('保存权限').waitFor({state:'hidden'})
 assert.deepEqual((await api('read',{},username)).permissions,{...none,subscriptions:true})
 await page.click('#logout')
 await login(username)
 await page.waitForSelector('#guestNote')
 assert.equal(await page.isVisible('#guestNote [data-go=playlists]'),false)
 assert.equal(await page.isVisible('#openBackup'),false)
 assert.equal(await page.isVisible('#openSubscriptions'),true)
 await openTab(page,'playlists')
 assert.equal(await page.isVisible('#backupCard'),false)
 assert.equal(await page.isVisible(remote?'#wyBtn':'#importNetease'),false)
 assert.equal(await page.isVisible('#subscribePlaylist'),true)
 assert.equal(await page.isVisible('#mySubscriptions'),true)
 assert.deepEqual(errors,[])
})
