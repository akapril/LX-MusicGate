import {openTab} from './settings-navigation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'

const first={
 id:'123',name:'<b>清晨</b>',playlistId:'pl-123',total:13,matched:12,processed:13,
 status:'ready',message:'已同步',lastSync:'2026-01-02T00:00:00.000Z',nextSync:'2026-01-03T00:00:00.000Z'
}
const pending={...first,matched:8,processed:9,status:'syncing',message:'匹配中',lastSync:null}
const blocked={...first,id:'234',name:'超长标题'.repeat(28),status:'conflict',message:'<i>已保留本地手动编辑</i>',nextSync:null}
const json=subscriptions=>({ok:true,subscriptions})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' manages subscriptions in the signed-in account without changing one-time imports',async t=>{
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
 const calls=[],errors=[]
 const attempted=action=>calls.filter(r=>r.action===action)
 const input=cloud?'#wyInput':'#neteaseInput',manual=cloud?'#wyBtn':'#importNetease'
 const manualAction=cloud?'importNetease':'importNeteasePlaylist'
 const resume=Promise.withResolvers()
 let delay,background,fail=false,stall=false,offline=false
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/*',async route=>{
  const req=route.request()
  if(req.url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:cloud?cloudSettingsHtml():settingsPage('test'),
   headers:cloud?{}:{'Content-Security-Policy':"default-src 'none'; style-src 'nonce-test'; script-src 'nonce-test'; connect-src 'self'"}})
  if(!req.url().endsWith('/api/sources'))return route.abort()
  const data=req.postDataJSON(),{u,action}=data
  if(action==='read')return route.fulfill({json:{ok:true,user:u,admin:u==='lx',scripts:[],config:{providers:['kw'],mode:'lx',script:''}}})
  calls.push(data)
  const respond=d=>route.fulfill({json:d})
  if(action==='listSubscriptions')return respond({...json(u==='lx'?[blocked,pending]:[]),automaticDisabled:u==='lx'})
  if(action==='subscribePlaylist'){
   if(offline)return route.abort()
   if(delay)await delay.promise
   return respond({...json([pending]),next:first.id,message:'已处理 9 首'})
  }
  if(action==='syncSubscription'){
   if(fail)return route.fulfill({status:502,json:{ok:false,message:'同步暂不可用'}})
   if(data.continue)await resume.promise
   if(background){
    await background.promise
    return respond({...json([{...pending,processed:10,name:'迟到的响应'}]),next:first.id})
   }
   if(stall)return respond({...json([pending]),next:first.id})
   return respond({...json([first]),message:'已同步 12 首'})
  }
  if(action==='unsubscribePlaylist')return respond({...json([]),message:'已取消订阅，保留原歌单。'})
  if(action===manualAction)return respond({ok:true,message:'手动导入成功'})
  if(action==='listNeteasePlaylists')return respond({ok:true,playlists:[{id:'123',name:'公开歌单',trackCount:13}]})
  return route.fulfill({status:400,json:{ok:false}})
 })
 const login=async u=>{
  await page.fill('input[autocomplete=username]',u)
  await page.fill('input[autocomplete^=current-]','login-demo')
  await page.click(cloud?'#loginBtn':'#connect')
  await page.waitForSelector('#logout')
  await openTab(page,'playlists')
  assert.equal(await page.isVisible('#subscribePlaylist'),true)
 }
 const logout=async()=>{
  await page.click('#logout')
  await page.waitForSelector(cloud?'#loginCard':'#login')
  assert.equal(await page.textContent('#subscriptionList'),'')
  assert.equal(await page.textContent('#subscriptionMessage'),'')
  assert.equal(await page.inputValue(input),'')
 }
 const checkLayout=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 const items=page.locator('#subscriptionList')
 const wait=text=>page.locator('#subscriptionMessage').filter({hasText:text}).waitFor()
 const button=text=>items.getByText(text,{exact:true}).last()
 await page.goto('https://example.test/settings')
 await login('lx')
 assert.equal(calls.length,0)
 await page.click('#mySubscriptions summary')
 await items.getByText('<i>已保留本地手动编辑</i>').waitFor()
 assert.equal(await items.locator('i,b').count(),0)
 assert.match(await items.innerText(),/暂停/)
 assert.match(await page.innerText('#subscriptionHint'),/自动同步已关闭/)
 assert.doesNotMatch(await items.innerText(),/下次检查/)
 assert.equal(attempted('syncSubscription').length,0)
 await checkLayout()
 await page.setViewportSize({width:1280,height:900})
 await checkLayout()
 await button('继续同步').click()
 await wait('已同步 12 首')
 assert.equal(attempted('syncSubscription')[0].id,'123')
 assert.equal(attempted('syncSubscription')[0].continue,undefined)
 await logout()
 await login('guest')
 assert.equal(await page.isVisible('#subscriptionBackground'),false)
 await page.setViewportSize({width:375,height:812})
 assert.doesNotMatch(await items.textContent(),/手动编辑|清晨/)
 await page.click('#subscribePlaylist')
 await wait('歌单链接')
 assert.equal(attempted('subscribePlaylist').length,0)
 await page.fill(input,' https://music.163.com/playlist?id=123 ')
 const continuation=page.waitForRequest(r=>r.url().endsWith('/api/sources')&&r.postDataJSON().continue===true)
 await page.click('#subscribePlaylist')
 await continuation
 await wait('已处理 9 首')
 assert.equal(await page.isDisabled('#subscribePlaylist'),true)
 assert.equal(await page.isDisabled(manual),true)
 assert.equal(attempted('subscribePlaylist')[0].input,'https://music.163.com/playlist?id=123')
 assert.equal(attempted('syncSubscription')[1].id,'123')
 assert.equal(attempted('syncSubscription')[1].u,'guest')
 resume.resolve()
 await wait('已同步 12 首')
 assert.equal(await page.isEnabled('#subscribePlaylist'),true)
 assert.match(await items.innerText(),/上次同步/)
 assert.match(await items.innerText(),/下次/)
 assert.equal(await items.locator('time[datetime]').count(),2)
 await checkLayout()

 fail=true
 await button('立即同步').click()
 await wait('同步暂不可用')
 assert.equal(await button('立即同步').isEnabled(),true)
 fail=false
 await button('立即同步').click()
 await wait('已同步 12 首')
 await button('取消订阅').click()
 await wait('保留原歌单')
 assert.equal(attempted('unsubscribePlaylist')[0].id,'123')
 assert.doesNotMatch(await items.textContent(),/清晨/)
 await page.fill(input,'123')
 await page.click(manual)
 await page.getByText('手动导入成功').waitFor()
 assert.equal(attempted(manualAction)[0].input,'123')
 assert.equal(attempted('subscribePlaylist').length,1)

 background=Promise.withResolvers()
 const inProgress=page.waitForRequest(r=>r.url().endsWith('/api/sources')&&r.postDataJSON().continue===true)
 await page.click('#subscribePlaylist')
 await inProgress
 assert.equal(await page.isVisible('#subscriptionBackground'),true)
 await page.click('#subscriptionBackground')
 await wait('后台')
 assert.equal(await page.isEnabled(manual),true)
 assert.match(await items.textContent(),/已处理 9 首/)
 const before=attempted('syncSubscription').length
 background.resolve()
 background=null
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
 assert.doesNotMatch(await items.textContent(),/迟到的响应/)
 assert.equal(attempted('syncSubscription').length,before)
 offline=true
 await page.click('#subscribePlaylist')
 await wait('网络')
 offline=false
 stall=true
 const starts=attempted('syncSubscription').length
 await page.click('#subscribePlaylist')
 await wait('进度未更新')
 assert.equal(attempted('syncSubscription').length,starts+1)
 stall=false
 await page.click('#reloadSubscriptions')
 await items.getByText('还没有订阅',{exact:false}).waitFor()
 assert.equal(attempted('listSubscriptions').at(-1).u,'guest')
 if(!cloud){
  await page.fill(input,'uid=99')
  await page.click('#listNetease')
  await page.locator('#neteaseList').getByText('订阅',{exact:true}).click()
  await wait('已同步 12 首')
  assert.equal(attempted('subscribePlaylist').at(-1).input,'123')
  delay=Promise.withResolvers()
  const started=page.waitForRequest(r=>r.url().endsWith('/api/sources')&&r.postDataJSON().action==='subscribePlaylist')
  await page.fill(input,'456')
  await page.click('#subscribePlaylist')
  await started
  await logout()
  await login('lx')
  const count=attempted('syncSubscription').length
  delay.resolve()
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  assert.equal(attempted('syncSubscription').length,count)
  assert.equal(await items.textContent(),'')
 }
 assert.deepEqual(errors,[])
})
