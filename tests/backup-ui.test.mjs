import {openTab} from './settings-navigation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'

const counts={tracks:17,playlists:3,stats:7,stars:5,marks:2,queue:1}
const backup=username=>({
 format:'lx-music-gate',version:1,username,createdAt:'2026-01-02T01:00:00.000Z',
 tracks:[],playlists:[],stats:[],stars:[],marks:[],queue:null,
 ...(username==='lx'?{settings:{quality:'320k',streamMode:'proxy',display:{enabledCharts:[]}}}:{})
})
const file=content=>({name:'data.json',mimeType:'application/json',buffer:Buffer.from(typeof content==='string'?content:JSON.stringify(content))})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' account backups require a matching, previewed file and separate confirmation',async t=>{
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
 const requests=[],errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 let rejectPreview=false,rejectRestore=false,delayPreview
 await page.route('**/*',async route=>{
  const req=route.request()
  if(req.url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:cloud?cloudSettingsHtml():settingsPage('test'),
   headers:cloud?{}:{'Content-Security-Policy':"default-src 'none'; style-src 'nonce-test'; script-src 'nonce-test'; connect-src 'self'"}})
  if(!req.url().endsWith('/api/sources'))return route.abort()
  const data=req.postDataJSON(),{u,action}=data
  if(action==='read')return route.fulfill({json:{ok:true,user:u,admin:u==='lx',scripts:[],config:{providers:['kw'],mode:'lx',script:'private-script'}}})
  requests.push(data)
  if(action==='exportBackup')return route.fulfill({json:{ok:true,backup:backup(u)}})
  if(action==='previewBackup'){
   if(delayPreview)await delayPreview.promise
   if(rejectPreview)return route.fulfill({status:400,json:{ok:false,message:'<b>无效数据</b>'}})
   return route.fulfill({json:{ok:true,counts,hasSettings:!!data.backup.settings}})
  }
  if(action==='restoreBackup'&&!rejectRestore)return route.fulfill({json:{ok:true,message:'合并完成。'}})
  return route.fulfill({status:400,json:{ok:false,message:'操作失败，请重试。'}})
 })
 const restored=()=>requests.filter(r=>r.action==='restoreBackup')
 const preview=()=>requests.filter(r=>r.action==='previewBackup')
 const login=async user=>{
  await page.fill('input[autocomplete=username]',user)
  await page.fill('input[autocomplete^=current-]','test-session')
  await page.click(cloud?'#loginBtn':'#connect')
  await page.waitForSelector('#logout')
  await openTab(page,'playlists')
  assert.equal(await page.isVisible('#playlists #backupCard'),true)
  assert.equal(await page.isVisible('#restoreBackup'),false)
 }
 const checkLayout=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 const select=async data=>page.setInputFiles('#backupFile',file(data))
 const status=async text=>page.locator('#backupMessage').filter({hasText:text}).waitFor()
 const download=async user=>{
  const pending=page.waitForEvent('download')
  await page.click('#exportBackup')
  const result=await pending
  assert.match(result.suggestedFilename(),/^lx-music-gate-\d{4}-\d\d-\d\d\.json$/)
  assert.deepEqual(JSON.parse(await readFile(await result.path(),'utf8')),backup(user))
  await result.delete()
 }
 await page.goto('https://example.test/settings')
 await login('lx')
 await download('lx')
 await select(backup('lx'))
 await page.waitForSelector('#backupPreview')
 assert.equal(restored().length,0)
 assert.deepEqual(preview()[0].backup,backup('lx'))
 assert.deepEqual(await page.locator('#backupCounts dd').allTextContents(),Object.values(counts).map(String))
 assert.match(await page.innerText('#backupPreview'),/保留.*已有/)
 assert.match(await page.innerText('#backupPreview'),/所有账号/)
 assert.equal(await page.isChecked('#restoreSettings'),false)
 await checkLayout()
 await page.click('#backupSettings .switch')
 await page.click('#restoreBackup')
 await status('刷新')
 assert.equal(restored()[0].confirm,true)
 assert.equal(restored()[0].restoreSettings,true)
 assert.deepEqual(restored()[0].backup,backup('lx'))
 assert.equal(await page.isVisible('#restoreBackup'),false)

 await select(backup('lx'))
 await page.waitForSelector('#backupPreview')
 assert.equal(await page.isChecked('#restoreSettings'),false)
 await page.click('#cancelBackup')
 assert.equal(await page.isVisible('#restoreBackup'),false)
 await select(backup('lx'))
 await page.waitForSelector('#backupPreview')
 await select('{broken')
 await status('JSON')
 assert.equal(await page.isVisible('#restoreBackup'),false)
 await page.setInputFiles('#backupFile',{...file(''),buffer:Buffer.alloc(3932161)})
 await status('3.75 MiB')
 assert.equal(preview().length,3)
 rejectPreview=true
 await select(backup('lx'))
 await status('<b>无效数据</b>')
 assert.equal(await page.locator('#backupMessage b').count(),0)
 assert.equal(await page.isVisible('#restoreBackup'),false)
 rejectPreview=false

 await select(backup('lx'))
 await page.waitForSelector('#backupPreview')
 await page.click('#logout')
 await page.waitForSelector(cloud?'#loginCard':'#login')
 assert.equal(await page.textContent('#backupCounts'),'')
 assert.equal(await page.inputValue('#backupFile'),'')
 assert.equal(await page.textContent('#backupMessage'),'')
 await login('member')
 await select(backup('lx'))
 await status('账号')
 assert.equal(preview().length,5)
 assert.equal(await page.isVisible('#restoreBackup'),false)
 await download('member')
 await select(backup('member'))
 await page.waitForSelector('#backupPreview')
 assert.equal(await page.isVisible('#backupSettings'),false)
 await checkLayout()
 await page.setViewportSize({width:1280,height:900})
 await checkLayout()
 rejectRestore=true
 await page.click('#restoreBackup')
 await status('操作失败')
 assert.equal(restored()[1].restoreSettings,false)
 assert.deepEqual(restored()[1].backup,backup('member'))
 rejectRestore=false
 await page.click('#restoreBackup')
 await status('刷新')
 assert.equal(restored().length,3)
 if(!cloud){
  delayPreview=Promise.withResolvers()
  const request=page.waitForRequest(r=>r.url().endsWith('/api/sources'))
  await select(backup('member'))
  await request
  await page.click('#logout')
  await login('lx')
  delayPreview.resolve()
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  assert.equal(await page.isVisible('#restoreBackup'),false)
  assert.equal(await page.textContent('#backupCounts'),'')
 }
 assert.deepEqual(errors,[])
})
