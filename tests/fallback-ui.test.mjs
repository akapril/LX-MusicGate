import test from 'node:test'
import assert from 'node:assert/strict'
import {settingsPage} from '../src/settings/settings-page.js'
import {openTab} from './settings-navigation.mjs'

test('mobile fallback controls require preview, permit pause and clear on logout',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e;return t.skip('Playwright unavailable')}
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:375,height:812}})
 page.setDefaultTimeout(3000)
 const status={cooldowns:[{source:'tx',until:Date.now()+1800000}],learn:true,auto:false,available:true,list:null,paused:false,checked:0,added:0,used:0,limit:200,errors:0}
 const actions=[]
 await page.route('**/*',route=>{
  const req=route.request()
  if(req.url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:settingsPage('test')})
  const {action,id,paused,auto}=req.postDataJSON()
  if(action==='read')return route.fulfill({json:{ok:true,user:'guest',admin:false,scripts:[],fallbackFill:true}})
  if(action.startsWith('fallback'))actions.push(action)
  if(action==='fallbackSave')status.auto=auto
  if(action==='fallbackStart')status.list=id
  if(action==='fallbackPause')status.paused=paused
  return route.fulfill({json:{ok:true,status,lists:[{id:'a',name:'歌单'.repeat(60)}],preview:{total:10,covered:4,pending:6}}})
 })
 await page.goto('https://example.test/settings')
 await page.fill('input[autocomplete=username]','guest')
 await page.fill('input[autocomplete^=current-]','fixture')
 await page.click('#connect')
 await openTab(page,'playlists')
 assert.equal(await page.locator('#fillCard').count(),1)
 await page.click('#fillCard summary')
 await page.waitForSelector('#fillPreview:enabled')
 assert.equal(await page.isDisabled('#fillStart'),true)
 assert.match(await page.textContent('#fillState'),/QQ音乐.*限流.*恢复/)
 status.cooldowns=[]
 await page.click('label:has(#fillAuto)')
 await page.click('#fillPreview')
 await page.waitForSelector('#fillStart:enabled')
 assert.match(await page.textContent('#fillResult'),/待补齐 6/)
 assert.doesNotMatch(await page.textContent('#fillState'),/限流/)
 await page.click('#fillStart')
 await page.click('#fillPause')
 await page.waitForSelector('#fillPause:text("继续")')
 assert.deepEqual(actions,['fallbackLists','fallbackSave','fallbackPreview','fallbackStart','fallbackPause'])
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 await page.click('#logout')
 assert.equal(await page.locator('#fillList option').count(),0)
})
