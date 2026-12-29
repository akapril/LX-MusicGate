import {openTab} from './settings-navigation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {settingsPage} from '../src/settings/settings-page.js'

test('service setup includes a copyable catalog and both streaming methods',()=>{
 const html=settingsPage('test')
 const example=html.match(/<pre id="serviceExample">([^]*?)<\/pre>/)[1]
 assert.match(example,/Authorization: Bearer /)
 assert.match(example,/GET \/v1\/tracks\n/)
 const {tracks:[track]}=JSON.parse(example.split('\n').find(line=>line.startsWith('{')))
 assert.deepEqual(track,{id:'demo',title:'示例',artist:'歌手',duration:120,format:'mp3',size:1920000})
 for(const method of ['GET','HEAD'])assert(example.includes(method+' /v1/tracks/'+track.id+'/stream'))
 assert.match(example,/206 Partial Content/)
 assert.match(html,/授权曲库.*授权 歌名/)
 assert.match(html,/<input id="serviceToken" type="password"[^>]+autocomplete="off"/)
})

// The browser check uses a local Playwright installation, never npx or a live server.
// Set PLAYWRIGHT_MODULE to the absolute path of playwright/index.mjs if installed outside the project.
test('mobile settings submit only the service actions, preserve LX edits, and clear secrets',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){
  if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e
  return t.skip('Set PLAYWRIGHT_MODULE to a local Playwright installation for this browser test')
 }
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const ctx=await browser.newContext({viewport:{width:390,height:844}})
 const page=await ctx.newPage(),errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 // Use an in-memory document. Even if the stub fails, CSP blocks all network access.
 const mock=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
 <script>
 window.SETTINGS_BASE='https://test.demo.ts.net:10443'
 window.SETTINGS_AUTH={u:'lx',p:'mock-session'}
 window.calls=[]
 window.confirm=()=>window.accept===true
 Object.defineProperty(navigator,'clipboard',{value:{writeText:text=>window.copied=text}})
 window.fetch=async(path,options)=>{
  const body=JSON.parse(options.body)
  window.calls.push({path,method:options.method,body})
  const service={root:'https://music.example.org/api/',count:1,updated:1000}
  const result={
   read:{config:{providers:['tx'],mode:'lx',quality:'320k',script:'saved'},service:null},
   testService:{message:'已验证曲目及音频片段。测试未保存。'},
   connectService:{service},
   refreshService:{service:{...service,count:3}},
   disconnectService:{service:null}
  }[body.action]
  if(window.problem)return Response.json({ok:false,message:window.problem},{status:400})
  return Response.json({ok:true,...result})
 }
 </script>`
 const html=settingsPage('test').replace('<head>','<head>'+mock)
 await page.goto('data:text/html;base64,'+Buffer.from(html).toString('base64'))
 await page.waitForSelector('#panel',{state:'visible',timeout:5000})
 await openTab(page,'sources')
 await page.click('#legacyPanel > summary')
 const root='https://music.example.org/api',token='demo-token-1234'
 const calls=()=>page.evaluate(()=>window.calls)
 const message=()=>page.locator('#serviceMessage').innerText()
 const active=()=>page.locator('#serviceActive').isVisible()
 const run=async id=>{
  await page.click('#'+id,{timeout:3000})
  await page.waitForFunction(()=>!document.querySelector('#editing').disabled)
 }
 await page.fill('#code','unsaved LX edits')
 await run('servicePanel > summary')
 assert.equal(await active(),false)
 await run('serviceHelp > summary')
 await run('copyServiceExample')
 assert.equal(await page.evaluate(()=>window.copied),await page.locator('#serviceExample').innerText())
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 for(const bad of ['http://example.org','https://127.0.0.1','https://localhost/','https://name@example.org/','https://example.org:8443/','https://example.org/?foo=bar','https://example.org/v1/tracks']){
  await page.fill('#serviceRoot',bad)
  await page.fill('#serviceToken',token)
  await run('testService')
  assert.match(await message(),/根地址/)
 }
 await page.fill('#serviceRoot',root)
 assert.equal(await page.inputValue('#serviceToken'),'')
 for(const bad of ['Bearer '+token,'a:b','a'.repeat(4097)]){
  await page.fill('#serviceToken',bad)
  await run('testService')
  assert.match(await message(),/令牌本体/)
 }
 assert.equal((await calls()).length,1)
 await page.fill('#serviceToken',token)
 await run('testService')
 assert.match(await message(),/测试未保存/)
 assert.equal(await active(),false)
 assert.equal(await page.inputValue('#serviceToken'),token)
 assert(!(await page.locator('body').innerText()).includes(token))
 await run('connectService')
 assert(await active())
 assert.match(await page.locator('#serviceStatus').innerText(),/1 首/)
 assert.equal(await page.inputValue('#serviceToken'),'')
 assert.equal(await page.inputValue('#serviceRoot'),root+'/')
 await page.fill('#serviceToken',token)
 await page.evaluate(()=>window.problem='invalid demo-token-1234')
 await run('connectService')
 assert.match(await message(),/连接失败/)
 assert(!(await page.locator('body').innerText()).includes(token))
 assert(await active())
 await page.evaluate(()=>window.problem='')
 await run('refreshService')
 assert.match(await page.locator('#serviceStatus').innerText(),/3 首/)
 await run('disconnectService')
 assert(await active())
 await page.evaluate(()=>window.accept=true)
 await run('disconnectService')
 assert.equal(await active(),false)
 assert.equal(await page.inputValue('#serviceRoot'),'')
 assert.equal(await page.inputValue('#code'),'unsaved LX edits')
 assert(await page.isChecked('#tx'))
 assert(await page.isChecked('#lx'))
 assert.equal(await page.inputValue('#quality'),'320k')
 const sent=await calls()
 assert.deepEqual(sent.map(x=>x.body.action),['read','testService','connectService','connectService','refreshService','disconnectService'])
 for(const {path,method,body} of sent){
  assert.equal(path,'https://test.demo.ts.net:10443/api/sources')
  assert.equal(method,'POST')
  const {action}=body
  const fields=['testService','connectService'].includes(action)?{service:{root,token}}:{}
  if(action==='connectService'&&body===sent[3].body)fields.service.root=root+'/'
  assert.deepEqual(body,{action,u:'lx',p:'mock-session',...fields})
 }
 await page.fill('#serviceRoot',root)
 await page.fill('#serviceToken',token)
 await run('servicePanel > summary')
 await page.waitForFunction(()=>!document.querySelector('#serviceToken').value)
 await run('servicePanel > summary')
 await page.fill('#serviceToken',token)
 await run('logout')
 assert.equal(await page.inputValue('#serviceToken'),'')
 assert.equal(await page.inputValue('#serviceRoot'),'')
 assert.deepEqual(errors,[])
})
