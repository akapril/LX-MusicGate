import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Readable} from 'node:stream'
import {openTab} from './settings-navigation.mjs'
import {settingsPage} from '../src/settings/settings-page.js'
import {cloudSettingsHtml} from '../src/cloud/settings-html.js'
import {loadWorker} from '../scripts/load-worker.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {collection} from '../src/library/collection.mjs'
import {defaults} from '../src/shared/permissions.js'
import {digest32} from '../src/cloud/track.js'
import {parsePlaylistSearchQuery,parseUserPlaylistQuery,parseVirtualPlaylistId,parseVirtualUserPlaylistId,searchPlaylistsBySource,fetchPlaylistTracksBySource} from '../src/providers/playlist-search.js'

test('only explicit playlist prefixes and well-formed virtual IDs are recognized',()=>{
 for(const [source,prefixes] of Object.entries({wy:['歌单','网易歌单','网易云歌单','wy歌单'],tx:['QQ歌单','qq歌单','QQ音乐歌单'],kg:['酷狗歌单','kg歌单']})){
  for(const prefix of prefixes)for(const sep of [' ',':','：']){
   assert.deepEqual(parsePlaylistSearchQuery(prefix+sep+'  华语 '),{source,query:'华语'})
  }
  assert.deepEqual(parseVirtualPlaylistId('plsearch-'+source+'-AB12'),{source,id:'AB12'})
 }
 for(const q of [null,{},'歌单','歌单:  ','歌单摇滚','我的歌单 华语','QQ 华语','歌单 '+'a'.repeat(101),'歌单 a\x00b','歌单 \n华语','歌单\t词'])assert.equal(parsePlaylistSearchQuery(q),null)
 for(const id of [null,['plsearch-wy-1'],'plsearch-kw-1','plsearch-kg-','plsearch-tx-1&x','plsearch-wy-../','plsearch-wy-'+'a'.repeat(33)])assert.equal(parseVirtualPlaylistId(id),null)
})

const qq={dissid:'42',dissname:'<em>清</em>\x01晨 &amp; 雨',creator:{name:'小\n明'},song_count:1,listennum:'300',imgurl:'http://img.example.org/tx'}
const kg={specialid:42,specialname:'清\x00晨 &amp; 雨',nickname:'小\x7f明',songcount:1,playcount:300,imgurl:'http://img.example.org/{size}/kg'}
const hash='ab'.repeat(16)
const urls=[]
function upstream(url,{headers}){
 urls.push(url)
 const u=new URL(url)
 if(u.hostname==='c.y.qq.com')assert.equal(headers.Referer,'https://y.qq.com/')
 switch(u.pathname){
 case '/api/search/get':return {code:200,result:{playlists:[{id:42,name:'清晨',creator:{nickname:'小明'},trackCount:1,coverImgUrl:'http://img.example.org/wy'}]}}
 case '/api/v6/playlist/detail':return {code:200,playlist:{name:'清晨',tracks:[{id:123,name:'明天',ar:[{name:'歌手'}],al:{name:'专辑'},dt:125000}]}}
 case '/soso/fcgi-bin/client_music_search_songlist':return {code:0,data:{list:[qq]}}
 case '/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg':return {code:0,cdlist:[{dissname:'清晨 &amp; 雨',songlist:[
  {songmid:'Mid9',songid:456,strMediaMid:'File9',songname:'明天',singer:[{name:'歌手'}],albumname:'专辑',albummid:'Album9',interval:125}
 ]}]}
 case '/api/v3/search/special':return {status:1,data:{info:[kg]}}
 case '/api/v3/special/song':return {status:1,data:{info:[{hash,audio_id:789,album_audio_id:222,filename:'歌手 - 明天',duration:125}]}}
 default:throw Error('Unexpected provider request '+url)
 }
}

test('QQ and Kugou search sanitize public fields, validate IDs, reject bad upstream and coalesce requests',async()=>{
 for(const source of ['tx','kg']){
  const tx=source==='tx',item=tx?qq:kg,field=tx?'dissid':'specialid'
  const rows=['42&x=1','12a',[],1.2,null,Number.MAX_SAFE_INTEGER+1].map(id=>({...item,[field]:id}))
  rows.push(item,{...item,[field]:43,imgurl:'http://127.0.0.1/path'})
  let reads=0
  const read=url=>{
   reads++
   assert.match(url,/a%20%26%20b/)
   if(tx&&reads===1)return {code:-3003}
   if(tx)assert.match(url,/platform=yqq.json/)
   return {data:{[tx?'list':'info']:rows}}
  }
  const [a,b]=await Promise.all([1,2].map(()=>searchPlaylistsBySource(source,'a & b',read)))
  assert.equal(reads,tx?2:1)
  assert.deepEqual(a,b)
  assert.equal(a.length,2)
  assert.deepEqual(a[0],{id:'42',name:'清晨 & 雨',source,creator:'小明',trackCount:1,playCount:300,coverUrl:'https://img.example.org/'+(tx?'tx':'240/kg')})
  assert.equal(a[1].coverUrl,null)
  for(const invalid of [null,{}, {data:{list:{},info:null}}, {code:-1,status:0,data:{list:[],info:[]}}]){
   await assert.rejects(searchPlaylistsBySource(source,'x',()=>invalid),{code:'PLAYLIST_SEARCH_UNAVAILABLE'})
   await assert.rejects(fetchPlaylistTracksBySource(source,'42',()=>invalid),{code:'PLAYLIST_SEARCH_UNAVAILABLE'})
  }
  for(const id of ['x','12&evil',{},['1']])await assert.rejects(fetchPlaylistTracksBySource(source,id,read),{code:'INVALID_PLAYLIST'})
  assert.equal(reads,tx?2:1)
 }
})

const origin='https://example.org'
async function fixture(t,cloud){
 urls.length=0
 const worker=(await loadWorker(cloud?'src/cloud/cloud-music-worker.js':'src/server/worker.js')).default
 const dir=mkdtempSync(join(tmpdir(),'lx-virtual-'))
 const env={MUSIC_PASS:'demo',USERS_JSON:'{"guest":"demo","blocked":"demo"}'}
 let sql,settings,played,normal=0
 const play=row=>{played=row;return 'https://example.org/'+row.id+'.mp3'}
 const ctx={builtin:async row=>({src:'test',url:play(row)})}
 if(cloud){
  sql=new DatabaseSync(':memory:')
  sql.exec(readFileSync('cloud-schema.sql','utf8'))
  env.DB={
   prepare(query){
    const stmt=sql.prepare(query)
    function bind(...args){
     return {bind,first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>query.startsWith("SELECT")?{results:stmt.all(...args)}:stmt.run(...args)}
    }
    return bind()
   },
   batch:stmts=>Promise.all(stmts.map(s=>s.run()))
  }
  settings=req=>worker.fetch(req,env)
  t.mock.method(globalThis,'fetch',async(url,options)=>new URL(url).hostname==='img.example.org'?
   new Response(url,{headers:{'Content-Type':'image/png'}}):Response.json(upstream(url,options)))
 }else{
  const file=join(dir,'guest.db')
  const store=collection(file,{username:'guest'})
  sql=new DatabaseSync(file)
  t.after(()=>store.close())
  const open=async(url,options)=>{
   const image=new URL(url).hostname==='img.example.org'
   const body=image?url:JSON.stringify(upstream(url,options))
   return Object.assign(Readable.from([body]),{statusCode:200,headers:{'content-type':image?'image/png':'application/json'}})
  }
  env.collectionsFor=u=>u==='guest'?store:null
  const panel=createPanel({testing:true,pass:'demo',dataDir:pathToFileURL(dir+'/'),collectionsFor:env.collectionsFor,open})
  env.users=panel.users
  env.users.guest=env.users.blocked='demo'
  env.panel={...panel,lxStreamEnabled:true,lxCharts:async()=>[],lxStreamWarm:null,lxStreamPlay:async(_,row)=>Response.redirect(play(row))}
  env.providerSearch=()=>{normal++;return []}
  settings=panel.handle
 }
 t.after(()=>{sql.close();rmSync(dir,{recursive:true,force:true})})
 const api=(action,fields={},u='guest')=>settings(new Request(origin+'/api/sources',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({u,p:'demo',action,...fields})}))
 const request=(action,params={},u='guest')=>worker.fetch(new Request(origin+'/rest/'+action+'.view?'+new URLSearchParams({u,p:'demo',f:'json',...params})),env,ctx)
 const call=async(...args)=>(await (await request(...args)).json())['subsonic-response']
 assert.equal((await api('setUserPermissions',{username:'blocked',permissions:{...defaults,import:false}},'lx')).status,200)
 return {api,request,call,sql,played:()=>played,normal:()=>normal}
}

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' search, preview, play, import and settings share platform IDs and preserve star isolation',async t=>{
 const {api,request,call,sql,played,normal}=await fixture(t,cloud)
 const table=cloud?'user_playlists':'playlists'
 assert.equal((await call('star',{albumId:'plsearch-wy-42'},'blocked')).error.code,50)
 assert.equal((await call('unstar',{id:'plsearch-wy-42'},'blocked')).status,'ok')
 assert.equal((await api('searchNeteasePlaylists',{source:'tx',query:'华语'},'blocked')).status,403)
 assert.equal((await api('searchNeteasePlaylists',{source:'no',query:'华语'})).status,400)
 assert.equal(urls.length,0)
 for(const [source,query,sourceId] of [['wy','歌单 周杰伦','123'],['tx','QQ歌单 华语','Mid9'],['kg','酷狗歌单 经典','789']]){
  const id='plsearch-'+source+'-42',key='plsearch:'+source+':42',before=urls.length
  const {searchResult3:result}=await call('search3',{query})
  assert.deepEqual(result.artist,[])
  assert.deepEqual(result.song,[])
  assert.equal(result.album[0].id,id)
  assert.equal(result.album[0].coverArt,id)
  assert.match(result.album[0].name,/清晨.* · 1首/)
  assert.match(result.album[0].artist,/小明 · .*歌单/)
  assert.equal((await call('search2',{query})).searchResult2.album[0].isDir,true)
  assert.equal((await call('search',{any:query})).searchResult.match[0].title,result.album[0].name)
  const cover=await request('getCoverArt',{id})
  assert.equal(cover.headers.get('content-type'),'image/png')
  assert.match(await cover.text(),/^https:\/\/img\.example\.org\//)
  assert.equal(urls.length,before+1)
  const {album}=await call('getAlbum',{id})
  const song=album.song[0]
  assert.equal(song.id,'lx-'+digest32([source,sourceId]))
  assert.equal(song.title,'明天')
  assert.equal(song.duration,125)
  assert.equal((await call('getMusicDirectory',{id})).directory.child[0].id,song.id)
  assert.equal((await request('stream',{id:song.id})).status,302)
  assert.equal(played().source,source)
  assert.deepEqual(played().refs,source==='wy'?{wyId:'123'}:source==='tx'?{mid:'Mid9',numericId:'456',mediaMid:'File9'}:{hash:hash.toUpperCase(),albumAudioId:'222'})
  const lookup=()=>sql.prepare('SELECT id,entries FROM '+table+' WHERE importKey=?').all(key)
  assert.equal(lookup().length,0)
  assert.equal((await call('star',{albumId:id})).status,'ok')
  const [saved]=lookup()
  assert.deepEqual(JSON.parse(saved.entries),[song.id])
  assert.equal((await call('star',{id})).status,'ok')
  assert.equal((await call('unstar',{id})).status,'ok')
  assert.equal(urls.length,before+2)
  if(source!=='wy'){
   const res=await api('searchNeteasePlaylists',{source,query:query.split(' ')[1]})
   assert.equal((await res.json()).playlists[0].source,source)
   const action=cloud?'importNetease':'importNeteasePlaylist'
   assert.equal((await api(action,{source,input:'42'},'blocked')).status,403)
   assert.equal((await api(action,{source,input:'42'})).status,200)
   assert.equal((await api(action,{source,input:'42&evil'})).status,400)
  }
  assert.deepEqual(lookup(),[saved])
  assert.equal((await call('getPlaylist',{id:saved.id})).playlist.entry[0].id,song.id)
 }
 assert.equal(normal(),0)
 assert.ok(urls.every(url=>/playlist|songlist|special|fcg_ucc_getcdinfo/.test(url)||url.includes('type=1000')))
 assert.equal(sql.prepare('SELECT count(*) n FROM '+(cloud?'user_stars':'stars')).get().n,0)
 assert.deepEqual((await call('getStarred2')).starred2.album,[])
 assert.equal((await call('getPlaylists')).playlists.playlist.filter(p=>p.owner==='guest').length,3)
 const {backup}=await (await api('exportBackup')).json()
 assert.deepEqual(backup.playlists.map(p=>p.importKey).sort(),['plsearch:kg:42','plsearch:tx:42','plsearch:wy:42'])
 assert.equal((await api('previewBackup',{backup})).status,200)
 backup.playlists[0].importKey='plsearch:kg:*'
 assert.equal((await api('previewBackup',{backup})).status,400)
 if(cloud)assert.equal((await call('getPlaylists',{},'lx')).playlists.playlist.length,0)
})

test('mobile platform selector binds imports to the result source and only offers NetEase subscriptions',async t=>{
 let chromium
 try{({chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright'))}
 catch(e){
  if(process.env.PLAYWRIGHT_MODULE||e.code!=='ERR_MODULE_NOT_FOUND')throw e
  return t.skip('Provide a local Playwright installation')
 }
 const browser=await chromium.launch({channel:'chrome',headless:true})
 t.after(()=>browser.close())
 for(const cloud of [false,true]){
  const page=await browser.newPage({viewport:{width:375,height:812}})
  page.setDefaultTimeout(5000)
  const calls=[]
  await page.route('**/*',route=>{
   const req=route.request()
   if(req.url().endsWith('/settings'))return route.fulfill({contentType:'text/html',body:cloud?cloudSettingsHtml():settingsPage('test')})
   if(!req.url().endsWith('/api/sources'))return route.abort()
   const data=req.postDataJSON()
   if(data.action==='read')return route.fulfill({json:{ok:true,user:'guest',admin:false,permissions:defaults}})
   calls.push(data)
   return route.fulfill({json:{ok:true,message:'已完成',playlists:[{id:'42',name:'<img src=x>',trackCount:1}]}})
  })
  await page.goto(origin+'/settings')
  await page.fill('input[autocomplete=username]','guest')
  await page.fill('input[autocomplete^=current-]','demo')
  await page.click(cloud?'#loginBtn':'#connect')
  await openTab(page,'playlists')
  assert.equal(await page.inputValue('#playlistSource'),'wy')
  const box=page.locator('#neteaseList')
  for(const source of ['tx','kg']){
   await page.selectOption('#playlistSource',source)
   assert.equal(await box.textContent(),'')
   await page.fill('#neteaseQuery','华语')
   await page.press('#neteaseQuery','Enter')
   await box.waitFor()
   assert.equal(calls.at(-1).source,source)
   assert.equal(await box.locator('img').count(),0)
   assert.equal(await box.getByText('订阅',{exact:true}).count(),0)
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
   const done=page.waitForResponse(r=>r.url().endsWith('/api/sources'))
   await box.getByText('导入',{exact:true}).click()
   await done
   const last=calls.at(-1)
   assert.deepEqual([last.action,last.source,last.input],[cloud?'importNetease':'importNeteasePlaylist',source,'42'])
  }
  await page.close()
 }
})

test('user playlist search prefix lists public NetEase playlists and bulk star imports them',async()=>{
 assert.deepEqual(parseUserPlaylistQuery('用户歌单 12345'),{source:'wy',uid:'12345'})
 assert.deepEqual(parseUserPlaylistQuery('网易用户 https://music.163.com/#/user/home?id=67890'),{source:'wy',uid:'67890'})
 assert.deepEqual(parseUserPlaylistQuery('用户歌单 小明'),{source:'wy',nickname:'小明'})
 assert.equal(parseUserPlaylistQuery('用户歌单   '),null)
 assert.deepEqual(parseVirtualUserPlaylistId('plsearch-wyuser-12345'),{source:'wy',uid:'12345'})
 assert.equal(parseVirtualUserPlaylistId('plsearch-wyuser-abc'),null)
 const saved=[]
 const readJson=async url=>{
  const u=new URL(url)
  if(u.pathname==='/api/search/get'&&u.searchParams.get('type')==='1002')return {
   code:200,
   result:{userprofiles:[{userId:12345,nickname:'小明',signature:'听歌人'}]}
  }
  if(u.pathname==='/api/user/playlist/')return {
   code:200,more:false,
   playlist:[
    {id:101,name:'我喜欢的',creator:{nickname:'小明'},trackCount:2,privacy:0,coverImgUrl:'http://img.example.org/101.jpg'},
    {id:102,name:'私密列表',creator:{nickname:'小明'},trackCount:1,privacy:10},
    {id:103,name:'开车听',creator:{nickname:'小明'},trackCount:1,privacy:0,coverImgUrl:'http://img.example.org/103.jpg'}
   ]
  }
  if(u.pathname==='/api/v6/playlist/detail'){
   const id=u.searchParams.get('id')
   return {code:200,playlist:{id,name:'List '+id,coverImgUrl:'http://img.example.org/'+id+'.jpg',tracks:[{id:Number(id),name:'Song '+id,ar:[{name:'Artist'}],al:{name:'Album'},dt:180000}]}}
  }
  return null
 }
 const {virtualPlaylists,shouldImplicitPlaylistSearch}=await import('../src/shared/virtual-playlists.js')
 assert.equal(shouldImplicitPlaylistSearch('search3',new URLSearchParams({query:'用户歌单 12345'}),'用户歌单 12345',null,{},'GET'),false)
 const byName=await virtualPlaylists('search3',new URLSearchParams({query:'用户歌单 小明'}),'GET',{readJson,canImport:true})
 assert.deepEqual(byName.searchResult3.album.map(a=>a.id),['plsearch-wyuser-12345'])
 const res=await virtualPlaylists('search3',new URLSearchParams({query:'用户歌单 12345'}),'GET',{readJson,canImport:true})
 assert.deepEqual(res.searchResult3.album.map(a=>a.id),['plsearch-wyuser-12345','plsearch-wy-101','plsearch-wy-103'])
 const denied=await virtualPlaylists('star',new URLSearchParams({id:'plsearch-wyuser-12345'}),'GET',{readJson,canImport:false,save:async()=>true})
 assert.equal(denied.error.code,50)
 const starred=await virtualPlaylists('star',new URLSearchParams({id:'plsearch-wyuser-12345'}),'GET',{
  readJson,canImport:true,save:async(key,list)=>{saved.push([key,list.name]);return true}
 })
 assert.deepEqual(starred,{})
 assert.deepEqual(saved,[['plsearch:wy:101','List 101'],['plsearch:wy:103','List 103']])
 const partial=await virtualPlaylists('star',new URLSearchParams({id:'plsearch-wyuser-12345'}),'GET',{
  readJson:async url=>{
   const u=new URL(url)
   if(u.pathname==='/api/user/playlist/')return {code:200,more:false,playlist:[
    {id:101,name:'A',trackCount:1,privacy:0},{id:103,name:'B',trackCount:1,privacy:0}
   ]}
   if(u.searchParams.get('id')==='103')throw Error('UPSTREAM')
   return {code:200,playlist:{id:'101',name:'List 101',tracks:[{id:101,name:'Song',ar:[{name:'Artist'}],al:{name:'Album'},dt:180000}]}}
  },
  canImport:true,save:async()=>true
 })
 assert.equal(partial.error.code,0)
 assert.match(partial.error.message,/1 \/ 2/)
 assert.match(partial.error.message,/1 张失败/)
})
