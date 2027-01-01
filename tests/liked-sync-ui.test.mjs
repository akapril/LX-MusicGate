import test from 'node:test'
import assert from 'node:assert/strict'
import {openTab} from './settings-navigation.mjs'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' lets each account control liked playlist sync and rolls back failed changes',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){
  if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e
  return t.skip('Provide a local Playwright installation')
 }
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:375,height:812}})
 page.setDefaultTimeout(4500)
 const calls=[],errors=[],pending=Promise.withResolvers()
 let failRead=true,failSave=true
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/*',async route=>{
  const req=route.request()
  if(req.url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:cloud?cloudSettingsHtml():settingsPage('test'),
   headers:cloud?{}:{'Content-Security-Policy':"default-src 'none'; style-src 'nonce-test'; script-src 'nonce-test'; connect-src 'self'"}})
  if(!req.url().endsWith('/api/sources'))return route.abort()
  const {u,action,enabled}=req.postDataJSON()
  if(action==='read')return route.fulfill({json:{ok:true,user:u,admin:u==='lx',scripts:[],config:{providers:['kw'],mode:'lx',script:''}}})
  calls.push({u,action,enabled})
  if(action==='readLikedSync'&&!failRead)return route.fulfill({json:{ok:true,enabled:u==='guest'}})
  if(action==='saveLikedSync'){
   await pending.promise
   if(!failSave)return route.fulfill({json:{ok:true,enabled}})
  }
  return route.fulfill({status:503,json:{ok:false,message:'服务暂不可用'}})
 })
 const login=async user=>{
  await page.fill('input[autocomplete=username]',user)
  await page.fill('input[autocomplete^=current-]','test-session')
  await page.click(cloud?'#loginBtn':'#connect')
  await openTab(page,'playlists')
 }
 const card=page.locator('#playlists #likedSyncCard')
 const toggle=card.getByRole('switch')
 const ready=()=>card.locator('input:enabled').waitFor()
 await page.goto('https://example.test/settings')
 await login('guest')
 assert.equal(await card.isVisible(),true)
 assert.deepEqual(calls,[])
 await card.locator('summary').click()
 await card.getByText('服务暂不可用').waitFor()
 assert.equal(await toggle.isDisabled(),true)
 failRead=false
 await card.getByRole('button',{name:'重试'}).click()
 await ready()
 assert.equal(await toggle.isChecked(),true)
 assert.deepEqual(calls.at(-1),{u:'guest',action:'readLikedSync',enabled:undefined})
 const saving=page.waitForRequest(req=>req.url().endsWith('/api/sources')&&req.postDataJSON().action==='saveLikedSync')
 await card.locator('.switch').click()
 await saving
 assert.equal(await toggle.isDisabled(),true)
 pending.resolve()
 await ready()
 assert.equal(await toggle.isChecked(),true)
 assert.match(await card.getByRole('status').innerText(),/服务暂不可用/)
 failSave=false
 await card.locator('.switch').click()
 await ready()
 assert.equal(await toggle.isChecked(),false)
 assert.deepEqual(calls.at(-1),{u:'guest',action:'saveLikedSync',enabled:false})
 await card.locator('.switch').click()
 await ready()
 assert.equal(await toggle.isChecked(),true)
 assert.deepEqual(calls.at(-1),{u:'guest',action:'saveLikedSync',enabled:true})
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 await page.click('#logout')
 await page.waitForSelector(cloud?'#loginCard':'#login')
 assert.equal(await card.locator('input').isChecked(),false)
 assert.equal(await card.locator('[role=status]').textContent(),'')
 await login('lx')
 await card.locator('summary').click()
 await ready()
 assert.equal(await toggle.isChecked(),false)
 assert.deepEqual(calls.at(-1),{u:'lx',action:'readLikedSync',enabled:undefined})
 failRead=true
 await card.locator('summary').click()
 await card.locator('summary').click()
 await card.getByText('服务暂不可用').waitFor()
 assert.equal(await toggle.isDisabled(),true)
 assert.deepEqual(errors,[])
})
