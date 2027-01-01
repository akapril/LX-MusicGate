import test from 'node:test'
import assert from 'node:assert/strict'
import {adminHarness} from './admin-harness.mjs'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'

async function adminPage(t,cloud){
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e; t.skip('Playwright unavailable');return}
 const {send}=await adminHarness(t,cloud)
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:1280,height:850}})
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.setDefaultTimeout(5000)
 await page.route('**/*',async r=>{
  if(r.request().url().endsWith('/settings'))return r.fulfill({contentType:'text/html',body:cloud?cloudSettingsHtml():settingsPage('test')})
  if(!r.request().url().endsWith('/api/sources'))return r.abort()
  const data=r.request().postDataJSON()
  const {code,...json}=await send(data.action,data)
  await r.fulfill({status:code,json})
 })
 const login=async(user='lx')=>{
  await page.goto('https://admin.test/settings')
  await page.fill('input[autocomplete=username]',user)
  await page.fill('input[autocomplete^=current-]',user==='lx'?'admin-secret':'guest-pass')
  await page.click(cloud?'#loginBtn':'#connect')
  await page.waitForSelector('#logout')
 }
 const fits=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 await login()
 return {page,errors,fits,login,send}
}

for(const cloud of [false,true]){
 const side=cloud?'Cloud':'Node'
 test(side+' audit filters real changes and clears when switching to a guest at phone width',async t=>{
  const setup=await adminPage(t,cloud)
  if(!setup)return
  const {page,errors,login,send,fits}=setup
  await send('addUser',{username:'new_account',newPassword:'{{SECRET_saf3kxsv}}'})
  await send('setDisplaySettings',{display:null})
  await page.click('#tab-audit')
  await page.waitForSelector('#auditRows article')
  assert.match(await page.innerText('#auditRows'),/new_account/)
  await fits()
  await page.selectOption('#auditFilter','failed')
  assert.equal(await page.locator('#auditRows article').count(),1)
  assert.doesNotMatch(await page.innerText('#auditRows'),/new_account/)
  await page.setViewportSize({width:375,height:812})
  await fits()
  await page.click('#logout')
  await page.waitForSelector('#auditRows article',{state:'detached'})
  await login('guest')
  assert.ok(await page.isVisible('#tab-overview'))
  assert.ok(!await page.isVisible('#tab-audit'))
  assert.deepEqual(errors,[])
 })
 test(side+' saves daily mix and scheduler options on desktop and mobile, admin only',async t=>{
  const setup=await adminPage(t,cloud)
  if(!setup)return
  const {page,errors,login,send,fits}=setup
  await page.click('#tab-system')
  await page.waitForSelector('#recommendationSettings:not(:disabled)')
  assert.match(await page.innerText('label:has(#dailyEnabled)'),/每日推荐.*私人漫游/)
  assert.match(await page.innerText('#recommendationSettings'),/每 2 小时/)
  assert.equal(await page.inputValue('#dailyLimit'),'30')
  await page.fill('#dailyLimit','5')
  await page.click('#saveRecommendation')
  assert.match(await page.innerText('#recommendationStatus'),/预留/)
  await page.fill('#dailyPersonal','2')
  await page.locator('label:has(#dailyPool)').click()
  await page.click('#saveRecommendation')
  await page.waitForFunction(()=>document.querySelector('#recommendationStatus').textContent.includes('已保存'))
  assert.deepEqual((await send('getRecommendationSettings')).settings,
   {enabled:true,limit:5,personal:2,includeCharts:true,includePool:false})
  await fits()
  await page.setViewportSize({width:375,height:812})
  await page.click('#themeToggle')
  await page.selectOption('#chartMinutes','120')
  await page.selectOption('#poolHours','48')
  await page.locator('label:has(#scriptChecks)').click()
  await page.click('#saveMaintenance')
  await page.waitForFunction(()=>document.querySelector('#maintenanceStatus').textContent.includes('已保存'))
  assert.deepEqual((await send('getMaintenanceSettings')).settings,
   {chartMinutes:120,poolHours:48,subscriptionSync:true,scriptChecks:false})
  await fits()
  await login()
  await page.click('#menuToggle')
  await page.click('#tab-system')
  await page.waitForFunction(()=>document.querySelector('#dailyLimit').value==='5'&&document.querySelector('#chartMinutes').value==='120')
  await fits()
  await login('guest')
  assert.ok(!await page.isVisible('#tab-system'))
  assert.deepEqual(errors,[])
 })
}
