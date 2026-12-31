import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {collection} from '../src/library/collection.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {createHistory,failureStats} from '../src/shared/diagnostics.js'
import {settingsPage} from '../src/settings/settings-page.js'
import {openTab} from './settings-navigation.mjs'

const track={id:'local-demo',title:'样本',artist:'歌手',artistId:'artist-a',album:'专辑',albumId:'album-a',coverArt:'local-demo'}
const unsafe='https://cdn.example.org/track?sig=private-value'
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'lx-diagnostics-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const db={lx:collection(':memory:'),guest:collection(':memory:',{username:'guest'})}
 t.after(()=>Object.values(db).forEach(c=>c.close()))
 const localLibrary={tracks:()=>[track],extra(action,p,id){
  if(action==='getLyrics'&&!p.has('id'))return {lyrics:{value:unsafe}}
  if(action==='getCoverArt'&&id===track.id)return new Response('image',{headers:{'Content-Type':'image/jpeg'}})
 }}
 const panel=createPanel({testing:true,dataDir:pathToFileURL(dir+'/'),pass:'admin-test',localLibrary,
  collections:db.lx,collectionsFor:name=>db[name],fallbackSearch:async()=>[{id:'lx-test',title:'样本',artist:'甲',source:'kw',sourceId:'1'}]})
 panel.users.guest='guest-test'
 const send=async(action,fields={})=>{
  const response=await panel.handle(new Request('https://panel.test/api/sources',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({u:'lx',p:'admin-test',action,...fields})}))
  return {code:response.status,...await response.json()}
 }
 return {db,send,localLibrary}
}

test('failure ranking counts successful attempts and only exposes safe fields',()=>{
 const history=createHistory()
 const row={id:'lx-one',artist:'甲',title:'样本',source:'kw',url:unsafe}
 const log=history.record(row,Date.now(),{url:unsafe,mode:'cache'})
 assert.equal(log.trackId,row.id)
 assert.equal(log.artist,row.artist)
 const logs=[{...log,at:5},{...log,at:4,ok:false,reason:'expired'},{...log,at:3,ok:false,reason:'timeout'},
  {...log,trackId:'lx-two',source:'tx',at:2,ok:false,reason:'upstream'},
  {...log,trackId:'lx-three',source:'kg',at:1},
  {source:'kw',title:unsafe,artist:'Bearer private-value',trackId:unsafe,reason:unsafe,ok:false,at:0,p:'private-value'}]
 const stats=failureStats(logs)
 assert.deepEqual(stats.tracks.map(r=>r.trackId),['lx-two','lx-one'])
 assert.deepEqual(stats.tracks[1],{trackId:'lx-one',source:'kw',artist:'甲',title:'样本',attempts:3,failures:2,failureRate:2/3,lastReason:'expired',lastAt:4})
 assert.deepEqual(stats.platforms.map(r=>[r.source,r.attempts,r.failureRate]),[['tx',1,1],['kw',4,.75],['kg',1,0]])
 assert.doesNotMatch(JSON.stringify(stats),/private-value|cdn\.example|sig=|Bearer/)
})

test('all diagnostic actions enforce admin authentication and return only diagnostic data',async t=>{
 const {send}=fixture(t)
 for(const action of ['selfCheck','failureStats','cleanupMissing']){
  assert.equal((await send(action,{p:'wrong'})).code,401)
  assert.equal((await send(action,{u:'guest',p:'guest-test',admin:true,dryRun:false})).code,403)
 }
 assert.deepEqual((await send('failureStats')).tracks,[])
 await send('probeTrack',{query:'样本'})
 const stats=await send('failureStats')
 assert.equal(stats.tracks[0].trackId,'lx-test')
 assert.equal(stats.platforms[0].failureRate,1)
})

test('in-process checks validate Subsonic bodies, isolate failures and never expose them',async t=>{
 const {send,localLibrary}=fixture(t)
 t.mock.method(globalThis,'fetch',()=>assert.fail('unexpected network request'))
 const {results,code}=await send('selfCheck')
 assert.equal(code,200)
 assert.deepEqual(results.map(r=>r.action),['getScanStatus','getIndexes','getArtists','search3','search3','getLyrics','getCoverArt','getPlaylists'])
 assert.ok(results.every(r=>r.ok&&r.status===200&&r.ms>=0&&typeof r.note==='string'))
 assert.deepEqual(results.map(r=>r.count),[1,1,1,1,1,1,1,0])
 assert.doesNotMatch(JSON.stringify(results),/admin-test|private-value|样本/)
 localLibrary.extra=action=>{
  if(action==='getLyrics')throw Error(unsafe)
 }
 const failed=await send('selfCheck')
 assert.deepEqual(failed.results.filter(r=>!r.ok).map(r=>r.action),['getLyrics','getCoverArt'])
 assert.doesNotMatch(JSON.stringify(failed),/private-value|admin-test/)
 localLibrary.tracks=()=>[]
 assert.equal((await send('selfCheck')).results.find(r=>r.action==='getCoverArt').status,0)
})

function seed(db){
 const ids=['local-demo','lx-gone','local-demo','local-gone','svc-offline','live-1910','lx-gone']
 for(const c of Object.values(db))c.backup.merge({tracks:[],stars:[],stats:[],marks:[],playlists:[
  {id:'pl-list',name:'清单',comment:'保留',shared:1,created:'2026',changed:'2026',entries:ids,importKey:null}]})
 db.guest.backup.merge({tracks:[{id:'lx-gone',source:'kw',sourceId:'1',title:'歌',artist:'甲',album:'',duration:0,refs:{}}],stars:[],stats:[],marks:[],playlists:[]})
 return ids
}
test('cleanup previews by account, preserves valid duplicates and refuses stale previews',async t=>{
 const {send,db,localLibrary}=fixture(t)
 const ids=seed(db)
 const read=c=>c.backup.read().playlists[0]
 const preview=await send('cleanupMissing')
 assert.equal(preview.dryRun,true)
 assert.equal(preview.removed,0)
 assert.equal(preview.playlistsAffected,2)
 assert.equal(preview.items.length,4)
 assert.deepEqual(read(db.lx).entries,ids)
 assert.equal((await send('cleanupMissing',{dryRun:'false'})).code,400)
 localLibrary.scanning=true
 assert.equal((await send('cleanupMissing',{dryRun:false})).code,409)
 localLibrary.scanning=false
 localLibrary.tracks=()=>[track,{...track,id:'local-gone'}]
 assert.equal((await send('cleanupMissing',{dryRun:false,preview:preview.preview})).code,409)
 assert.deepEqual(read(db.lx).entries,ids)
 localLibrary.tracks=()=>[track]
 const result=await send('cleanupMissing',{dryRun:false,preview:preview.preview})
 assert.equal(result.removed,4)
 assert.deepEqual(read(db.lx).entries,ids.filter(id=>!id.endsWith('-gone')))
 assert.deepEqual(read(db.guest).entries,ids.filter(id=>id!=='local-gone'))
 assert.equal(read(db.lx).comment,'保留')
 assert.equal(read(db.lx).shared,1)
 assert.equal((await send('cleanupMissing',{dryRun:false})).removed,0)
})

test('mobile admin can inspect results, cancel cleanup and confirm once, guest sees no tools',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e;return t.skip('Playwright unavailable')}
 const {db,send}=fixture(t)
 seed(db)
 await send('probeTrack',{query:'样本'})
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 const page=await browser.newPage({viewport:{width:375,height:812}})
 page.setDefaultTimeout(5000)
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/*',async route=>{
  if(route.request().url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:settingsPage('test')})
  if(!route.request().url().endsWith('/api/sources'))return route.abort()
  const data=route.request().postDataJSON()
  const {code,...json}=await send(data.action,data)
  return route.fulfill({status:code,json})
 })
 const login=async user=>{
  await page.fill('#loginUsername',user)
  await page.fill('input[autocomplete^=current-]',user==='lx'?'admin-test':'guest-test')
  await page.click('#connect')
  await page.waitForSelector('#logout')
 }
 await page.goto('https://panel.test/settings')
 await login('lx')
 await openTab(page,'diagnostics')
 await page.click('#adminDiagnostics > summary')
 await page.click('#selfCheck')
 await page.waitForSelector('#protocolResults td')
 assert.equal(await page.locator('#protocolResults tr').count(),9)
 assert.equal(await page.locator('#protocolResults tr:last-child td:nth-child(4)').textContent(),'1')
 await page.click('#failureStats')
 await page.waitForSelector('#failedTracks td')
 assert.match(await page.innerText('#failedTracks'),/样本.*酷我.*100%.*无法解析/)
 await page.click('#previewMissing')
 await page.waitForSelector('#cleanupMissing')
 assert.equal(await page.locator('#missingItems tr').count(),5)
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 page.once('dialog',dialog=>dialog.dismiss())
 await page.click('#cleanupMissing')
 assert.equal((await send('cleanupMissing')).items.length,4)
 page.once('dialog',dialog=>dialog.accept())
 await page.click('#cleanupMissing')
 await page.waitForFunction(()=>document.querySelector('#cleanupStatus').textContent.includes('移除 4 条'))
 assert.equal((await send('cleanupMissing')).items.length,0)
 await page.click('#logout')
 await login('guest')
 assert.ok(await page.isHidden('#tab-diagnostics'))
 assert.ok(await page.isHidden('#adminDiagnostics'))
 assert.equal(await page.locator('#adminDiagnostics td').count(),0)
 assert.deepEqual(errors,[])
})
