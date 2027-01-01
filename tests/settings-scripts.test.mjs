import {openTab} from './settings-navigation.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {build} from 'esbuild'
import {readSource} from '../src/lx/lx-scripts.js'

test('source import refuses redirects and enforces the byte limit without Content-Length',async()=>{
 await assert.rejects(readSource([],302))
 await assert.rejects(readSource([Buffer.alloc(262144),Buffer.alloc(1)],200))
 assert.equal(await readSource([Buffer.from('lx')],200),'lx')
})

test('Worker migrates active D1 row and falls through stale and Ogg URLs in QuickJS',async t=>{
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const DB={
  prepare(query){
   const stmt=sql.prepare(query)
   let values=[]
   return {
    bind(...args){values=args;return this},
    async first(){return stmt.get(...values)},
    async all(){return {results:stmt.all(...values)}},
    async run(){return stmt.run(...values)}
   }
  },
  batch:statements=>Promise.all(statements.map(s=>s.run()))
 }
 // Load the Worker with the same precompiled WASM binding as workerd.
 const entry=`
  export {default} from './cloud-music-worker.js'
  export {resolveWithFallback} from './src/cloud/playback.js'
  export {describeWasmLX} from './src/cloud/cloud-lx-wasm.js'
  export {searchProvider} from './src/cloud/search.js'
 `
 const bundle=await build({stdin:{contents:entry,resolveDir:process.cwd()},
  define:{'import.meta.url':JSON.stringify(import.meta.url)},platform:'node',target:'node22',format:'esm',bundle:true,write:false,plugins:[{name:'wasm',setup(builder){
   builder.onLoad({filter:/\.wasm$/},({path})=>({contents:'export default new WebAssembly.Module(Buffer.from("'+readFileSync(path).toString('base64')+'","base64"))'}))
  }}]})
 const {default:worker,resolveWithFallback,describeWasmLX,searchProvider}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
 const profile=await describeWasmLX(`lx.on('request',()=>{});const a={actions:['musicUrl'],qualitys:['flac','invalid']};
 lx.send('inited',{sources:{wy:a,mg:a,custom_src:a,['__proto__']:a,constructor:a,prototype:a}})`)
 assert.deepEqual(profile.sources,{wy:['flac'],mg:['flac'],custom_src:['flac']})
 const originalFetch=globalThis.fetch
 try{
  globalThis.fetch=async()=>Response.json({result:{songs:[{id:45,name:'测试',artists:[{name:'甲'}],duration:90000}]},
   songResultData:{result:[{copyrightId:'M1',contentId:'C2',name:'测试',singers:[{name:'乙'}]}]}})
  assert.deepEqual((await searchProvider('wy','测试'))[0].refs,{wyId:'45'})
  assert.deepEqual((await searchProvider('mg','测试'))[0].refs,{copyrightId:'M1',contentId:'C2'})
 }finally{globalThis.fetch=originalFetch}
 const html=await (await worker.fetch(new Request('https://example.org/settings'),{})).text()
 assert.match(html,/id="scriptList"/)
 new Function(html.match(/<script>([^]*?)<\/script>/)[1])
 const env={DB,MUSIC_PASS:'test',USERS_JSON:JSON.stringify({lx:'ignored',guest:'guest-secret'})}
 const api=async(action,fields={})=>(await worker.fetch(new Request('https://example.org/api/sources',{method:'POST',
  body:JSON.stringify({u:'lx',p:'test',action,...fields})}),env)).json()
 const script=url=>'lx.on("request",async()=>'+JSON.stringify(url)+');lx.send("inited",{status:true,sources:{kw:{actions:["musicUrl"],qualitys:["128k"]}}})'
 const old=script('https://example.org/a.ogg')
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('active',?,'old')").run(old)
 assert.equal((await api('read')).config.script,old)
 const display={includeChartsInPlaylists:false,titleSuffix:true,enabledCharts:['chart-kw-new']}
 assert.deepEqual((await api('setDisplaySettings',{display})).display,display)
 assert.equal((await api('read')).config.script,old)
 assert.deepEqual((await api('read')).display,display)
 sql.exec("INSERT INTO user_playlists(id,username,name,created,changed,entries) VALUES('pl-1','guest','demo','','','[]')")
 const list=await worker.fetch(new Request('https://example.org/api/sources',{method:'POST',body:JSON.stringify({u:'lx',p:'test',action:'listUsers'})}),env)
 assert.deepEqual((await list.json()).users,[{username:'lx',primary:true,playlists:0},{username:'guest',primary:false,playlists:1}])
 for(const action of ['listUsers','saveScript','addScript','refreshCharts','refreshPool','clearCache','resetCircuit','probe','diagnostics','probeTrack','poolStatus','listScripts']){
  const denied=await worker.fetch(new Request('https://example.org/api/sources',{method:'POST',body:JSON.stringify({u:'guest',p:'guest-secret',action})}),env)
  assert.equal(denied.status,403,action)
 }
 const guestRead=await (await worker.fetch(new Request('https://example.org/api/sources',{method:'POST',body:JSON.stringify({u:'guest',p:'guest-secret',action:'read'})}),env)).json()
 assert.deepEqual(guestRead,{ok:true,user:'guest',admin:false,display,scripts:[]})
 assert.equal((await api('read',{u:['lx']})).ok,false)
 assert.equal((await api('read',{p:['test']})).ok,false)
 assert.equal((await api('importNetease',{u:'guest',p:'guest-secret',input:''})).message,'请输入有效网易云歌单链接或 ID')
 for(const id of ['chart-kw-new','chart-kw-hot']){
  sql.prepare("INSERT INTO charts(id,name,comment,source,updated,tracks,refreshedAt) VALUES(?,?,'','kw','',?,'')").run(id,id,JSON.stringify([{id:'lx-demo',source:'kw',sourceId:'1',title:'Demo',artist:'A'}]))
 }
 const rest=async(action,id='')=>{
  const res=await worker.fetch(new Request('https://example.org/rest/'+action+'?u=guest&p=guest-secret&f=json&id='+id),env)
  return (await res.json())['subsonic-response']
 }
 assert.deepEqual((await rest('getPlaylists')).playlists.playlist.map(p=>p.id),['pl-1','auto-daily','auto-roaming'])
 assert.equal((await rest('getPlaylist','chart-kw-hot')).error.code,70)
 assert.equal((await rest('getPlaylist','chart-kw-new')).playlist.entry[0].title,'Demo 〔酷我 · LX 点播〕')
 await api('setDisplaySettings',{display:{...display,titleSuffix:false,includeChartsInPlaylists:true}})
 assert.deepEqual((await rest('getPlaylists')).playlists.playlist.map(p=>p.id),['pl-1','auto-daily','auto-roaming','chart-kw-new'])
 assert.equal((await rest('getPlaylist','chart-kw-new')).playlist.entry[0].title,'Demo')
 const stale='https://a.kuwo.cn/'+'a'.repeat(32)+'/65000000/song.mp3'
 const good='https://example.org/song.mp3?sig=hidden-value'
 assert.equal((await api('addScript',{script:script(stale)})).ok,true)
 const calls=[]
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  if(url===good)return new Response('ID3demo',{status:206,headers:{'content-type':'audio/mpeg; extra=private'}})
  if(String(url).includes('search.kuwo.cn'))return Response.json({abslist:[{MUSICRID:'MUSIC_123',SONGNAME:'Demo',ARTIST:'A',DURATION:180}]})
  calls.push([url,options.redirect])
  return new Response(script(good))
 })
 for(const url of ['http://127.1','https://foo.ts.net','http://[fd00::1]','http://100.100.100.100','ftp://example.org'])
  assert.equal((await api('addScript',{url})).ok,false)
 const url='https://example.org/source.js'
 assert.equal((await api('addScript',{url})).ok,true)
 assert.deepEqual(calls,[[url,'manual']])
 const items=(await api('listScripts')).scripts
 assert.equal(items.length,3)
 assert.ok(items.every(s=>!('script' in s)))
 const resolve=()=>resolveWithFallback(DB,{source:'kw',sourceId:'123',title:'Demo',artist:'A',duration:180})
 assert.equal((await api('diagnostics',{p:'wrong'})).ok,false)
 sql.prepare("INSERT INTO track_cache VALUES(?,?,?,?)").run('__circuit__:cdn.example.org','1','hard',Date.now()+60000)
 assert.equal((await resolve()).url,good)
 const result=await api('probeTrack',{query:'Demo'})
 assert.equal(result.ok,true)
 assert.equal(result.status,206)
 assert.equal(result.host,'example.org')
 assert.equal(result.ext,'mp3')
 assert.equal(result.contentType,'audio/mpeg')
 assert.doesNotMatch(JSON.stringify(result),/https:|hidden-value|private|[?]/)
 for(let i=0;i<55;i++)await resolve()
 const diag=await api('diagnostics')
 assert.equal(diag.logs.length,50)
 assert.equal(diag.logs[0].mode,'lx-mem')
 assert.doesNotMatch(JSON.stringify(diag),/https:|hidden-value|[?]/)
 assert.equal(diag.cache.memUrlCache,1)
 assert.equal(diag.cache.memTracks,1)
 assert.equal(diag.cache.chartsCache,true)
 assert.equal(diag.circuit[0].host,'cdn.example.org')
 assert.ok(diag.circuit[0].remainingMs>0)
 const cleared=await api('clearCache')
 assert.equal(cleared.cache.memUrlCache,0)
 assert.equal(cleared.cache.memTracks,0)
 assert.equal(cleared.cache.chartsCache,false)
 assert.equal((await rest('getSong','lx-demo')).song.title,'Demo')
 assert.equal(cleared.circuit.length,1)
 const keys=()=>sql.prepare('SELECT key FROM track_cache').all().map(r=>r.key)
 assert.deepEqual(keys(),['__circuit__:cdn.example.org'])
 await resolve()
 assert.deepEqual((await api('resetCircuit')).circuit,[])
 assert.equal(keys().length,1)
 assert.ok(!keys()[0].startsWith('__circuit__:'))
 await api('toggleScript',{id:items[2].id,enabled:false})
 assert.equal((await resolve()).reason,'ogg')
 await api('deleteScript',{id:'active'})
 assert.equal((await resolve()).reason,'expired')
 const failed=await api('diagnostics')
 assert.ok(failed.logs.some(r=>r.reason==='ogg'))
 assert.ok(failed.logs.some(r=>r.reason==='expired'))
 assert.equal(failed.cache.failCache,1)
 assert.equal((await api('clearCache')).cache.failCache,0)

 // The mocked provider only finds the studio recording. A previous cache key or
 // stale merged result must not cause it to replace a requested live recording.
 await api('toggleScript',{id:items[2].id,enabled:true})
 const kw={source:'kw',sourceId:'123',title:'Demo',artist:'A',duration:180}
 const live={...kw,source:'tx',sourceId:'abc',title:'Demo (Live)'}
 const cfg=sql.prepare("SELECT updatedAt,quality FROM lx_scripts WHERE id='active'").get()
 const previousKey=[cfg.updatedAt,cfg.quality,live.source,live.sourceId].join(':')
 sql.prepare("INSERT INTO track_cache VALUES(?,?,?,?)").run(previousKey,good,'128k',Date.now()+60000)
 assert.equal((await resolveWithFallback(DB,{...live,alts:[kw]})).url,null)
 assert.equal((await resolveWithFallback(DB,{...live,title:'Demo',alts:[kw]})).url,good)
 assert.equal((await resolveWithFallback(DB,{...live,sourceId:'def',refs:{_alts:[{...kw,title:'Demo (Live)'}]}})).url,good)
})

test('diagnostics on mobile and desktop render plain text and handle a failed track probe',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(error){
  if(process.env.PLAYWRIGHT_MODULE||error.code!=='ERR_MODULE_NOT_FOUND')throw error
  return t.skip('Provide a local Playwright installation for this browser test')
 }
 const {settingsPage}=await import('../src/settings/settings-page.js')
 const {cloudSettingsHtml}=await import('../src/cloud/settings-html.js')
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage()
 page.setDefaultTimeout(5000)
 const csp=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-test'; script-src 'nonce-test'">`
 const mock=`<script nonce="test">
 window.SETTINGS_BASE='https://test.demo.ts.net:10443'
 window.SETTINGS_AUTH={u:'lx',p:'mock-session'}
 let probes=0
 window.fetch=async(_,opts)=>{
  const {action}=JSON.parse(opts.body)
  if(action==='read')return Response.json({ok:true,admin:true,user:'lx',scripts:[{name:'test',sources:['wy','mg','custom_src','constructor','__proto__']}],config:{providers:['kw','custom_src'],mode:'lx',quality:'128k',script:'saved'}})
  if(action==='probeTrack')return Response.json({ok:false,matchedCount:0,mode:'probe',reason:'no-match',ms:5})
  if(action==='probeFunctionGraph'){
   const n=++probes
   if(n!==2)await new Promise(done=>window.finishProbe=done)
   return Response.json({ok:true,available:n===1,ms:n*13,url:'private-address'})
  }
  const functionGraph=action==='resetCircuit'?undefined:{requests:17+probes,hits:12,fallbacks:5,remainingMs:probes?0:3201,key:'private-key'}
  const circuit=action==='resetCircuit'?[]:[{host:'cdn.example.org',fails:3,remainingMs:5000}]
  const playback=action==='resetCircuit'?undefined:action==='clearCache'?{limit:200,total:0,avgMs:null,p95Ms:null}:
   {limit:200,total:8,successes:7,failures:1,cacheHits:4,redirects:3,fallbacks:2,retries:0,avgMs:41,p95Ms:123,privateField:'redacted-value'}
  const health=action==='resetCircuit'?[]:action==='clearCache'?undefined:[
   {source:'kw',name:'<b>备用</b>',scriptId:'hidden-id',failures:3,remainingMs:4901},
   {source:'custom_src',scriptId:'hidden-id',failures:1,remainingMs:0}]
  return Response.json({ok:true,playback,health,circuit,functionGraph,cache:{cache:action==='clearCache'?0:2,failCache:1},
   logs:[{at:1,title:'<b>Demo</b>',source:'kw',ok:true,mode:'cache',ms:20,host:'cdn.example.org'}]})
 }
 </script>`
 for(const cloud of [false,true])for(const width of [375,1280]){
  const html=(cloud?cloudSettingsHtml():settingsPage('test')).replace('<head>','<head>'+(cloud?'':csp)+mock)
  await page.setViewportSize({width,height:800})
  const origin='https://settings.example/'+(cloud?'cloud':'node')+'/'+width
  await page.route(origin,route=>route.fulfill({contentType:'text/html',body:html}))
  await page.goto(origin)
  if(cloud){
   await page.fill('#u','lx')
   await page.fill('#p','mock-session')
   await page.click('#loginBtn')
  }else{
   await page.waitForSelector('#provider-custom_src',{state:'attached'})
   assert.equal(await page.isChecked('#provider-custom_src'),true)
   assert.equal(await page.locator('#wy,#mg').count(),2)
   assert.equal(await page.locator('#provider-constructor,#provider-__proto__').count(),0)
  }
  await openTab(page,'diagnostics')
  await page.waitForSelector('#resolveLogs td')
  assert.match(await page.innerText('#resolveLogs'),/<b>Demo<\/b>/)
  assert.deepEqual(await page.locator('#playbackStats dd').allTextContents(),['8','87.5%','41 ms','123 ms','50%','2','0','3'])
  assert.match(await page.innerText('#playbackCard'),/当前实例最近 200 次/)
  assert.doesNotMatch(await page.innerText('#playbackCard'),/redacted-value/)
  assert.deepEqual(await page.locator('#sourceHealth td').allTextContents(),[
   '<b>备用</b>','酷我','3 次','已降低（剩余 5 秒）',
   '未命名脚本','custom_src','1 次','未降低'
  ])
  assert.equal(await page.locator('#sourceHealth b').count(),0)
  assert.doesNotMatch(await page.innerText('#sourceHealth'),/hidden-id/)
  assert.equal(await page.isVisible('#functionGraphInfo'),true)
  assert.match(await page.innerText('#functionGraphInfo'),/请求 17.*命中 12.*回退 5.*冷却剩余 4 秒/)
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  await page.click('#probeFunctionGraph')
  assert.equal(await page.isDisabled('#probeFunctionGraph'),true)
  await page.evaluate(()=>window.finishProbe())
  await page.getByText(/节点可用.*13 ms/).waitFor()
  assert.match(await page.innerText('#functionGraphInfo'),/请求 18/)
  await page.click('#probeFunctionGraph')
  await page.getByText(/节点不可用.*26 ms/).waitFor()
  assert.doesNotMatch(await page.innerText('#functionGraphInfo'),/private-key|private-address/)
  await page.click('#clearCache')
  await page.getByText('播放地址 0',{exact:false}).waitFor()
  assert.match(await page.innerText('#playbackCard'),/暂无起播请求/)
  assert.doesNotMatch(await page.innerText('#playbackCard'),/NaN|null|87.5%/)
  assert.equal(await page.isVisible('#sourceHealthCard'),false)
  await page.click('#resetCircuit')
  await page.getByText('当前无熔断域名').waitFor()
  assert.equal(await page.isVisible('#functionGraphInfo'),false)
  assert.equal(await page.isVisible('#playbackCard'),false)
  assert.equal(await page.innerText('#sourceHealth'),'近期无脚本解析失败记录')
  await page.fill('#probeQuery','Demo')
  await page.click('#probeTrack')
  await page.getByText('未找到歌曲',{exact:false}).waitFor()
  await page.waitForSelector('#playbackStats dd')
  await page.click('#probeFunctionGraph')
  await page.click('#logout')
  if(!cloud){
   await page.evaluate(()=>window.finishProbe())
   assert.equal(await page.textContent('#playbackStats'),'')
   assert.equal(await page.textContent('#sourceHealth'),'')
  }else{
   await page.waitForSelector('#loginBtn')
  }
  assert.equal(await page.isVisible('#functionGraphInfo'),false)
  assert.equal(await page.textContent('#functionGraphResult'),'')
  assert.equal(await page.textContent('#functionGraphStats'),'')
 }
})
