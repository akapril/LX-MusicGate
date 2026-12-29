import {openTab} from './settings-navigation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {settingsPage} from '../src/settings/settings-page.js'

test('adapter uses the existing LX editor and has no independent credential or script fields',()=>{
 const html=settingsPage('test')
 const panel=html.match(/<details class="card" id="adapterPanel">([^]*?)<\/details>/)[1]
 assert(html.indexOf('id="adapterPanel"')<html.indexOf('id="servicePanel"'))
 assert.match(panel,/洛雪音源适配器/)
 assert.match(panel,/自定义 LX/)
 assert.match(panel,/授权曲库/)
 assert.match(panel,/唯一匹配/)
 assert.match(panel,/没有匹配到曲目时保留现有适配器/)
 assert.doesNotMatch(panel,/checked|textarea|type="(?:url|password)"/)
})

test('mobile LX adaptation tests, connects, polls and disconnects without saving other settings',async t=>{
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
 page.on('pageerror',e=>errors.push(e.message))
 const mock=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
 <script>
 window.SETTINGS_BASE='https://test.demo.ts.net:10443'
 window.SETTINGS_AUTH={u:'lx',p:'mock-session'}
 window.calls=[]
 window.confirm=()=>window.accept===true
 window.fetch=async(path,options)=>{
  const body=JSON.parse(options.body)
  window.calls.push({path,method:options.method,body})
  const adapter={count:3,updated:1000,fallback:true}
  const result={
   read:{config:{providers:['tx'],mode:'lx',quality:'320k',script:'saved'},adapter:null,service:{root:'https://music.example.org/',count:8}},
   testAdapter:{message:'测试结果 2 首，未保存。'},
   connectAdapter:{adapter},
   adapterProgress:{adapter:{...adapter,count:4,fallback:false}},
   disconnectAdapter:{adapter:null}
  }[body.action]
  if(window.problem)return Response.json({ok:false,message:window.problem},{status:400})
  if(window.defer&&body.action!=='adapterProgress')return Response.json({ok:true,pending:'job-42',message:'进度 1 / 4'})
  return Response.json({ok:true,...result})
 }
 </script>`
 const html=settingsPage('test').replace('<head>','<head>'+mock)
 await page.goto('data:text/html;base64,'+Buffer.from(html).toString('base64'))
 await page.waitForSelector('#panel',{state:'visible',timeout:6000})
 await openTab(page,'sources')
 await page.click('#legacyPanel > summary')
 const calls=()=>page.evaluate(()=>window.calls)
 const message=()=>page.locator('#adapterMessage').innerText()
 const status=()=>page.locator('#adapterStatus').textContent()
 const idle=()=>page.waitForFunction(()=>!document.querySelector('#editing').disabled)
 const click=async selector=>{
  await page.click(selector,{timeout:4000})
  await idle()
 }
 await click('#adapterPanel > summary')
 assert.equal(await page.isChecked('#adapterFallback'),false)
 assert.equal(await page.isVisible('#disconnectAdapter'),false)
 await click('#testAdapter')
 assert.match(await message(),/测试结果 2 首，未保存/)
 assert.match(await status(),/未启用/)
 assert.deepEqual((await calls()).at(-1).body,
  {action:'testAdapter',u:'lx',p:'mock-session',script:'saved',quality:'320k',fallback:false})
 await page.fill('#code','  ')
 await click('#connectAdapter')
 assert.match(await message(),/自定义 LX/)
 assert.equal((await calls()).length,2)
 await page.fill('#code','unsaved script')
 await page.selectOption('#quality','flac')
 await click('#adapterPanel .choice')
 await click('#servicePanel > summary')
 await page.fill('#serviceToken','keep-token')
 await click('#connectAdapter')
 assert.match(await status(),/3 首/)
 assert.equal(await page.isChecked('#adapterFallback'),true)
 assert.equal(await page.isVisible('#disconnectAdapter'),true)
 assert.deepEqual((await calls()).at(-1).body,
  {action:'connectAdapter',u:'lx',p:'mock-session',script:'unsaved script',quality:'flac',fallback:true})
 assert.equal(await page.locator('#connectAdapter').innerText(),'更新适配器')
 await page.evaluate(()=>window.problem='没有匹配的曲目。')
 await click('#connectAdapter')
 assert.match(await message(),/没有匹配的曲目/)
 assert.match(await status(),/3 首/)
 await page.evaluate(()=>window.problem='Bearer {{SECRET_vnqs3o7k}}')
 await click('#testAdapter')
 assert.match(await message(),/测试失败/)
 assert.doesNotMatch(await message(),/sensitive/)
 await page.evaluate(()=>{window.problem='';window.defer=true})
 await click('#adapterPanel .choice')
 await page.click('#connectAdapter')
 assert.equal(await page.isDisabled('#testAdapter'),true)
 await page.waitForFunction(()=>document.querySelector('#adapterMessage').textContent.includes('进度'),null,{timeout:3000})
 await idle()
 assert.match(await status(),/4 首/)
 assert.equal(await page.isChecked('#adapterFallback'),false)
 assert.deepEqual((await calls()).at(-1).body,{action:'adapterProgress',u:'lx',p:'mock-session',pending:'job-42'})
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await page.evaluate(()=>window.defer=false)
 await click('#disconnectAdapter')
 assert.match(await status(),/4 首/)
 await page.evaluate(()=>window.accept=true)
 await click('#disconnectAdapter')
 assert.deepEqual((await calls()).at(-1).body,{action:'disconnectAdapter',u:'lx',p:'mock-session'})
 assert.match(await status(),/未启用/)
 assert.equal(await page.inputValue('#code'),'unsaved script')
 assert.equal(await page.inputValue('#quality'),'flac')
 assert.equal(await page.inputValue('#serviceToken'),'keep-token')
 assert.equal(await page.inputValue('#serviceRoot'),'https://music.example.org/')
 assert(await page.isChecked('#tx')&&await page.isChecked('#lx'))
 assert.equal(await page.locator('#dirty').innerText(),'尚未保存')
 await page.evaluate(()=>window.defer=true)
 await page.click('#testAdapter')
 await click('#logout')
 await new Promise(resolve=>setTimeout(resolve,1200))
 assert.equal(await page.inputValue('#code'),'')
 assert.equal(await page.locator('#adapterMessage').textContent(),'')
 assert.equal(await page.isChecked('#adapterFallback'),false)
 const sent=await calls()
 assert.deepEqual(sent.map(x=>x.body.action),['read','testAdapter','connectAdapter','connectAdapter','testAdapter','connectAdapter','adapterProgress','disconnectAdapter','testAdapter'])
 assert(!JSON.stringify(sent).includes('keep-token'))
 for(const {path,method} of sent){
  assert.equal(path,'https://test.demo.ts.net:10443/api/sources')
  assert.equal(method,'POST')
 }
 assert.deepEqual(errors,[])
})
