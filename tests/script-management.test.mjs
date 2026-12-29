import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {createPanel} from '../src/settings/panel.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'
import {createSourceHealth} from '../src/shared/source-health.js'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'

const script=(version='1.0',name='Test')=>'/*\n @name '+name+'\n @version '+version+'\n */\n'+
 'lx.on("request",({info})=>info.type==="320k"?"https://example.org/demo.mp3?token=private":"");'+
 'lx.send("inited",{status:true,sources:{kw:{actions:["musicUrl"],qualitys:["128k","320k"]}}})'
const url='https://example.org/source.js?token=source-secret'

async function fixture(t,cloud){
 const dir=mkdtempSync(join(tmpdir(),'lx-script-management-'))
 const source={current:script(),requests:0}
 const get=async value=>{
  assert.equal(value,url)
  source.requests++
  return source.fetch?source.fetch():source.current
 }
 const search=q=>q==='demo'?[{source:'kw',sourceId:'7',title:'demo',artist:'test',duration:150,refs:{rid:'7'}}]:[]
 let dispatch,restart,refresh,sql,tick
 t.after(()=>{sql?.close();rmSync(dir,{force:true,recursive:true})})
 if(!cloud){
  restart=()=>{
   const panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass:'demo',fallbackSearch:search,importer:get,localLibrary:{tracks:()=>[]}})
   panel.users.guest='demo'
   dispatch=req=>panel.handle(req)
   refresh=()=>panel.refreshScripts()
   tick=()=>panel.runScheduledSync()
  }
 }else{
  sql=new DatabaseSync(':memory:')
  sql.exec(readFileSync('cloud-schema.sql','utf8'))
  const DB={prepare(q){
   const stmt=sql.prepare(q)
   function bind(...args){return {bind,first:async()=>stmt.get(...args),run:async()=>stmt.run(...args),all:async()=>({results:stmt.all(...args)})}}
   return bind()
  },async batch(queries){
   sql.exec('BEGIN')
   try{const result=await Promise.all(queries.map(s=>s.run()));sql.exec('COMMIT');return result}
   catch(e){sql.exec('ROLLBACK');throw e}
  }}
  const env={MUSIC_PASS:'demo',USERS_JSON:'{"guest":"demo"}',DB}
  t.mock.method(globalThis,'fetch',async raw=>{
   const u=new URL(raw)
   if(u.hostname==='search.kuwo.cn')return Response.json({abslist:search(u.searchParams.get('all')).map(r=>({
    MUSICRID:'MUSIC_'+r.sourceId,SONGNAME:r.title,ARTIST:r.artist,DURATION:r.duration
   }))})
   return new Response(await get(u.href))
  })
  restart=async()=>{
   const api=await loadWorker('src/cloud/settings-api.js')
   dispatch=req=>api.handleApi(req,env)
   refresh=()=>api.refreshCloudScripts(DB)
   tick=async()=>{
    const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
    const jobs=[]
    await worker.scheduled({cron:'*/2 * * * *',scheduledTime:Date.UTC(2026,1,17,2,2)},env,{waitUntil:p=>jobs.push(p)})
    await Promise.all(jobs)
   }
  }
 }
 await restart()
 async function send(action,fields={},u='lx'){
  const r=await dispatch(new Request('https://example.org/api/sources',{method:'POST',
   headers:{'content-type':'application/json'},body:JSON.stringify({u,p:'demo',action,...fields})}))
  return {status:r.status,...await r.json()}
 }
 return {send,source,restart,refresh:()=>refresh(),tick:()=>tick()}
}

test('per-script stats use the latest 100 resolution attempts, protect request details and reset on version change',()=>{
 const health=createSourceHealth()
 const entry={id:'main',updatedAt:'v1'}
 for(let i=0;i<100;i++)health.record('kw',entry,true,{ms:i})
 health.record('kw',entry,false,{ms:100,reason:'timeout'})
 assert.deepEqual(health.summary(entry),{total:100,successes:99,avgMs:51,lastFailure:'timeout'})
 health.record('kw',entry,false,{ms:123,reason:'private?token'})
 assert.equal(health.summary(entry).lastFailure,'unavailable')
 assert.equal(health.summary({...entry,updatedAt:'v2'}),null)
})

for(const cloud of [false,true]){
 const side=cloud?'Cloud':'Node'
 test(side+' background scheduler applies a due opt-in update and leaves current versions alone',async t=>{
  const {send,tick,source}=await fixture(t,cloud)
  const {scripts:[{id,updatedAt}]}=await send('addScript',{url})
  source.current=script('2.1')
  await tick()
  assert.equal(source.requests,1)
  await send('setScriptAutoUpdate',{id,updatedAt,enabled:true})
  await tick()
  assert.equal((await send('listScripts')).scripts[0].version,'2.1')
  await tick()
  assert.equal(source.requests,2)
 })
 test(side+' browser manages probes, updates, rollback and drag order',async t=>{
  let chromium
  try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
  catch(error){
   if(process.env.PLAYWRIGHT_MODULE||error.code!=='ERR_MODULE_NOT_FOUND')throw error
   return t.skip('Provide a local Playwright installation')
  }
  const browser=await chromium.launch({channel:'chrome',headless:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:375,height:812}})
  page.setDefaultTimeout(4500)
  const {send,source}=await fixture(t,cloud)
  if(!cloud)await send('save',{config:{mode:'lx',providers:['kw'],script:script('0.1','First')}})
  else await send('addScript',{script:script('0.1','First')})
  await send('addScript',{url})
  const errors=[],probes=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('dialog',dialog=>dialog.accept())
  await page.route('**/*',async route=>{
   const request=route.request()
   if(request.url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:cloud?cloudSettingsHtml():settingsPage('test')})
   if(!request.url().endsWith('/api/sources'))return route.abort()
   const {action,...fields}=request.postDataJSON()
   if(action==='probeScript')probes.push(fields.probeQuality)
   const {status,...json}=await send(action,fields)
   return route.fulfill({status,json})
  })
  await page.goto('https://example.org/settings')
  await page.fill('input[autocomplete=username]','lx')
  await page.fill('input[autocomplete^=current-]','demo')
  await page.click(cloud?'#loginBtn':'#connect')
  await page.waitForSelector('#logout')
  if(!await page.isVisible('#tab-sources'))await page.click('#menuToggle')
  await page.click('#tab-sources')
  const rows=page.locator('#scriptList article')
  await rows.first().waitFor()
  assert.equal(await rows.count(),2)
  assert.match(await rows.nth(1).innerText(),/320k/)
  await page.click('#scriptTests summary')
  await page.fill('#scriptQuery','demo')
  await page.selectOption('#scriptPlatform','kw')
  await page.selectOption('#scriptQuality','320k')
  await page.click('#scriptBatch')
  await page.getByText('检测完成，2/2 项解析成功').waitFor()
  assert.deepEqual(probes,['320k','320k'])
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  await page.selectOption('#scriptQuality','128k')
  await rows.nth(1).getByRole('button',{name:'检测',exact:true}).click()
  await page.getByText('检测完成，0/1 项解析成功').waitFor()
  assert.deepEqual(probes,['320k','320k','128k'])
  await page.setViewportSize({width:1280,height:940})
  await rows.first().evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
  await rows.nth(1).locator('strong').dragTo(rows.first().locator('strong'))
  await rows.first().getByText('Test',{exact:false}).first().waitFor()
  source.current=script('2.0')
  await rows.first().getByRole('button',{name:'检查更新'}).click()
  await rows.first().getByText('2.0',{exact:false}).first().waitFor()
  await rows.first().getByRole('button',{name:'开启自动更新'}).click()
  await rows.first().getByRole('button',{name:'关闭自动更新'}).waitFor()
  await rows.first().getByRole('button',{name:'回退到 1.0'}).click()
  await rows.first().getByRole('button',{name:'回退到 2.0'}).waitFor()
  assert.match(await rows.first().innerText(),/开启自动更新/)
  assert.deepEqual(errors,[])
 })
 test(side+' guarded updates require previewed bytes, survive restart and roll back exactly one version',async t=>{
  const {send,source,restart}=await fixture(t,cloud)
  const initial=await send('addScript',{url})
  const [{id,updatedAt}]=initial.scripts
  const list=async()=>(await send('listScripts')).scripts[0]
  assert.equal(initial.scripts[0].linked,true)
  assert.equal(initial.scripts[0].autoUpdate,false)
  assert.doesNotMatch(JSON.stringify(initial),/source\.js|source-secret/)
  for(const action of ['checkScriptUpdate','applyScriptUpdate','rollbackScript','setScriptAutoUpdate']){
   assert.equal((await send(action,{id,updatedAt},'guest')).status,403)
  }
  await restart()
  const check=()=>send('checkScriptUpdate',{id,updatedAt})
  assert.equal((await check()).changed,false)
  source.current=script('2.0')
  const preview=await check()
  assert.equal(preview.version,'2.0')
  assert.equal(preview.changed,true)
  assert.doesNotMatch(JSON.stringify(preview),/lx\.send|https:|private/)
  assert.equal((await list()).version,'1.0')
  const apply=()=>send('applyScriptUpdate',{id,updatedAt,digest:preview.digest})
  source.current=script('3.0')
  assert.equal((await apply()).ok,false)
  assert.equal((await list()).version,'1.0')
  source.current=script('2.0')
  assert.equal((await apply()).ok,true)
  assert.equal((await apply()).ok,false)
  await restart()
  const fresh=await list()
  assert.equal(fresh.version,'2.0')
  assert.equal(fresh.previousVersion,'1.0')
  assert.equal((await send('rollbackScript',{id,updatedAt})).ok,false)
  assert.equal((await send('rollbackScript',{id,updatedAt:fresh.updatedAt})).ok,true)
  const restored=await list()
  assert.equal(restored.version,'1.0')
  assert.equal(restored.autoUpdate,false)
  assert.equal(restored.previousVersion,'2.0')
  assert.doesNotMatch(JSON.stringify(restored),/lx\.send|https:|private/)
 })

 test(side+' scheduled HTTPS updates are opt-in, throttled and guarded against broken or regressing releases',async t=>{
  const {send,source,refresh,restart}=await fixture(t,cloud)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const {scripts}=await send('addScript',{url})
  const [{id,updatedAt}]=scripts
  const list=async()=>(await send('listScripts')).scripts[0]
  await refresh()
  assert.equal(source.requests,1)
  assert.equal((await send('setScriptAutoUpdate',{id,updatedAt,enabled:true})).ok,true)
  source.current=script('2.0')
  await refresh()
  assert.equal((await list()).version,'2.0')
  await restart()
  await refresh()
  assert.equal(source.requests,2)
  for(const invalid of ['not a script',script('1.0'),script('3.0','Other'),script('3.0').replace(',"320k"','')]){
   now+=86400001
   source.current=invalid
   await refresh()
   assert.equal((await list()).version,'2.0')
   assert.equal((await list()).updateStatus,'failed')
   const calls=source.requests
   await refresh()
   assert.equal(source.requests,calls)
  }
  now+=86400001
  source.current=script('3.0')
  await refresh()
  assert.equal((await list()).version,'3.0')
  const fresh=await list()
  await send('rollbackScript',{id,updatedAt:fresh.updatedAt})
  now+=86400001
  await refresh()
  assert.equal((await list()).version,'2.0')
  assert.equal((await list()).autoUpdate,false)
 })

 test(side+' late scheduled checks cannot revive a deleted source or replace manual edits',async t=>{
  const {send,source,refresh}=await fixture(t,cloud)
  const {scripts}=await send('addScript',{url})
  const [{id,updatedAt}]=scripts
  assert.equal((await send('setScriptAutoUpdate',{id,updatedAt,enabled:true})).ok,true)
  const started=Promise.withResolvers(),waiting=Promise.withResolvers()
  source.fetch=()=>{started.resolve();return waiting.promise}
  const late=refresh()
  await started.promise
  assert.equal((await send('deleteScript',{id})).ok,true)
  waiting.resolve(script('2.0'))
  await late
  assert.deepEqual((await send('listScripts')).scripts,[])
 })

 test(side+' user-edited scripts are not silently overwritten by future scheduled updates',async t=>{
  const {send,source,refresh}=await fixture(t,cloud)
  const {scripts}=await send('addScript',{url})
  const [{id,updatedAt}]=scripts
  assert.equal((await send('setScriptAutoUpdate',{id,updatedAt,enabled:true})).ok,true)
  await send('saveScript',{id,script:script('manual')})
  source.current=script('3.0')
  await refresh()
  const saved=(await send('listScripts')).scripts[0]
  assert.equal(saved.version,'manual')
  assert.equal(saved.previousVersion,'1.0')
  assert.equal(saved.autoUpdate,false)
  assert.equal(source.requests,1)
 })

 test(side+' targeted checks resolve only declared platform/quality without exposing or caching a URL',async t=>{
  const {send}=await fixture(t,cloud)
  const {scripts}=await send('addScript',{script:script()})
  const [{id}]=scripts
  assert.deepEqual(scripts[0].qualities,{kw:['128k','320k']})
  const fields={id,source:'kw',query:'demo',probeQuality:'320k'}
  const probe=changes=>send('probeScript',{...fields,...changes})
  assert.equal((await send('probeScript',fields,'guest')).status,403)
  const ok=await probe()
  assert.equal(ok.ok,true)
  assert.equal(ok.result.ok,true)
  assert.ok(ok.result.ms>=0)
  assert.doesNotMatch(JSON.stringify(ok),/https:|private|token|lx\.send/)
  assert.equal((await probe({probeQuality:'128k'})).result.reason,'unavailable')
  assert.equal((await probe({query:'missing'})).result.reason,'no-match')
  assert.equal((await probe({source:'tx'})).status,400)
  assert.equal((await probe({probeQuality:'flac'})).status,400)
  assert.equal((await probe({id:'other'})).status,400)
  assert.equal((await send('listScripts')).scripts[0].stats,null)
 })
 test(side+' moves a script to the requested priority and rejects invalid positions',async t=>{
  const {send}=await fixture(t,cloud)
  for(let i=1;i<=3;i++)await send('addScript',{script:script('v'+i)})
  const {scripts}=await send('listScripts')
  const id=scripts[2].id
  assert.equal((await send('moveScript',{id,position:3})).ok,false)
  const changed=await send('moveScript',{id,position:0})
  assert.deepEqual(changed.scripts.map(s=>s.version),['v3','v1','v2'])
  assert.deepEqual((await send('listScripts')).scripts.map(s=>s.priority),[0,1,2])
 })
}
