import test from 'node:test'
import assert from 'node:assert/strict'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'

const display={includeChartsInPlaylists:true,titleSuffix:false,enabledCharts:[]}
const dashboard={runtime:'Node.js',users:7,playlists:21,subscriptions:2,tracks:1306,plays:13,
 updatedAt:'2026-12-29T10:00:00Z',hourly:[0,3,10,...Array(21).fill(0)],scripts:{enabled:1,total:2,deferred:1,platforms:3},
 trend:{days:Array.from({length:90},(_,i)=>({date:new Date(Date.UTC(2026,9,1+i)).toISOString().slice(0,10),plays:i===89?13:1,active:i===89?3:1})),active:{7:4,30:5,90:6}},
 taskErrors:1,pool:{count:200},playback:{total:10,successes:8,avgMs:121,failures:2}}
for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' landing pages, live counts, navigation and logout stay isolated on mobile and desktop',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(error){if(process.env.PLAYWRIGHT_MODULE||error.code!=='ERR_MODULE_NOT_FOUND')throw error;return t.skip('Provide a local Playwright installation')}
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:1280,height:850},colorScheme:'light'})
 const errors=[],requests=[]
 page.on('pageerror',error=>errors.push(error.message))
 page.setDefaultTimeout(3000)
 let fail=false
 const performance={uptimeSec:3720,intervalSec:30,peakRssMiB:188.5,peakWorkers:6,samples:[]}
 const fill=()=>performance.samples=Array.from({length:120},(_,i)=>({
  at:Date.UTC(2026,11,31)+i*30000,cpu:i+1.5,rssMiB:91.3,heapMiB:48,workers:4,cacheEntries:87,
  starts:i===119?3:0,cacheHits:i===119?2:0,p95Ms:i===119?184:null
 }))
 await page.route('**/*',async r=>{
  if(r.request().url().endsWith('/settings'))return r.fulfill({contentType:'text/html',body:cloud?cloudSettingsHtml():settingsPage('fixture')})
  if(!r.request().url().endsWith('/api/sources'))return r.abort()
  const {u,action}=r.request().postDataJSON()
  requests.push([u,action])
  const admin=u==='lx'
  if(action==='read')return r.fulfill({json:{ok:true,user:u,admin,display,dashboard:admin,config:admin?{mode:cloud?'lx':'library',providers:['kw'],quality:'auto',script:'test',name:'Private name'}:null,scripts:[]}})
  if(action==='listUsers')return r.fulfill({json:{ok:true,users:[{username:'lx',primary:true,playlists:21}]}})
  if(action==='listTasks')return r.fulfill({json:{ok:true,tasks:[{id:'charts',name:'榜单刷新',status:'error',processed:1,total:2,message:'部分榜单未返回数据'}]}})
  if(action==='dashboard')return fail?r.fulfill({status:503,json:{ok:false,message:'unavailable'}}):r.fulfill({json:{ok:true,dashboard:cloud?dashboard:{...dashboard,performance,access:{tailscale:'online',links:[{kind:'funnel',url:'https://test-device.long-tailnet-name.ts.net:10000',manual:false}]}}}})
  return r.fulfill({json:{ok:true,tasks:[],subscriptions:[],cache:{},logs:[],circuit:[]}})
 })
 await page.goto('https://dashboard.test/settings')
 const login=async user=>{
  await page.fill('input[autocomplete=username]',user)
  await page.fill('input[autocomplete^=current-]','test-demo')
  await page.click(cloud?'#loginBtn':'#connect')
  await page.waitForSelector('#logout')
 }
 const fits=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 await login('lx')
 assert.equal(await page.isVisible('#overview'),true)
 await page.locator('#metric-plays').getByText('13',{exact:true}).waitFor()
 assert.equal(await page.locator('#hourChart rect').count(),24)
 const choosePeriod=async(days,total,users)=>{
  await page.selectOption('#playPeriod',String(days))
  assert.equal(await page.locator('#hourChart rect').count(),days)
  const summary=await page.innerText('#hourReading')
  assert.ok(summary.includes(total+' 次')&&summary.includes(users+' 个活跃账号'),summary)
 }
 if(!cloud){
  assert.ok(await page.isVisible('#perfCard'))
  assert.match(await page.innerText('#perfCard'),/等待首次采样/)
  fill()
  await page.click('#refreshDashboard')
  await page.waitForSelector('#perfChart svg')
  const snapshot=await page.innerText('#perfCard')
  for(const value of ['120.5%','91.3 MiB','48 MiB','188.5 MiB','2 / 3','184 ms','87 条','4 / 6'])assert.ok(snapshot.includes(value),snapshot)
  await page.press('#perfChart svg','ArrowLeft')
  assert.match(await page.innerText('#perfReading'),/119\.5%/)
  await page.selectOption('#perfMetric','p95Ms')
  await page.press('#perfChart svg','ArrowLeft')
  assert.match(await page.innerText('#perfReading'),/暂无起播/)
  assert.match(await page.innerText('#accessLinks'),/公网/)
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>window.copied=t}}))
  await page.click('#accessLinks button')
  assert.equal(await page.evaluate(()=>window.copied),'https://test-device.long-tailnet-name.ts.net:10000')
 }else{
  assert.ok(!await page.isVisible('#accessCard'))
  assert.ok(!await page.isVisible('#perfCard'))
 }
 await choosePeriod(7,19,4)
 await page.press('#hourChart svg','ArrowLeft')
 assert.match(await page.innerText('#hourReading'),/12-28/)
 await choosePeriod(30,42,5)
 await choosePeriod(90,102,6)
 await page.selectOption('#playPeriod','1')
 assert.equal(await page.locator('#hourChart rect').count(),24)
 assert.match(await page.innerText('#dashboardIssues'),/降级/)
 assert.match(await page.innerText('#serviceSnapshot'),/80%/)
 await page.locator('#dashboardIssues').getByText(/任务异常/).click()
 await page.locator('#taskList').getByText('榜单刷新',{exact:true}).waitFor()
 await page.click('#tab-overview')
 assert.equal(await page.evaluate(()=>{
  const bg=sel=>getComputedStyle(document.querySelector(sel)).backgroundColor
  document.getElementById('themeToggle').click()
  return bg('#metric-users')===bg('.hourly')
 }),true,'metric backgrounds must switch with the other panels')
 assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),'dark')
 await page.reload()
 assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),'dark')
 await login('lx')
 await page.click('#metric-users')
 assert.ok(await page.isVisible('#userCard'))
 await page.press('#tab-users','Home')
 assert.ok(await page.isVisible('#overview'))
 fail=true
 await page.click('#refreshDashboard')
 await page.getByText(/刷新失败/).first().waitFor()
 assert.match(await page.innerText('#metric-plays'),/13/)
 await fits()
 await page.setViewportSize({width:375,height:810})
 if(!cloud){
  assert.equal(await page.locator('#perfChart rect').count(),120)
  await page.selectOption('#perfMetric','rssMiB')
  assert.match(await page.innerText('#perfReading'),/91.3 MiB/)
 }
 await choosePeriod(90,102,6)
 await fits()
 assert.ok(!await page.isVisible('#tab-users'))
 await page.click('#menuToggle')
 await page.keyboard.press('Escape')
 assert.ok(!await page.isVisible('#tab-users'))
 await page.click('#menuToggle')
 await page.click('#tab-sources')
 assert.ok(await page.isVisible('#sources'))
 assert.ok(!await page.isVisible('#tab-users'))
 if(!cloud){
  const before=requests.length
  assert.ok(await page.isVisible('#configureLX'))
  await page.click('#configureLX')
  assert.ok(await page.isVisible('#scriptManager'))
  assert.ok(await page.isChecked('#lx'))
  assert.match(await page.innerText('#dirty'),/尚未保存/)
  assert.equal(requests.length,before)
 }
 await fits()
 await page.click('#logout')
 await page.waitForSelector(cloud?'#loginCard':'#login')
 assert.equal(await page.locator('#accessLinks input').count(),0)
 assert.equal(await page.locator('#perfChart rect').count(),0)
 assert.equal(await page.textContent('#perfStats'),'')
 assert.equal(await page.textContent('#perfReading'),'')
 assert.ok(!await page.isVisible('#perfCard'))
 await login('guest')
 assert.ok(await page.isVisible('#guestNote'))
 assert.ok(!await page.isVisible('#dashboard'))
 assert.ok(!await page.isVisible('#perfCard'))
 assert.equal(await page.locator('#hourChart rect').count(),0)
 assert.equal(await page.inputValue('#playPeriod'),'1')
 assert.ok(!await page.isVisible('#tab-users'))
 assert.ok(!await page.isVisible('#tab-tasks'))
 await page.click('#openBackup')
 assert.ok(await page.isVisible('#backupCard'))
 await fits()
 assert.deepEqual(requests.filter(([u])=>u==='guest'),[['guest','read']])
 assert.deepEqual(errors,[])
})
