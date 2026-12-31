import test from 'node:test'
import assert from 'node:assert/strict'
import {loadWorker} from '../scripts/load-worker.mjs'
import {displaySettings,validDisplay} from '../src/settings/display-settings.js'
import {accountBackup} from '../src/shared/account-backup.js'
import {appendVirtualPlaylistAlbums,shouldImplicitPlaylistSearch} from '../src/shared/virtual-playlists.js'

test('implicit playlist searches respect scope, privacy, paging, prefixes and the display switch',()=>{
 const allowed=(query,{action='search3',params={},selected,display,method='GET'}={})=>
  shouldImplicitPlaylistSearch(action,new URLSearchParams(params),query,{selected},display,method)
 for(const query of ['周杰伦',' 十年 ','网易云：十年','wy 十年','歌'.repeat(96)])assert.equal(allowed(query),true)
 for(const musicFolderId of ['','0','1','-1'])assert.equal(allowed('十年',{action:'search2',params:{musicFolderId}}),true)
 for(const query of [null,'','  ',' 十 ','网易云 一','歌'.repeat(97),'酷我 十年','QQ：十年','本地 十年','授权 十年',
  '歌单 十年','QQ歌单 华语','酷狗歌单 华语','每日推荐','私人曲库','在线公版','音乐库','酷我','直连','302',
  'token xxx','Bearer abc','my secret','API_KEY foo','密码 测试','密钥','口令','1234567890','a'.repeat(36),
  'a/b','a\\b','a@b','a=b','a\nb','十年\t','test.mp3','https://example.org'])assert.equal(allowed(query),false,query)
 for(const params of [{scope:'local'},{musicFolderId:'5'},{albumCount:'0'},{albumOffset:'1'}])assert.equal(allowed('十年',{params}),false)
 for(const selected of ['local','service','kw','kg','tx','mg'])assert.equal(allowed('十年',{selected}),false)
 assert(allowed('十年',{selected:'wy'}))
 for(const opts of [{action:'search'},{method:'HEAD'},{display:{includePlaylistsInSearch:false}}])assert.equal(allowed('十年',opts),false)
})

const lists=Array.from({length:7},(_,i)=>({source:'wy',id:String(i+1),name:'精选 '+i,trackCount:2,creator:{nickname:'听众'},coverImgUrl:'https://img.example.org/wy'}))
const response={code:200,result:{playlists:lists}}
test('append only distinct virtual albums and keep real results first',()=>{
 const album=[{id:'real'},{id:'plsearch-wy-1'}],result={searchResult2:{album}}
 appendVirtualPlaylistAlbums(result,'search2',[lists[0],lists[1],...lists],2)
 assert.deepEqual(album.map(a=>a.id),['real','plsearch-wy-1','plsearch-wy-2','plsearch-wy-3'])
 assert.doesNotThrow(()=>appendVirtualPlaylistAlbums(null,'search3',lists))
})

test('display and backup preserve omitted defaults and validate explicit booleans',async()=>{
 const legacy={includeChartsInPlaylists:true,titleSuffix:false,enabledCharts:[]}
 assert.equal(displaySettings(legacy).includePlaylistsInSearch,true)
 const preview=display=>accountBackup({action:'previewBackup',backup:{
  format:'lx-music-gate',version:1,username:'lx',createdAt:new Date().toISOString(),
  tracks:[],playlists:[],stars:[],stats:[],marks:[],queue:null,settings:{display,quality:'auto',streamMode:'proxy'}
 }},'lx')
 for(const field of [{},{includePlaylistsInSearch:true},{includePlaylistsInSearch:false}]){
  const display={...legacy,...field}
  assert.deepEqual(JSON.parse(JSON.stringify(displaySettings(display))),display)
  assert(validDisplay(display))
  assert.equal((await preview(display)).status,200)
 }
 const invalid={...legacy,includePlaylistsInSearch:'false'}
 assert(!validDisplay(invalid))
 assert.equal((await preview(invalid)).status,400)
})

async function fixture(t,cloud,read){
 const {default:worker}=await loadWorker(cloud?'src/cloud/cloud-music-worker.js':'src/server/worker.js')
 const display={},track={id:'lx-song',source:'wy',sourceId:'9',title:'十年',artist:'周杰伦',album:'黑白灰',albumId:'real',artistId:'singer',duration:200,refs:'{}'}
 const env={MUSIC_PASS:'demo'}
 if(cloud){
  env.DB={prepare(sql){
   return {bind(){return this},first:async()=>sql.includes("id='preferences'")?{script:JSON.stringify(display)}:null,
    all:async()=>({results:sql.includes('FROM user_tracks')?[track]:[]})}
  }}
  t.mock.method(globalThis,'fetch',async(url,options)=>{
   const u=new URL(url)
   if(u.hostname==='img.example.org')return new Response(url,{headers:{'Content-Type':'image/png'}})
   if(u.pathname==='/api/search/get')return Response.json(await read(url,options.signal))
   return Response.json({})
  })
 }else{
  env.localLibrary={tracks:()=>[track]}
  env.panel={display,binding:()=>false,playlistJson:read,playlistImage:url=>new Response(url)}
  env.providerSearch=async()=>[]
 }
 const request=(action,params)=>worker.fetch(new Request('https://example.org/rest/'+action+'?'+new URLSearchParams({u:'lx',p:'demo',f:'json',...params})),env)
 const search=async(action,query)=>{
  const r=(await (await request(action,{query})).json())['subsonic-response']
  assert.equal(r.status,'ok')
  return r[action==='search2'?'searchResult2':'searchResult3']
 }
 return {display,env,request,search}
}

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' appends up to five playlists and reuses the cover cache',async t=>{
 const calls=[]
 const {display,request,search}=await fixture(t,cloud,url=>{calls.push(new URL(url));return response})
 for(const action of ['search2','search3']){
  display.includePlaylistsInSearch=false
  const original=await search(action,'周杰伦')
  assert.equal(original.album.length,1)
  assert(original.song.length&&original.artist.length)
  delete display.includePlaylistsInSearch
  const result=await search(action,'周杰伦')
  assert.deepEqual(result.song,original.song)
  assert.deepEqual(result.artist,original.artist)
  assert.deepEqual(result.album[0],original.album[0])
  const extra=result.album.slice(1)
  assert.deepEqual(extra.map(a=>a.id),lists.slice(0,5).map(row=>'plsearch-wy-'+row.id))
  for(const a of extra){
   assert.equal(a.coverArt,a.id)
   assert.equal(a.isDir,action==='search2'?true:undefined)
   assert.equal(a.title,action==='search2'?a.name:undefined)
  }
 }
 assert.equal(await (await request('getCoverArt',{id:'plsearch-wy-5'})).text(),'https://img.example.org/wy')
 assert.equal(calls.length,1)
 assert.equal(calls[0].searchParams.get('limit'),'5')
 assert.equal(calls[0].searchParams.get('s'),'周杰伦')
})

test('playlist deadline starts alongside song search and handles late rejection and retries',async t=>{
 const delayed=Promise.withResolvers(),main=Promise.withResolvers()
 let signal,reads=0
 const {search,env}=await fixture(t,false,async(url,s)=>{
  signal=s
  if(++reads===1)return delayed.promise
  if(reads===2)throw Error('offline')
  return response
 })
 t.mock.timers.enable({apis:['setTimeout']})
 env.providerSearch=()=>main.promise
 let done=false
 const task=search('search3','周杰伦').then(result=>{done=true;return result})
 await new Promise(setImmediate)
 assert.equal(reads,1)
 t.mock.timers.tick(1000)
 main.resolve([])
 await new Promise(setImmediate)
 t.mock.timers.tick(199)
 await new Promise(setImmediate)
 assert.equal(done,false)
 t.mock.timers.tick(1)
 await new Promise(setImmediate)
 assert.equal(done,true)
 assert.equal(signal.aborted,true)
 assert.equal((await task).album.length,1)
 delayed.reject(Error('late'))
 assert.equal((await search('search3','周杰伦')).album.length,1)
 assert.equal((await search('search3','周杰伦')).album.length,6)
})

test('Cloud cancels only the playlist fetch and keeps the main catalog available',async t=>{
 let signal,term
 const {search}=await fixture(t,true,(url,s)=>{
  signal=s
  term=new URL(url).searchParams.get('s')
  return new Promise(()=>{})
 })
 t.mock.timers.enable({apis:['setTimeout']})
 const task=search('search3','网易云：黑白灰')
 await new Promise(setImmediate)
 assert.equal(term,'黑白灰')
 assert.equal(signal.aborted,false)
 t.mock.timers.tick(1200)
 assert.equal(signal.aborted,true)
 const result=await task
 assert.equal(result.album.length,1)
 assert.equal(result.song[0].id,'lx-song')
})
