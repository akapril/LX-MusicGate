import {openTab} from './settings-navigation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {settingsPage} from '../src/settings/settings-page.js'

test('the public recording switch identifies the independent 302 test track',()=>{
 const html=settingsPage('test')
 const area=html.slice(html.indexOf('<legend>播放来源'),html.indexOf('<section id="lxRedirectPanel"'))
 assert.match(area,/公版录音 302 直连/)
 assert.match(area,/type="checkbox" role="switch" id="publicRedirect"/)
 assert.match(area,/友谊地久天长.*302 直连/)
 assert.match(area,/无需开启/)
 assert.match(area,/Wikimedia/)
})

test('mobile public redirect saves independently and restores the last confirmed value on error',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){
  if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e
  return t.skip('Provide a local Playwright installation in PLAYWRIGHT_MODULE')
 }
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const ctx=await browser.newContext({viewport:{width:390,height:844}})
 const page=await ctx.newPage(),errors=[]
 page.setDefaultTimeout(4000)
 page.on('pageerror',e=>errors.push(e.message))
 async function load(initial){
  const mock=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
  <script>
  window.SETTINGS_BASE='https://test.demo.ts.net:10443'
  window.SETTINGS_AUTH={u:'lx',p:'mock-session'}
  window.calls=[]
  window.fetch=async(path,options)=>{
   const body=JSON.parse(options.body)
   window.calls.push({path,method:options.method,body})
   if(body.action==='read')return Response.json({ok:true,config:{providers:['tx'],mode:'lx',quality:'320k',script:'saved'},publicRedirect:${initial}})
   if(window.problem==='fail')return Response.json({ok:false,message:'写入失败。'},{status:500})
   if(window.problem==='wrong')return Response.json({ok:true,publicRedirect:!body.enabled})
   if(window.problem==='slow')await new Promise(resolve=>window.finish=resolve)
   return Response.json({ok:true,publicRedirect:body.enabled,message:'直连设置已保存。'})
  }
  </script>`
  const html=settingsPage('test').replace('<head>','<head>'+mock)
  await page.goto('data:text/html;base64,'+Buffer.from(html).toString('base64'))
  await page.waitForSelector('#panel',{state:'visible'})
  await openTab(page,'sources')
  await page.click('#legacyPanel > summary')
 }
 const selector='#publicRedirect'
 const toggle=async()=>{
  await page.click('#redirectChoice .switch')
  await page.waitForFunction(()=>!document.querySelector('#editing').disabled)
 }
 const message=()=>page.locator('#redirectMessage').textContent()
 await load(undefined)
 assert.equal(await page.isChecked(selector),false)
 await page.fill('#code','unsaved script')
 await page.selectOption('#quality','flac')
 await page.click('#servicePanel > summary')
 await page.fill('#serviceToken','{{SECRET_lxvsl3ff}}')
 await toggle()
 assert.equal(await page.isChecked(selector),true)
 assert.match(await message(),/已保存/)
 assert.equal(await page.inputValue('#code'),'unsaved script')
 assert.equal(await page.inputValue('#quality'),'flac')
 assert.equal(await page.inputValue('#serviceToken'),'{{SECRET_lxvsl3ff}}')
 assert(await page.isChecked('#tx')&&await page.isChecked('#lx'))
 assert.equal(await page.locator('#dirty').innerText(),'尚未保存')
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 assert.deepEqual(await page.evaluate(()=>window.calls[1]),{
  path:'https://test.demo.ts.net:10443/api/sources',method:'POST',
  body:{action:'setPublicRedirect',u:'lx',p:'mock-session',enabled:true}
 })
 for(const problem of ['fail','wrong']){
  await page.evaluate(value=>window.problem=value,problem)
  await toggle()
  assert.equal(await page.isChecked(selector),true)
  assert.equal(await page.locator('#redirectMessage').getAttribute('data-kind'),'err')
 }
 await page.evaluate(()=>window.problem='')
 await toggle()
 assert.equal(await page.isChecked(selector),false)
 assert.deepEqual(await page.evaluate(()=>window.calls.at(-1).body),{action:'setPublicRedirect',u:'lx',p:'mock-session',enabled:false})
 await load(true)
 assert.equal(await page.isChecked(selector),true)
 await page.evaluate(()=>window.problem='slow')
 await page.click('#redirectChoice .switch')
 assert(await page.isDisabled(selector))
 await page.click('#logout')
 await page.evaluate(()=>window.finish())
 assert.equal(await page.isChecked(selector),false)
 assert.equal(await message(),'')
 assert.deepEqual(errors,[])
})
