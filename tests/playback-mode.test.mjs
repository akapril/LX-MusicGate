import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {createPanel} from '../src/settings/panel.mjs'
import {collection} from '../src/library/collection.mjs'
import {settingsPage} from '../src/settings/settings-page.js'
import {openTab} from './settings-navigation.mjs'

test('auto playback survives restart and a local admin backup round trip',async t=>{
 const root=mkdtempSync(join(tmpdir(),'lx-auto-'))
 const db=collection(':memory:',{recommendations:true})
 t.after(()=>{db.close();rmSync(root,{recursive:true,force:true})})
 const start=()=>createPanel({pass:'demo-login',dataDir:pathToFileURL(root+'/'),collections:db,localLibrary:{tracks:()=>[]}})
 let panel=start()
 const call=(action,fields={})=>panel.handle(new Request('http://localhost/api/sources',{method:'POST',
  headers:{'content-type':'application/json'},body:JSON.stringify({action,u:'lx',p:'demo-login',...fields})})).then(r=>r.json())
 const script="lx.on('request',()=>{});lx.send('inited',{sources:{kw:{actions:['musicUrl'],qualitys:['128k']}}})"
 assert.equal((await call('save',{config:{mode:'lx',quality:'auto',providers:['kw'],script}})).ok,true)
 const change=mode=>call('setLXStream',{enabled:true,mode})
 assert.equal((await change('auto')).lxStreamMode,'auto')
 panel=start()
 assert.equal((await call('read')).lxStreamMode,'auto')
 const {backup}=await call('exportBackup')
 assert.equal(backup.settings.streamMode,'auto')
 assert.equal((await change('redirect')).lxStreamMode,'redirect')
 assert.equal((await call('restoreBackup',{backup,confirm:true,restoreSettings:true})).ok,true)
 assert.equal((await change('unsupported')).ok,false)
 assert.equal((await call('read')).lxStreamMode,'auto')
})

test('mobile mode changes retain enabled state on failed save',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e;return t.skip('Provide Playwright')}
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:375,height:810}})
 page.setDefaultTimeout(3500)
 const calls=[]
 await page.route('**/*',async route=>{
  if(route.request().url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:settingsPage('test')})
  if(!route.request().url().endsWith('/api/sources'))return route.abort()
  const {action,enabled,mode}=route.request().postDataJSON()
  if(action==='read')return route.fulfill({json:{ok:true,admin:true,config:{mode:'lx',quality:'auto',providers:['kw'],script:'test'},scripts:[],lxStreamAvailable:true,lxStream:true,lxStreamMode:'auto'}})
  if(action==='setLXStream'){
   calls.push([enabled,mode])
   if(mode==='redirect')return route.fulfill({status:400,json:{ok:false,message:'保存失败'}})
   return route.fulfill({json:{ok:true,lxStream:enabled,lxStreamMode:mode}})
  }
  return route.fulfill({json:{ok:true,tasks:[],users:[],logs:[],subscriptions:[]}})
 })
 await page.goto('https://mode.test/settings')
 await page.fill('input[autocomplete=username]','lx')
 await page.fill('input[autocomplete^=current-]','demo-login')
 await page.click('#connect')
 await openTab(page,'sources')
 const choice=page.locator('#lxStreamMode')
 assert.equal(await choice.inputValue(),'auto')
 await choice.selectOption('redirect')
 await page.waitForFunction(()=>document.getElementById('lxStreamMessage').textContent.includes('保存失败'))
 assert.equal(await choice.inputValue(),'auto')
 assert.equal(await page.isChecked('#lxStream'),true)
 await choice.selectOption('proxy')
 await page.waitForFunction(()=>!document.getElementById('editing').disabled)
 await choice.selectOption('auto')
 await page.waitForFunction(()=>!document.getElementById('editing').disabled)
 assert.deepEqual(calls,[[true,'redirect'],[true,'proxy'],[true,'auto']])
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
})
