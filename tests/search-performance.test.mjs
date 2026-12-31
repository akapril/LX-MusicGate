import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {collection} from '../src/library/collection.mjs'
import {rememberTracks,clearTrackCache,findTrack} from '../src/cloud/track-store.js'
import {loadWorker} from '../scripts/load-worker.mjs'
import {createProviderSearch} from '../src/providers/provider-search.mjs'
import {searchAll,searchProvider,clearSearchCache} from '../src/cloud/search.js'
import {digest32} from '../src/cloud/track.js'

const kw=(n,title)=>({MUSICRID:'MUSIC_'+n,SONGNAME:title,ARTIST:'歌手',DURATION:'173',web_albumpic_short:'120/a.jpg'})
const tx=(id,title)=>({songmid:id,songname:title,singer:[{name:'歌手'}],interval:174,albummid:'Album01'})
const kg={Audioid:83,SongName:'晴天',SingerName:'歌手',Duration:172,FileHash:'ab'.repeat(16),Image:'http://example.org/{size}/b.jpg'}
const data={
 'search.kuwo.cn':{abslist:[kw(11,'晴天 (Live)'),kw(12,'晴天')]},
 'c.y.qq.com':{data:{song:{list:[tx('QQ2','晴天')]}}},
 'songsearch.kugou.com':{data:{lists:[kg]}}
}
const metadata=async url=>Response.json(data[new URL(url).hostname])
const engines=()=>[createProviderSearch({fetchImpl:globalThis.fetch}),searchAll]
test('both search engines rank exact title and artist ahead of versions, preserving all alternates and explicit version queries',async t=>{
 clearSearchCache()
 t.mock.method(globalThis,'fetch',metadata)
 for(const search of engines()){
  for(const q of ['晴天','晴天 歌手','歌手 晴天']){
   const rows=await search(q)
   assert.deepEqual(rows.map(r=>r.title),['晴天','晴天 (Live)'])
   assert.deepEqual(rows[0].alts.map(r=>r.source),['tx','kg'])
  }
  assert.equal((await search('晴天 Live'))[0].title,'晴天 (Live)')
  assert.equal((await search('晴天',['kw']))[0].sourceId,'12')
 }
})

test('Cloud shares source requests, isolates mutable metadata and keeps cover URLs and song IDs intact',async t=>{
 clearSearchCache()
 const requests=[]
 t.mock.method(globalThis,'fetch',async (url,opts)=>{
  requests.push(opts)
  return metadata(url)
 })
 const all=await Promise.all(Array.from({length:8},()=>searchAll(' 晴天 ')))
 assert.equal(requests.length,3)
 for(const opts of requests){
  assert.equal(opts.redirect,'manual')
  assert.equal('credentials' in opts,false)
 }
 const hit=all[0][0]
 assert.equal(hit.id,'lx-'+digest32(['kw','12']))
 assert.equal(hit.coverUrl,'https://img4.kuwo.cn/star/albumcover/300/a.jpg')
 assert.deepEqual(hit.alts.map(r=>r.coverUrl),['https://y.gtimg.cn/music/photo_new/T002R300x300M000Album01.jpg','https://example.org/400/b.jpg'])
 hit.refs.rid='changed'
 hit.alts[0].refs.mid='changed'
 assert.equal(all[1][0].refs.rid,'12')
 assert.equal((await searchProvider('tx','晴天'))[0].refs.mid,'QQ2')
 assert.equal(requests.length,3)
 clearSearchCache()
 await searchAll('晴天')
 assert.equal(requests.length,6)
})

test('a hung provider is cancelled by the shared search budget without losing late successful results',async t=>{
 clearSearchCache()
 t.mock.timers.enable({apis:['setTimeout']})
 const signals=[]
 t.mock.method(globalThis,'fetch',(url,opts)=>{
  if(new URL(url).hostname==='search.kuwo.cn'){
   signals.push(opts.signal)
   return new Promise(()=>{})
  }
  return new Promise(resolve=>setTimeout(()=>resolve(metadata(url)),1300))
 })
 const tasks=engines().map(search=>search('晴天'))
 t.mock.timers.tick(1300)
 await new Promise(setImmediate)
 t.mock.timers.tick(500)
 assert.equal(signals.length,2)
 assert.ok(signals.every(s=>s.aborted))
 for(const rows of await Promise.all(tasks)){
  assert.equal(rows[0].source,'tx')
  assert.equal(rows[0].alts[0].source,'kg')
 }
})

test('clearing Cloud cache detaches pending queries without letting late replies overwrite newer hits',async t=>{
 clearSearchCache()
 const old=Promise.withResolvers()
 let calls=0
 t.mock.method(globalThis,'fetch',()=>++calls===1?old.promise:Response.json({abslist:[kw(15,'新')]}))
 const first=searchProvider('kw','日期')
 clearSearchCache()
 assert.equal((await searchProvider('kw','日期'))[0].title,'新')
 old.resolve(Response.json({abslist:[kw(12,'旧')]}))
 await first
 assert.equal((await searchProvider('kw','日期'))[0].title,'新')
 assert.equal(calls,2)
})

test('Cloud applies the same local, sync and query privacy rules as Node before contacting providers',async t=>{
 const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
 const calls=[]
 t.mock.method(globalThis,'fetch',(url,opts)=>{
  calls.push(new URL(url))
  return metadata(url)
 })
 const saved={id:'lx-local',title:'晴天',artist:'歌手',source:'kw',refs:'{}',duration:178}
 const DB={prepare(sql){
  return {bind(){return this},first:async()=>null,all:async()=>({results:sql.includes('FROM user_tracks')?[saved]:[]})}
 },batch:async()=>{}}
 async function api(query,extra={},method='GET',action='search3'){
  const params=new URLSearchParams({u:'lx',p:'test',query,f:'json',...extra})
  const res=await worker.fetch(new Request('https://example.org/rest/'+action+'.view?'+params,{method}),{DB,MUSIC_PASS:'test'})
  return (await res.json())['subsonic-response']
 }
 const local=await api('晴天',{scope:'local'})
 for(const query of ['','""','*','本地 晴天','授权 晴天','https://example.test/file','lx-123456789012','test.mp3','API_KEY abc','每日推荐','测试 / 口令'])await api(query)
 await api('晴天',{musicFolderId:22})
 await api('同步',{},'HEAD')
 await api('跳过',{p:'bad'})
 assert.deepEqual(calls,[])
 assert.equal(local.searchResult3.song[0].id,'lx-local')
 assert.deepEqual((await api('QQ 晴天',{scope:'local'})).searchResult3.song,[])
 const result=await api('',{any:'QQ：晴天'},'GET','search')
 assert.equal(result.searchResult.match[0].id,'lx-'+digest32(['tx','QQ2']))
 assert.equal(calls.length,1)
 assert.equal(calls[0].searchParams.get('w'),'晴天')
})

test('a short queue absorbs simultaneous imports and interactive searches without dropping any provider',async t=>{
 clearSearchCache()
 let active=0,peak=0
 const gate=Promise.withResolvers()
 t.mock.method(globalThis,'fetch',async url=>{
  peak=Math.max(peak,++active)
  await gate.promise
  active--
  return metadata(url)
 })
 for(const search of engines()){
  const tasks=Array.from({length:5},(_,i)=>search('检索 '+i))
  gate.resolve()
  const result=await Promise.all(tasks)
  assert.ok(result.every(rows=>rows.length===2))
  assert.ok(peak<=9)
 }
})

function catalogFixture(t){
 const sql=new DatabaseSync(':memory:')
 t.after(()=>{sql.close();clearTrackCache()})
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const writes=[]
 const DB={
  prepare(query){
   const stmt=sql.prepare(query)
   function bind(...args){
    return {bind,first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>{
     if(query.includes('INSERT INTO meta_tracks'))writes.push(args)
     return stmt.run(...args)
    }}
   }
   return bind()
  },
  batch:statements=>Promise.all(statements.map(s=>s.run()))
 }
 const env={DB,MUSIC_PASS:'demo',USERS_JSON:'{"guest":"demo"}'}
 async function api(worker,action,params={},user='lx'){
  const body=new URLSearchParams({u:user,p:'demo',f:'json',...params})
  const res=await worker.fetch(new Request('https://example.org/rest/'+action,{method:'POST',body}),env)
  return (await res.json())['subsonic-response']
 }
 async function clear(worker){
  const res=await worker.fetch(new Request('https://example.org/api/sources',{method:'POST',
   body:JSON.stringify({action:'clearCache',u:'lx',p:'demo'})}),env)
  assert.equal((await res.json()).ok,true)
 }
 return {DB,sql,writes,api,clear}
}

test('Cloud publishes all 60 matches once for simultaneous searches and cold queues can save the last result',async t=>{
 const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
 const {api,clear,sql,writes}=catalogFixture(t)
 const list=fn=>Array.from({length:20},(_,i)=>fn(i+1))
 const records={
  'search.kuwo.cn':{abslist:list(i=>kw(i,'KW '+i))},
  'c.y.qq.com':{data:{song:{list:list(i=>tx('Q'+i,'TX '+i))}}},
  'songsearch.kugou.com':{data:{lists:list(i=>({...kg,Audioid:i,SongName:'KG '+i}))}}
 }
 const fetches=t.mock.method(globalThis,'fetch',async url=>Response.json(records[new URL(url).hostname]))
 const [res]=await Promise.all(Array.from({length:8},(_,i)=>api(worker,'search3',{query:'Test',songCount:'60'},i%2?'guest':'lx')))
 assert.equal(res.searchResult3.song.length,60)
 const hosts=fetches.mock.calls.map(call=>new URL(call.arguments[0]).hostname)
 assert.deepEqual(hosts.sort(),[...Object.keys(records),'music.163.com'].sort())
 assert.equal(writes.length,1)
 assert.equal(sql.prepare('SELECT count(*) n FROM meta_tracks').get().n,60)
 const id=res.searchResult3.song.at(-1).id
 await clear(worker)
 assert.equal((await api(worker,'savePlayQueue',{id,current:id})).status,'ok')
 assert.equal((await api(worker,'getPlayQueue')).playQueue.current,id)
 assert.deepEqual((await api(worker,'getPlayQueue',{},'guest')).playQueue.entry,[])
})

test('an old provider response after a cache reset cannot publish over fresh Cloud results',async t=>{
 const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
 const {api,clear,sql}=catalogFixture(t)
 const pending=Promise.withResolvers(),started=Promise.withResolvers()
 let n=0
 t.mock.method(globalThis,'fetch',async()=>{
  if(!n++){started.resolve();await pending.promise;return Response.json({abslist:[kw(1,'Old')]})}
  return Response.json({abslist:[kw(1,'New')]})
 })
 const old=api(worker,'search3',{query:'酷我 Song'})
 await started.promise
 await clear(worker)
 const hit=(await api(worker,'search3',{query:'酷我 Song'})).searchResult3.song[0]
 pending.resolve()
 await old
 assert.equal(sql.prepare('SELECT title FROM meta_tracks').get().title,'New')
 await api(worker,'savePlayQueue',{id:hit.id,current:hit.id})
 assert.equal((await api(worker,'getPlayQueue')).playQueue.entry[0].title,'New')
})

test('Cloud metadata pages are bounded and late snapshots preserve newer fields, pool membership and user privacy',async t=>{
 const {DB,sql,writes}=catalogFixture(t)
 const blocked=Promise.withResolvers()
 const oldBatch=DB.batch
 let delay=true
 DB.batch=async statements=>{
  if(delay){delay=false;await blocked.promise}
  return oldBatch(statements)
 }
 const row={id:'a',source:'kw',sourceId:'1',title:'Old',artist:'Singer',duration:180,refs:{rid:'1'}}
 sql.prepare("INSERT INTO meta_tracks VALUES('a','kw','1','Base','Singer','',180,?,'https://example.org/base',1)").run('{"_pool":"today"}')
 const old=rememberTracks([row],DB)
 await rememberTracks([{...row,title:'New'},{...row,id:'private',username:'guest'}],DB)
 blocked.resolve()
 await old
 const check=sql.prepare('SELECT * FROM meta_tracks').get()
 assert.equal(check.title,'New')
 assert.equal(check.coverUrl,'https://example.org/base')
 assert.equal(JSON.parse(check.refs)._pool,'today')
 assert.equal((await findTrack(DB,'lx','a')).title,'New')
 writes.length=0
 const more=Array.from({length:60},(_,i)=>({...row,id:'b'+i,coverUrl:'https://example.org/'+('图'.repeat(1300))}))
 await rememberTracks(more,DB)
 assert.equal(sql.prepare('SELECT count(*) n FROM meta_tracks').get().n,61)
 assert.ok(writes.length>1&&writes.length<8)
 for(const args of writes)assert.ok(Math.max(...args.map(x=>Buffer.byteLength(String(x))))<=128*1024)
})

test('Node search keeps exact ranking when a version is already saved, retaining local precedence and personal metadata',t=>{
 const library=collection(':memory:')
 t.after(()=>library.close())
 const live={source:'kw',sourceId:'1',title:'House (Live)',artist:'Band',album:'Saved',duration:100}
 const exact={...live,title:'House',sourceId:'2'}
 library.importLists([{name:'Saved',tracks:[live]}])
 const local=[{id:'local-1',title:'House Local',artist:'Band',album:'Personal',duration:100}]
 const query=scope=>library.handle('search3',new URLSearchParams({query:'House'}),local,'GET',scope,
  ()=>({onlinePlayable:true})).searchResult3.song
 const result=query({rows:[exact,{...live,album:'Remote'}]})
 assert.deepEqual(result.map(s=>s.title),['House Local','House','House (Live)'])
 assert.equal(result[2].album,'Saved')
 assert.deepEqual(query({rows:[],selected:'local'}).map(s=>s.title),['House Local','House (Live)'])
 assert.deepEqual(query({rows:[exact,live],selected:'kw'}).map(s=>s.title),['House','House (Live)'])
})
