import test from 'node:test'
import assert from 'node:assert/strict'
import {settingsStyles,userCard,displayCard,managementJs} from '../src/settings/settings-components.js'

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' account controls show status, change users and clear pending fields on logout',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){
  if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e
  return t.skip('Provide a local Playwright installation')
 }
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:375,height:812}})
 page.setDefaultTimeout(4000)
 const calls=[],errors=[]
 const users=[{username:'lx',primary:true,playlists:1,enabled:true,lastActive:'2026-12-29T08:01:00Z'}]
 page.on('pageerror',e=>errors.push(e.message))
 page.on('dialog',dialog=>dialog.accept())
 await page.exposeFunction('manage',async(action,fields)=>{
  calls.push({action,...fields})
  const row=users.find(user=>user.username===fields?.username)
  if(action==='listUsers')return {ok:true,users}
  if(action==='addUser')users.push({username:fields.username,enabled:true,playlists:0})
  if(action==='setUserEnabled')row.enabled=fields.enabled
  if(action==='deleteUser')users.splice(users.indexOf(row),1)
  return {ok:true}
 })
 await page.setContent(`<style>${settingsStyles}</style><main class="wrap">
  ${userCard(cloud)}${displayCard}
  </main><script>${managementJs}
  const login=bindManagement(manage,${cloud})
  login({admin:true,display:{enabledCharts:[]}})</script>`)
 const list=page.locator('#userList')
 await list.getByText(/主账号/).first().waitFor()
 assert.equal(calls[0].includeActivity,true)
 assert.match(await list.innerText(),/最后活跃.*2026/)
 assert.equal(await list.locator('button').count(),0)
 const username='listener'+'_'.repeat(24)
 await page.fill('#extraName',username)
 await page.fill('#extraPass','temp-first')
 await page.click('#saveUser')
 const action=label=>list.getByRole('button',{name:label,exact:true})
 await action('禁用').click()
 await action('恢复').waitFor()
 assert.match(await list.innerText(),/已禁用/)
 await action('重置密码').click()
 assert.equal(await page.inputValue('#extraName'),username)
 assert.equal(await page.inputValue('#extraPass'),'')
 await page.fill('#extraPass','temp-next')
 await page.click('#saveUser')
 await action('恢复').click()
 await action('禁用').waitFor()
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 await action('删除').click()
 await action('删除').waitFor({state:'hidden'})
 assert.deepEqual(calls.filter(r=>r.action!=='listUsers').map(r=>r.action),
  ['addUser','setUserEnabled','resetUserPassword','setUserEnabled','deleteUser'])
 assert.deepEqual(calls.filter(r=>r.action==='setUserEnabled').map(r=>r.enabled),[false,true])
 await page.fill('#extraName',username)
 await page.fill('#extraPass','temporary')
 await page.evaluate(()=>login())
 assert.equal(await page.inputValue('#extraName'),'')
 assert.equal(await page.inputValue('#extraPass'),'')
 assert.equal(await list.textContent(),'')
 assert.equal(await page.isVisible('#userCard'),false)
 assert.deepEqual(errors,[])
})
