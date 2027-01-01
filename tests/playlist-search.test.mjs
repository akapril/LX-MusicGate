import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {loadWorker} from '../scripts/load-worker.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {defaults} from '../src/shared/permissions.js'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'
import {openTab} from './settings-navigation.mjs'
import {searchNeteasePlaylists,defaultHeaders} from '../src/providers/netease-core.js'

const raw={id:123,name:' 清\x00晨 ',creator:{nickname:'D\nJ',userId:1},trackCount:20,playCount:789,coverImgUrl:'http://example.org/cover'}
const clean={id:'123',name:'清晨',creator:'DJ',trackCount:20,playCount:789,coverUrl:'https://example.org/cover'}
const upstream=playlists=>({code:200,result:{playlists}})

test('playlist search encodes a trimmed keyword, bounds results and projects public metadata',async()=>{
 const rows=await searchNeteasePlaylists('  Jazz & 雨  ',url=>{
  assert.equal(url,'https://music.163.com/api/search/get?s=Jazz%20%26%20%E9%9B%A8&type=1000&limit=2&offset=0')
  return upstream([raw,{...raw,id:'12345678901234567890',name:'a'.repeat(200),creator:null,coverImgUrl:'javascript:alert(1)',playCount:-1},raw])
 },2)
 assert.deepEqual(rows,[clean,{...clean,id:'12345678901234567890',name:'a'.repeat(120),creator:'',coverUrl:null,playCount:0}])
 const malformed=['1a',' 1','1'.repeat(21),[1],-1,1.2,Number.MAX_SAFE_INTEGER+1].map(id=>({...raw,id}))
 const mixed=[null,{},...malformed,{...raw,name:'\x7f '},{...raw,privacy:10},raw]
 assert.deepEqual(await searchNeteasePlaylists('x',()=>upstream(mixed)),[clean])
 assert.deepEqual(await searchNeteasePlaylists('x'.repeat(100),()=>upstream([])),[])
})

test('invalid playlist keywords fail before contacting NetEase',async()=>{
 let reads=0
 for(const query of [null,42,{},'','   ','a'.repeat(101),'ab\x00c','a\nb','\tword','a\x7f']){
  await assert.rejects(searchNeteasePlaylists(query,()=>{reads++}),/INVALID_QUERY/)
 }
 assert.equal(reads,0)
})

test('playlist search normalizes transport and malformed response failures',async()=>{
 for(const response of [null,{}, {code:403,result:{playlists:[]}},upstream(null),upstream({})]){
  await assert.rejects(searchNeteasePlaylists('x',()=>response),{code:'NETEASE_UNAVAILABLE'})
 }
 await assert.rejects(searchNeteasePlaylists('x',()=>{throw Error('timeout')}),/NETEASE_UNAVAILABLE/)
})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' search uses import rights, public headers and safe failure messages',async t=>{
 const permissions={...defaults,import:false}
 const requests=[]
 let dispatch,offline=false
 function read(url,options){
  requests.push({url,headers:options.headers})
  if(offline)throw new DOMException('sensitive detail','TimeoutError')
  return upstream([raw])
 }
 if(cloud){
  const {handleApi}=await loadWorker('src/cloud/settings-api.js')
  t.mock.method(globalThis,'fetch',async(url,options)=>Response.json(read(url,options)))
  const env={USERS_JSON:'{"guest":"fixture","blocked":"fixture"}',DB:{
   prepare:()=>({bind:user=>({run:async()=>{},first:async()=>user==='blocked'?{state:'active',credential:null,permissions:JSON.stringify(permissions)}:null})})
  }}
  dispatch=req=>handleApi(req,env)
 }else{
  const dir=mkdtempSync(join(tmpdir(),'lx-playlist-search-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const panel=createPanel({testing:true,dataDir:pathToFileURL(dir+'/'),pass:'fixture',
   open:async(url,options)=>Object.assign(Readable.from([JSON.stringify(read(url,options))]),{statusCode:200})})
  panel.users.guest=panel.users.blocked='fixture'
  dispatch=panel.handle
 }
 async function send(fields){
  const response=await dispatch(new Request('https://example.org/api/sources',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({action:'searchNeteasePlaylists',query:'jazz',u:'guest',p:'fixture',...fields})}))
  return {status:response.status,body:await response.json()}
 }
 if(!cloud)assert.equal((await send({u:'lx',action:'setUserPermissions',username:'blocked',permissions})).status,200)
 assert.equal((await send({p:'wrong'})).status,401)
 assert.equal((await send({query:' '})).status,400)
 assert.equal((await send({query:'bad\nquery'})).status,400)
 const denied=await send({u:'blocked'})
 assert.equal(denied.status,403)
 assert.deepEqual(denied,await send({u:'blocked',action:cloud?'importNetease':'importNeteasePlaylist'}))
 assert.equal(requests.length,0)
 assert.deepEqual(await send(),{status:200,body:{ok:true,playlists:[clean]}})
 assert.equal(requests[0].url,'https://music.163.com/api/search/get?s=jazz&type=1000&limit=15&offset=0')
 for(const [key,value] of Object.entries(defaultHeaders))assert.equal(requests[0].headers[key],value)
 offline=true
 const failure=await send()
 assert.equal(failure.status,502)
 assert.equal(failure.body.ok,false)
 assert.match(failure.body.message,cloud?/云端节点暂无法搜索网易云歌单，可改用链接\/ID 导入或在本机端搜索/:/网易云歌单/)
 assert.doesNotMatch(failure.body.message,/sensitive/)
})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' playlist results render as text and reuse permitted import and subscription actions',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){
  if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e
  return t.skip('Provide a local Playwright installation')
 }
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:375,height:812}})
 page.setDefaultTimeout(5000)
 const calls=[],row={...clean,name:'<b>晨间</b>',creator:'<img src=x>'}
 await page.route('**/*',route=>{
  const req=route.request()
  if(req.url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:cloud?cloudSettingsHtml():settingsPage('test')})
  if(!req.url().endsWith('/api/sources'))return route.abort()
  const data=req.postDataJSON(),{action,u}=data
  if(action==='read')return route.fulfill({json:{ok:true,admin:false,user:u,permissions:{...defaults,import:u!=='restricted',subscriptions:u!=='manual'}}})
  if(action==='listSubscriptions')return route.fulfill({json:{ok:true,subscriptions:[]}})
  calls.push(data)
  if(action==='searchNeteasePlaylists')return route.fulfill({json:{ok:true,playlists:[row]}})
  return route.fulfill({json:{ok:true,message:'完成',subscriptions:[]}})
 })
 async function login(user){
  await page.fill('input[autocomplete=username]',user)
  await page.fill('input[autocomplete^=current-]','fixture')
  await page.click(cloud?'#loginBtn':'#connect')
  await openTab(page,'playlists')
  assert.equal(await page.inputValue('#neteaseQuery'),'')
  assert.equal(await page.textContent('#neteaseList'),'')
 }
 await page.goto('https://example.test/settings')
 await login('guest')
 await page.fill('#neteaseQuery',' jazz ')
 await page.press('#neteaseQuery','Enter')
 const box=page.locator('#neteaseList')
 await box.waitFor()
 assert.equal(calls[0].query,'jazz')
 assert.match(await box.textContent(),/<b>晨间<\/b>.*<img src=x>.*20 首.*播放 789 次/)
 assert.equal(await box.locator('b,img').count(),0)
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
 await box.getByText('导入',{exact:true}).click()
 await page.locator(cloud?'#wyMsg':'#neteaseMessage').filter({hasText:'完成'}).waitFor()
 await box.getByText('订阅',{exact:true}).click()
 await page.locator('#subscriptionMessage').filter({hasText:'完成'}).waitFor()
 assert.deepEqual(calls.slice(1).map(r=>[r.action,r.input]),[[cloud?'importNetease':'importNeteasePlaylist','123'],['subscribePlaylist','123']])
 await page.click('#logout')
 await login('manual')
 await page.fill('#neteaseQuery','jazz')
 await page.click('#searchNetease')
 await box.waitFor()
 assert.equal(await box.getByText('订阅',{exact:true}).count(),0)
 assert.equal(await box.getByText('导入',{exact:true}).isVisible(),true)
 await page.click('#logout')
 await login('restricted')
 assert.equal(await page.isVisible('#neteaseQuery'),false)
 assert.equal(await page.isVisible('#subscribePlaylist'),true)
})
