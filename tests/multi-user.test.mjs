import {openTab} from './settings-navigation.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {collection} from '../src/library/collection.mjs'
import cloudEntry from '../src/cloud/cloud-entry.js'
import {access} from '../src/settings/panel-auth.mjs'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'

const {default:worker}=await loadWorker()

const sha=s=>createHash('sha256').update(s).digest('hex')
const md5=s=>createHash('md5').update(s).digest('hex')

test('worker authenticates multiple users with isolated playlists, stars and history',async t=>{
 const passA=randomBytes(12).toString('hex')
 const passB=randomBytes(12).toString('hex')
 const dbA=collection(':memory:',{username:'lx'})
 const dbB=collection(':memory:',{username:'guest'})
 t.after(()=>{dbA.close();dbB.close()})
 const env={
  users:{lx:passA,guest:passB},
  collections:dbA,
  collectionsFor:u=>u==='guest'?dbB:dbA
 }
 const api=async(u,auth,action,params={})=>{
  const r=await worker.fetch(new Request('http://localhost/rest/'+action+'.view?'+new URLSearchParams({u,f:'json',...auth,...params})),env)
  return (await r.json())['subsonic-response']
 }

 // Auth checks: correct, wrong cross-user, MD5 token salt
 assert.equal((await api('lx',{p:passA},'ping')).status,'ok')
 assert.equal((await api('guest',{p:passB},'ping')).status,'ok')
 assert.equal((await api('guest',{p:passA},'ping')).error.code,40)
 const salt='s123'
 assert.equal((await api('guest',{t:md5(passB+salt),s:salt},'ping')).status,'ok')

 // getUser respects current user and blocks peeking at another user
 assert.equal((await api('guest',{p:passB},'getUser')).user.username,'guest')
 assert.equal((await api('guest',{p:passB},'getUser',{username:'lx'})).error.code,50)

 // Isolated playlists, stars and play history
 const created=await api('guest',{p:passB},'createPlaylist',{name:'Guest Only',songId:'s1'})
 assert.equal(created.playlist.owner,'guest')
 assert.equal((await api('guest',{p:passB},'getPlaylists')).playlists.playlist.length,1)
 assert.equal((await api('lx',{p:passA},'getPlaylists')).playlists.playlist.length,0)

 await api('guest',{p:passB},'star',{id:'s1'})
 assert.equal((await api('guest',{p:passB},'getStarred2')).starred2.song.length,1)
 assert.equal((await api('lx',{p:passA},'getStarred2')).starred2.song.length,0)

 await api('guest',{p:passB},'savePlayQueue',{id:'s1',current:'s1',position:'100'})
 assert.equal((await api('guest',{p:passB},'getPlayQueue')).playQueue.username,'guest')
 assert.equal((await api('lx',{p:passA},'getPlayQueue')).playQueue.entry.length,0)
})

test('cloud-entry supports both AUTH_HASH (lx) and AUTH_HASHES (extra users)',()=>{
 const env={
  AUTH_HASH:sha('lx:secretA'),
  AUTH_HASHES:sha('guest:secretB'),
  PANEL_KEY:'a'.repeat(64),
  PRIVATE_ORIGIN:'https://demo.example.ts.net:10443'
 }
 const req=auth=>new Request('https://settings.example.workers.dev/settings',{headers:auth?{Authorization:'Basic '+Buffer.from(auth).toString('base64')}:{}})
 const rLx=cloudEntry.fetch(req('lx:secretA'),env)
 assert.equal(rLx.status,200)
 const rGuest=cloudEntry.fetch(req('guest:secretB'),env)
 assert.equal(rGuest.status,200)
 const rBad=cloudEntry.fetch(req('guest:secretA'),env)
 assert.equal(rBad.status,401)
 const rNone=cloudEntry.fetch(req(),env)
 assert.equal(rNone.status,401)
})

test('private settings use the same username and password pair as Subsonic',()=>{
 const {check}=access(new Request('https://demo.example.ts.net:10443/api/sources'),{
  privateOrigin:'https://demo.example.ts.net:10443',users:{lx:'p1',guest:'p2'}
 })
 assert.equal(check('lx','p1'),true)
 assert.equal(check('guest','p2'),true)
 assert.equal(check('lx','p2'),false)
 assert.equal(check('guest','p1'),false)
 assert.equal(check('unknown','p1'),false)
 assert.equal(check('guest',''),false)
})

async function settingsBrowser(t){
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){
  if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e
  return t.skip('Provide a local Playwright installation')
 }
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 return browser
}

for(const cloud of [false,true])test((cloud?'cloud':'private')+' settings limit guests to personal playlists after admin logout',async t=>{
 const browser=await settingsBrowser(t)
 if(!browser)return
 const page=await browser.newPage({viewport:{width:375,height:812}})
 page.setDefaultTimeout(4000)
 const guestActions=[]
 const importAction=cloud?'importNetease':'importNeteasePlaylist'
 const html=cloud?cloudSettingsHtml():settingsPage('test')
 await page.route('**/*',async route=>{
  const req=route.request()
  if(req.url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:html})
  if(!req.url().endsWith('/api/sources'))return route.abort()
  const {u,action,next}=req.postDataJSON()
  if(u==='member'){
   guestActions.push(action)
   if(action==='read')return route.fulfill({json:{ok:true,user:u,admin:false}})
   if(action===importAction){
    if(!next)return route.fulfill({json:{ok:true,message:'已匹配 9 首',next:{offset:9,revision:'first'}}})
    assert.deepEqual(next,{offset:9,revision:'first'})
    return route.fulfill({json:{ok:true,message:'已导入到当前账号'}})
   }
   return route.fulfill({status:403,json:{ok:false}})
  }
  if(action==='read')return route.fulfill({json:{ok:true,user:u,admin:true,chartCount:3,
   config:{providers:['kw'],mode:'lx',name:'private-name',script:'private-script'},
   scripts:[{name:'private-name',sources:['kw']}],profile:{name:'private-name'}}})
  return route.fulfill({json:{ok:true,circuit:[],cache:{},logs:[{title:'private-track',at:1,ms:1,ok:true}]}})
 })
 await page.goto('https://example.test/settings')
 const login=async user=>{
  await page.fill('input[autocomplete=username]',user)
  await page.fill('input[autocomplete=current-password]','test-password')
  await page.click(cloud?'#loginBtn':'#connect')
  await page.waitForSelector('#logout')
 }
 await login('lx')
 const editor=cloud?'#script':'#code'
 assert.equal(await page.inputValue(editor),'private-script')
 await openTab(page,'diagnostics')
 await page.getByText('private-track').waitFor()
 await page.click('#logout')
 await login('member')
 assert.deepEqual(await page.locator('[role=tab]:visible').evaluateAll(tabs=>tabs.map(el=>el.id)),['tab-overview','tab-playlists'])
 assert.equal(await page.isVisible('#overview'),true)
 await openTab(page,'playlists')
 assert.equal(await page.isVisible('#poolInfo'),false)
 assert.equal(await page.inputValue(editor),'')
 assert.doesNotMatch(await page.locator('main').textContent(),/private-(name|track|script)/)
 await page.press('#tab-playlists','ArrowRight')
 assert.equal(await page.isVisible('#guestNote'),true)
 await page.press('#tab-overview','ArrowRight')
 await page.fill(cloud?'#wyInput':'#neteaseInput','123')
 await page.click(cloud?'#wyBtn':'#importNetease')
 await page.getByText('已导入到当前账号').waitFor()
 assert.deepEqual(guestActions,['read',importAction,importAction])
})

test('mobile admin changes immediately affect Subsonic and display settings',async t=>{
 const browser=await settingsBrowser(t)
 if(!browser)return
 const {createPanel}=await import('../src/settings/panel.mjs')
 const pass=randomBytes(12).toString('hex')
 const panel=createPanel({testing:true,pass,dataDir:new URL('./test-fixture/',import.meta.url)})
 const env={users:panel.users}
 const ping=async p=>{
  const response=await worker.fetch(new Request('http://localhost/rest/ping?'+new URLSearchParams({u:'member',p,f:'json'})),env)
  return (await response.json())['subsonic-response'].status
 }
 const page=await browser.newPage({viewport:{width:375,height:812}})
 page.setDefaultTimeout(6000)
 await page.route('**/*',async route=>{
  const req=route.request()
  const res=await panel.handle(new Request(req.url(),{method:req.method(),headers:req.headers(),body:req.postData()}))
  await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()})
 })
 await page.goto('http://127.0.0.1:18728/settings')
 const login=async(user,secret)=>{
  await page.fill('#signin [autocomplete=username]',user)
  await page.fill('#signin [autocomplete=current-password]',secret)
  await page.click('#connect')
 }
 assert.equal(await page.locator('#signin input:visible').count(),2)
 await login('unknown',pass)
 await page.waitForSelector('#loginmsg[data-kind=err]')
 assert.equal(await page.isVisible('#panel'),false)
 await login('lx',pass)
 await openTab(page,'users')
 await page.fill('#extraName','member')
 await page.fill('#extraPass','first-key')
 await page.click('#saveUser')
 await page.getByRole('button',{name:'重置密码'}).click()
 assert.equal(await ping('first-key'),'ok')
 await page.fill('#extraPass','second-key')
 await page.click('#saveUser')
 await page.waitForFunction(()=>!document.getElementById('extraName').readOnly)
 assert.equal(await ping('first-key'),'failed')
 assert.equal(await ping('second-key'),'ok')
 await page.click('#logout')
 assert.equal(await page.inputValue('#signin [autocomplete=username]'),'')
 assert.equal(await page.inputValue('#signin [autocomplete=current-password]'),'')
 await login('member','second-key')
 await openTab(page,'overview')
 assert.equal(await page.isVisible('#userCard'),false)
 assert.match(await page.textContent('#session'),/member/)
 await openTab(page,'playlists')
 assert.equal(await page.isVisible('#displayCard'),false)
 await page.click('#logout')
 await login('lx',pass)
 await openTab(page,'users')
 page.once('dialog',dialog=>dialog.accept())
 await page.getByRole('button',{name:'删除'}).click()
 await page.waitForFunction(()=>!document.getElementById('userList').textContent.includes('member'))
 assert.equal(await ping('second-key'),'failed')
 await openTab(page,'playlists')
 assert.equal(await page.locator('.chartOptions input').count(),16)
 await page.click('#displayCard > summary')
 await page.click('#chart-kw-new + span')
 await page.click('#includeChartsInPlaylists + span')
 assert.equal(await page.isChecked('#includePlaylistsInSearch'),true)
 await page.click('#includePlaylistsInSearch + span')
 await page.click('#saveDisplay')
 await page.waitForFunction(()=>document.getElementById('displayMessage').textContent.includes('已保存'))
 assert.equal(panel.display.includeChartsInPlaylists,false)
 assert.equal(panel.display.includePlaylistsInSearch,false)
 assert.equal(panel.display.enabledCharts.includes('chart-kw-new'),false)
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
})
