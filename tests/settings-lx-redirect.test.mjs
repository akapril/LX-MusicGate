import {openTab} from './settings-navigation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {settingsPage} from '../src/settings/settings-page.js'

test('the saved LX redirect controls explain the scope of the address check',()=>{
 const html=settingsPage('test')
 const controls=html.match(/<section id="lxRedirectPanel"[^>]* hidden>([^]*?)<\/section>/)?.[1]
 assert(controls)
 assert.match(controls,/洛雪 302 直连/)
 assert.match(controls,/已核验的公版录音/)
 assert.match(controls,/检测洛雪直连/)
 assert.match(controls,/《友谊地久天长》.*128k/)
 assert.match(controls,/不下载音频/)
})

test('mobile LX redirect is gated by saved settings and isolated from drafts, public redirect and credentials',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){
  if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e
  return t.skip('Provide a local Playwright installation in PLAYWRIGHT_MODULE')
 }
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const ctx=await browser.newContext({viewport:{width:390,height:844},offline:true})
 const page=await ctx.newPage(),errors=[]
 page.setDefaultTimeout(4000)
 page.on('pageerror',e=>errors.push(e.message))
 const mock=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
 <script>
 window.SETTINGS_BASE='https://test.demo.ts.net:10443'
 window.SETTINGS_AUTH={u:'lx',p:'mock-session'}
 window.calls=[]
 window.fetch=async(path,options)=>{
  const body=JSON.parse(options.body)
  window.calls.push(body)
  const config={providers:['tx'],mode:'lx',quality:'320k',script:'saved'}
  if(body.action==='read')return Response.json({ok:true,config,publicRedirect:true,lxRedirect:true})
  if(body.action==='save')return Response.json({ok:true,config:body.config,...window.saved})
  if(window.defer)await new Promise(resolve=>window.finish=resolve)
  const answer=window.reply||{ok:true,lxRedirect:body.enabled}
  return Response.json(answer,{status:answer.ok?200:400})
 }
 </script>`
 const html=settingsPage('test').replace('<head>','<head>'+mock)
 await page.goto('data:text/html;base64,'+Buffer.from(html).toString('base64'))
 await page.waitForSelector('#panel',{state:'visible'})
 await openTab(page,'sources')
 await page.click('#legacyPanel > summary')
 const selector='#lxRedirect',toggle='#lxRedirectChoice .switch',button='#testLXRedirect'
 const last=()=>page.evaluate(()=>window.calls.at(-1))
 const message=()=>page.locator('#lxRedirectMessage').textContent()
 const kind=()=>page.locator('#lxRedirectMessage').getAttribute('data-kind')
 const click=async(sel,answer)=>{
  await page.evaluate(value=>window.reply=value,answer)
  await page.click(sel)
  await page.waitForFunction(()=>!document.querySelector('#editing').disabled)
 }
 assert(!await page.isVisible('#lxRedirectPanel'))
 assert(!await page.isChecked(selector))
 await page.evaluate(()=>window.saved={lxRedirectAvailable:true})
 await click('#save')
 assert(await page.isVisible(selector)&&await page.isVisible(button))
 assert(!await page.isChecked(selector))
 assert(await page.isChecked('#publicRedirect'))
 await page.fill('#code','draft-script')
 await page.selectOption('#quality','flac')
 await page.click('#servicePanel > summary')
 await page.fill('#serviceToken','draft-token')
 await click(button,{ok:true,ready:false,message:'已获得地址，未核验录音。'})
 assert.deepEqual(await last(),{action:'testLXRedirect',u:'lx',p:'mock-session'})
 assert.equal(await message(),'已获得地址，未核验录音。')
 assert.equal(await kind(),'err')
 assert(!await page.isChecked(selector))
 await click(toggle)
 assert.deepEqual(await last(),{action:'setLXRedirect',enabled:true,u:'lx',p:'mock-session'})
 assert(await page.isChecked(selector))
 await click(button,{ok:true,ready:true,message:'已核验录音地址。'})
 assert.equal(await message(),'已核验录音地址。')
 assert.equal(await kind(),'ok')
 for(const answer of [{ok:true,lxRedirect:true},{ok:false,message:'无法写入。'}]){
  await click(toggle,answer)
  assert(await page.isChecked(selector))
  assert.equal(await kind(),'err')
 }
 for(const [ok,leak] of [[true,'mock-session'],[true,'https://example.invalid/secret'],[false,'Bearer key'],[false,'draft-token'],[true,'draft-script'],[true,'api_key=1234']]){
  await click(button,{ok,ready:false,message:leak})
  assert(!(await message()).includes(leak))
  assert.equal(await kind(),'err')
 }
 assert.equal(await page.inputValue('#code'),'draft-script')
 assert.equal(await page.inputValue('#serviceToken'),'draft-token')
 assert.equal(await page.inputValue('#quality'),'flac')
 assert.equal(await page.locator('#dirty').innerText(),'尚未保存')
 assert(await page.isChecked('#publicRedirect'))
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await click(toggle)
 assert.deepEqual(await last(),{action:'setLXRedirect',enabled:false,u:'lx',p:'mock-session'})
 await page.evaluate(()=>window.saved={lxRedirectAvailable:false,lxRedirect:true})
 await click('#save')
 assert(!await page.isVisible('#lxRedirectPanel'))
 assert(!await page.isChecked(selector))
 assert.equal(await message(),'')
 await page.evaluate(()=>window.saved={lxRedirectAvailable:true,lxRedirect:true})
 await click('#save')
 assert(await page.isChecked(selector))
 await page.evaluate(()=>{window.defer=true;window.reply={ok:true,ready:true,message:'上个会话'}})
 await page.click(button)
 assert(await page.isDisabled(selector))
 await page.click('#logout')
 await page.evaluate(()=>window.finish())
 assert(!await page.isChecked(selector))
 assert(await page.locator('#lxRedirectPanel').evaluate(node=>node.hidden))
 assert.equal(await message(),'')
 assert.deepEqual(errors,[])
})
