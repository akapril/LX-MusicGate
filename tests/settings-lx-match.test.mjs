import {openTab} from './settings-navigation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {settingsPage} from '../src/settings/settings-page.js'

test('the LX source check and automatic playback matching are explained separately',()=>{
 const html=settingsPage('test')
 const panel=html.match(/<section id="lxRedirectPanel"[^>]* hidden>([^]*?)<\/section>/)?.[1]
 assert(panel)
 assert.match(panel,/<label id="lxMatchChoice"[^>]*>[^]*?自动匹配可播版本/)
 assert.match(panel,/<input type="checkbox" role="switch" id="lxMatch" aria-describedby="lxMatchHint">/)
 const hint=panel.match(/id="lxMatchHint">([^<]*)</)?.[1]||''
 assert.match(hint,/公版录音/)
 assert.match(hint,/本机文件/)
 assert.match(hint,/仅记录/)
 const probe=panel.match(/id="lxRedirectHint">([^<]*)</)?.[1]||''
 assert.match(probe,/只检测.*脚本/)
 assert.match(probe,/《友谊地久天长》.*128k/)
})

test('mobile LX matching saves independently, restores confirmed state and ignores stale replies',async t=>{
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
  if(body.action==='read')return Response.json({ok:true,config:{providers:['kw'],mode:'lx',quality:'320k',script:'saved'},
   lxRedirectAvailable:true,lxMatch:true,lxRedirect:false,publicRedirect:true})
  if(body.action==='save')return Response.json({ok:true,config:body.config,...window.saved})
  if(body.action==='testLXRedirect')return Response.json({ok:true,ready:false,message:'脚本未返回可用地址。'})
  if(body.action==='setLXRedirect')return Response.json({ok:true,lxRedirect:body.enabled})
  if(window.defer)await new Promise(resolve=>window.finish=resolve)
  const reply=window.reply||{ok:true,lxMatch:body.enabled}
  return Response.json(reply,{status:reply.ok?200:400})
 }
 </script>`
 const html=settingsPage('test').replace('<head>','<head>'+mock)
 await page.goto('data:text/html;base64,'+Buffer.from(html).toString('base64'))
 await page.waitForSelector('#panel',{state:'visible'})
 await openTab(page,'sources')
 await page.click('#legacyPanel > summary')
 const toggle='#lxMatchChoice .switch',choice=page.locator('#lxMatch')
 const msg=page.locator('#lxMatchMessage')
 const click=async(sel,reply)=>{
  await page.evaluate(value=>window.reply=value,reply)
  await page.click(sel)
  await page.waitForFunction(()=>!document.querySelector('#editing').disabled)
 }
 const last=()=>page.evaluate(()=>window.calls.at(-1))
 assert(await choice.isVisible())
 assert(await choice.isChecked())
 assert(!await page.isChecked('#lxRedirect'))
 await page.fill('#code','draft-script')
 await page.selectOption('#quality','flac')
 await page.click('#servicePanel > summary')
 await page.fill('#serviceToken','draft-token')
 await click(toggle,{ok:true,lxMatch:false,message:'已关闭匹配。'})
 assert.deepEqual(await last(),{action:'setLXMatch',enabled:false,u:'lx',p:'mock-session'})
 assert(!await choice.isChecked())
 assert.equal(await msg.textContent(),'已关闭匹配。')
 assert(!await page.isChecked('#lxRedirect'))
 assert(await page.isChecked('#publicRedirect'))
 for(const reply of [{ok:false,message:'保存失败。'},{ok:true,lxMatch:false},{ok:true}]){
  await click(toggle,reply)
  assert(!await choice.isChecked())
  assert.equal(await msg.getAttribute('data-kind'),'err')
 }
 for(const leak of ['mock-session','draft-token','draft-script','https://example.invalid/private','api_key=secret']){
  await click(toggle,{ok:false,message:leak})
  assert(!await choice.isChecked())
  assert(!(await msg.textContent()).includes(leak))
 }
 await click(toggle)
 assert.deepEqual(await last(),{action:'setLXMatch',enabled:true,u:'lx',p:'mock-session'})
 assert(await choice.isChecked())
 await click('#testLXRedirect')
 assert.deepEqual(await last(),{action:'testLXRedirect',u:'lx',p:'mock-session'})
 assert.equal(await page.locator('#lxRedirectMessage').textContent(),'脚本未返回可用地址。')
 assert(await choice.isChecked())
 await click('#lxRedirectChoice .switch')
 assert(await page.isChecked('#lxRedirect'))
 assert(await choice.isChecked())
 assert.equal(await page.inputValue('#code'),'draft-script')
 assert.equal(await page.inputValue('#quality'),'flac')
 assert.equal(await page.inputValue('#serviceToken'),'draft-token')
 assert.equal(await page.locator('#dirty').innerText(),'尚未保存')
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await page.evaluate(()=>window.saved={lxRedirectAvailable:false,lxMatch:true})
 await click('#save')
 assert(!await choice.isVisible())
 assert(!await choice.isChecked())
 assert.equal(await msg.textContent(),'')
 await page.evaluate(()=>window.saved={lxRedirectAvailable:true,lxMatch:true})
 await click('#save')
 assert(await choice.isVisible()&&await choice.isChecked())
 await page.evaluate(()=>{window.defer=true;window.reply={ok:true,lxMatch:false,message:'上个会话'}})
 await page.click(toggle)
 assert(await choice.isDisabled())
 await page.click('#logout')
 await page.evaluate(()=>window.finish())
 assert(!await choice.isChecked())
 assert(!await choice.isVisible())
 assert.equal(await msg.textContent(),'')
 assert.deepEqual(errors,[])
})
