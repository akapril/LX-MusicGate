import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {loadWorker} from '../scripts/load-worker.mjs'
import {findTrack,rememberTracks,saveTrackIfNeeded,clearTrackCache,evictUserTrack,trackCacheSize} from '../src/cloud/track-store.js'
import {fetchCoverUrl,clearCoverCache} from '../src/cloud/extras.js'

const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
const {resolveWithFallback,clearPlaybackCache,playbackCacheStats,sourceHealth}=await loadWorker('src/cloud/playback.js')
const script='lx.on("request",async()=>"https://example.org/current.mp3")'
function database(t,bindings={}){
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const DB={
  prepare(query){
   const stmt=sql.prepare(query)
   function bound(...args){
    return {bind:bound,first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>stmt.run(...args)}
   }
   return bound()
  },
  batch:statements=>Promise.all(statements.map(s=>s.run()))
 }
 const env={DB,MUSIC_PASS:'demo',USERS_JSON:JSON.stringify({guest:'demo'}),...bindings}
 const request=(u,action,params={})=>worker.fetch(new Request('https://example.org/rest/'+action+'?'+new URLSearchParams({u,p:'demo',f:'json',...params})),env)
 const api=async(...args)=>(await (await request(...args)).json())['subsonic-response']
 const save=(user,id,rid,title)=>sql.prepare("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,refs,coverUrl,added) VALUES(?,?,'kw',?,?,'测试组',?,?,'')").run(user,id,rid,title,JSON.stringify({rid}),'https://example.org/'+rid)
 t.mock.method(globalThis,'fetch',async raw=>{
  const url=new URL(raw)
  if(url.hostname==='example.org')return new Response(url.pathname,{headers:{'Content-Type':'image/png'}})
  if(url.hostname==='www.kuwo.cn')return Response.json({data:{lrclist:[{time:0,lineLyric:url.searchParams.get('musicId')}]}})
  return Response.json({})
 })
 const diagnostics=async(action='diagnostics')=>(await worker.fetch(new Request('https://example.org/api/sources',{
  method:'POST',body:JSON.stringify({action,u:'lx',p:'demo'})
 }),env)).json()
 return {sql,DB,env,request,api,save,diagnostics}
}

test('simultaneous streams share cold D1 reads and warm playback needs none',async t=>{
 const {sql,DB,request,save,diagnostics}=database(t)
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('active',?,'burst')").run(script)
 const id='lx-burst'
 save('lx',id,'50','并发播放')
 const queries=t.mock.method(DB,'prepare').mock
 const burst=()=>Promise.all(Array.from({length:8},()=>request('lx','stream',{id})))
 const pending=burst()
 const initial=queries.calls.map(c=>c.arguments[0])
 const cold=await pending
 assert.ok(cold.every(r=>r.status===302&&r.headers.get('Location')==='https://example.org/current.mp3'))
 // A cold start can read the host circuit alongside the track and active script.
 assert.ok(initial.some(q=>q.includes('key GLOB')), 'circuit read must not wait for metadata')
 const reads=queries.calls.map(c=>c.arguments[0]).filter(q=>q.startsWith('SELECT'))
 for(const table of ['FROM user_tracks','FROM lx_scripts','FROM track_cache WHERE key=?']){
  assert.equal(reads.filter(q=>q.includes(table)).length,1,table)
 }
 assert.ok(reads.length<=4)
 queries.resetCalls()
 const warm=await burst()
 assert.ok(warm.every(r=>r.headers.get('X-LX-Source')==='lx-mem-302'))
 assert.equal(queries.callCount(),0)
 await request('lx','stream',{id:'lx-missing'})
 const {playback}=await diagnostics()
 assert.equal(playback.total,17)
 assert.equal(playback.redirects,16)
 assert.equal(playback.successes,16)
 assert.equal(playback.cacheHits,8)
 assert.equal(playback.failures,1)
 assert.doesNotMatch(JSON.stringify(playback),/example\.org|lx-burst|demo/)
})

test('Cloud script health defers recent misses by platform and honors manual reset',async t=>{
 const {sql,request,save,diagnostics}=database(t)
 const main='lx.on("request",async({info})=>Number(info.musicInfo.songmid)>3?"https://example.org/main.mp3":"")'
 const scripts=[main,script].map((script,priority)=>({script,priority,id:'test-'+priority,name:'Source '+priority,profile:{sources:{kw:['128k']}}}))
 const insert=sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES(?,?,'health')")
 insert.run('active',main)
 insert.run('scripts',JSON.stringify(scripts))
 const play=async n=>{
  const id='lx-health-'+n
  save('lx',id,String(n),'测试')
  return (await request('lx','stream',{id})).headers.get('Location')
 }
 for(const n of [1,2,3,4])assert.equal(await play(n),'https://example.org/current.mp3')
 const {health}=await diagnostics()
 assert.equal(health[0].source,'kw')
 assert.equal(health[0].name,'Source 0')
 assert.equal(health[0].failures,3)
 assert.ok(health[0].remainingMs>0)
 assert.deepEqual((await diagnostics('resetCircuit')).health,[])
 assert.equal(await play(5),'https://example.org/main.mp3')
})

test('Cloud proxy retries only refreshable failures and preserves unsatisfied ranges',async t=>{
 const {sql,DB,request,save,diagnostics}=database(t)
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt,streamMode) VALUES('active',?,'retry','proxy')").run(script)
 const queries=t.mock.method(DB,'prepare').mock
 for(const status of [416,429,'timeout',403]){
  const id='lx-status-'+status
  save('lx',id,id,'测试')
  const get=t.mock.method(globalThis,'fetch',async()=>{
   if(status==='timeout')throw new DOMException('Timed out','TimeoutError')
   return new Response('blocked',{status,headers:{'Content-Range':'bytes */321'}})
  })
  queries.resetCalls()
  const res=await request('lx','stream',{id})
  assert.equal(get.mock.callCount(),1)
  get.mock.restore()
  assert.equal(queries.calls.filter(c=>c.arguments[0].startsWith('DELETE FROM track_cache')).length,status===403?1:0)
  if(status===416){
   assert.equal(res.status,416)
   assert.equal(res.headers.get('content-range'),'bytes */321')
  }else assert.ok(res.status>=400)
  if(status==='timeout')assert.equal(res.headers.get('x-lx-reason'),'timeout')
  if(status===403)assert.equal(sql.prepare('SELECT count(*) AS n FROM track_cache WHERE key LIKE ?').get('%:'+id).n,0)
 }
 assert.equal((await diagnostics()).playback.retries,1)
})

test('Cloud rejects stale playback links and can refresh directly from a different script',async t=>{
 const {sql,DB,request,save}=database(t)
 const alt='lx.on("request",async()=>"https://example.org/next.mp3")'
 const insert=sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt,streamMode) VALUES(?,?,'refresh','proxy')")
 insert.run('active',script)
 insert.run('scripts',JSON.stringify([script,alt].map((script,priority)=>({script,priority,id:String(priority)}))))
 const urls=[]
 t.mock.method(globalThis,'fetch',async url=>{
  urls.push(url)
  if(url.endsWith('current.mp3'))return new Response('blocked',{status:410})
  return new Response('ID3test',{status:206,headers:{'Content-Type':'audio/mpeg'}})
 })
 save('lx','lx-refresh','306','测试')
 const queries=t.mock.method(DB,'prepare').mock
 const res=await request('lx','stream',{id:'lx-refresh'})
 assert.equal(res.status,206)
 assert.equal(await res.text(),'ID3test')
 assert.deepEqual(urls,['https://example.org/current.mp3','https://example.org/next.mp3'])
 assert.equal(queries.calls.filter(c=>c.arguments[0].startsWith('SELECT url,')).length,1)
})

test('Cloud stale link refresh cannot extend the proxy startup deadline',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:100000})
 const {sql,request,save}=database(t)
 const pending=Promise.withResolvers(),release=Promise.withResolvers()
 let attempts=0
 const slow='lx.on("request",()=>new Promise(resolve=>lx.request("https://example.org/api",{},(e,r,b)=>resolve(b))))'
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt,streamMode) VALUES('active',?,'slow-refresh','proxy')").run(slow)
 save('lx','lx-late','881','测试')
 t.mock.method(globalThis,'fetch',async url=>{
  if(url.endsWith('/api')){
   if(++attempts===1)return new Response('https://example.org/expired.mp3')
   pending.resolve()
   await release.promise
   return new Response('https://example.org/new.mp3')
  }
  t.mock.timers.tick(7900)
  return new Response(null,{status:403})
 })
 const play=request('lx','stream',{id:'lx-late'})
 await pending.promise
 t.mock.timers.tick(101)
 const result=await Promise.race([play,new Promise(resolve=>setImmediate(()=>resolve(null)))])
 release.resolve()
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(result?.status,504)
})

test('Cloud resolution deadline aborts the outstanding host call and discards late success',async t=>{
 const {sql,DB}=database(t)
 clearPlaybackCache()
 sourceHealth.reset()
 t.after(clearPlaybackCache)
 t.mock.timers.enable({apis:['setTimeout']})
 const started=Promise.withResolvers(),release=Promise.withResolvers()
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  started.resolve(options.signal)
  await release.promise
  return new Response('https://example.org/late.mp3')
 })
 const slow='lx.on("request",()=>new Promise(resolve=>lx.request("https://example.org/url",{},(e,r,b)=>resolve(b))))'
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('active',?,'deadline')").run(slow)
 const pending=resolveWithFallback(DB,{source:'kw',sourceId:'923',title:'测试',artist:'甲'})
 const signal=await started.promise
 t.mock.timers.tick(6500)
 release.resolve()
 assert.equal((await pending).reason,'timeout')
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(signal.aborted,true)
 assert.equal(playbackCacheStats().memUrlCache,0)
 assert.equal(sql.prepare('SELECT count(*) AS n FROM track_cache').get().n,0)
 assert.equal(sourceHealth.snapshot()[0]?.failures,1)
})

test('overlapping lookups share only a matching database, user and track',async t=>{
 clearTrackCache()
 t.after(clearTrackCache)
 const a=database(t),b=database(t),id='lx-same-id'
 a.save('lx',id,'10','甲')
 a.save('guest',id,'11','乙')
 b.save('lx',id,'12','丙')
 const queries=t.mock.method(a.DB,'prepare').mock
 const songs=await Promise.all([findTrack(a.DB,'lx',id),findTrack(a.DB,'lx',id),findTrack(a.DB,'guest',id),findTrack(b.DB,'lx',id)])
 assert.deepEqual(songs.map(s=>s.sourceId),['10','10','11','12'])
 assert.equal(queries.callCount(),2)
 assert.equal((await findTrack(a.DB,'lx',id)).sourceId,'10')
 assert.equal((await findTrack(b.DB,'lx',id)).sourceId,'12')
})

test('invalidating a pending track lookup prevents a stale snapshot from refilling the cache',async t=>{
 const {DB,sql,save}=database(t)
 t.after(clearTrackCache)
 const id='lx-invalidate'
 save('guest',id,'31','旧版本')
 for(const invalidate of [evictUserTrack,clearTrackCache]){
  clearTrackCache()
  const old=findTrack(DB,'guest',id)
  invalidate('guest',id)
  sql.exec("UPDATE user_tracks SET title=title||'+'")
  const previous=await old
  assert.equal((await findTrack(DB,'guest',id)).title,previous.title+'+')
 }
})

function pendingUrlRead(t){
 const {DB,sql}=database(t)
 clearPlaybackCache()
 t.after(clearPlaybackCache)
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('active',?,'pending')").run(script)
 const started=Promise.withResolvers(),release=Promise.withResolvers()
 const prepare=DB.prepare.bind(DB)
 let reads=0
 t.mock.method(DB,'prepare',query=>{
  if(query.startsWith('SELECT url,')&&++reads===1){
   return {bind(){return this},first(){started.resolve();return release.promise}}
  }
  return prepare(query)
 })
 const resolve=(sourceId,options)=>resolveWithFallback(DB,{source:'kw',sourceId,title:'测试',artist:'甲'},null,options)
 const finish=()=>release.resolve({url:'https://example.org/old.mp3',expiresAt:Date.now()+60000})
 t.after(finish)
 return {resolve,started:started.promise,finish,reads:()=>reads}
}

test('a busy prewarm skips D1 and a forced refresh bypasses a pending URL lookup',async t=>{
 const {resolve,started,finish,reads}=pendingUrlRead(t)
 const pending=resolve('1')
 await started
 const background=await resolve('2',{prewarm:true})
 const fresh=await resolve('1',{bypassCache:true})
 finish()
 await pending
 assert.equal(background.reason,'skipped')
 assert.equal(reads(),1)
 assert.equal(fresh.url,'https://example.org/current.mp3')
 assert.equal((await resolve('1')).url,fresh.url)
})

test('an old D1 response cannot refill playback memory after a cache clear',async t=>{
 const {resolve,started,finish}=pendingUrlRead(t)
 const pending=resolve('3')
 await started
 clearPlaybackCache()
 finish()
 await pending
 assert.equal(playbackCacheStats().memUrlCache,0)
})

test('a D1 hit from a different Worker supersedes a local failure for all waiters',async t=>{
 const {sql,DB}=database(t)
 clearPlaybackCache()
 t.after(clearPlaybackCache)
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('active',?,'failed')").run('lx.on("request",async()=>"")')
 const keys=[],prepare=DB.prepare.bind(DB)
 t.mock.method(DB,'prepare',query=>{
  const stmt=prepare(query)
  if(!query.startsWith('SELECT url,'))return stmt
  return {bind(key){keys.push(key);return stmt.bind(key)}}
 })
 const resolve=()=>resolveWithFallback(DB,{source:'kw',sourceId:'7',title:'测试',artist:'甲'})
 assert.equal((await resolve()).url,null)
 assert.equal(playbackCacheStats().failCache,1)
 const url='https://example.org/recovered.mp3'
 sql.prepare('INSERT INTO track_cache VALUES(?,?,?,?)').run(keys[0],url,'128k',Date.now()+60000)
 const hits=await Promise.all(Array.from({length:8},resolve))
 assert.equal(keys.length,2)
 assert.ok(hits.every(r=>r.url===url&&r.src==='lx-cache'))
 assert.equal(playbackCacheStats().failCache,0)
 assert.equal((await resolve()).src,'lx-mem')
})

test('a private track warmed by its owner is absent from other users’ queries and library writes',async t=>{
 const {api,save,sql}=database(t)
 const id='lx-private'
 save('lx',id,'11','私有条目')
 assert.equal((await api('lx','getLyrics',{id})).lyrics.value,'[00:00.00]11')
 assert.equal((await api('guest','getSong',{id})).error?.code,70)
 assert.deepEqual((await api('guest','getLyrics',{id})).lyrics,{})
 assert.deepEqual((await api('guest','getLyrics',{title:'私有条目',artist:'测试组'})).lyrics,{})
 assert.equal((await api('guest','getCoverArt',{id})).error.code,70)
 await api('guest','star',{id})
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM user_tracks WHERE username='guest'").get().n,0)
 assert.equal((await api('lx','getLyrics',{title:'私有条目',artist:'测试组'})).lyrics.value,'[00:00.00]11')
})

test('private copies take precedence over cached shared metadata and stay separate for equal IDs',async t=>{
 const {api,save,request,sql}=database(t)
 const id='lx-copies'
 sql.prepare("INSERT INTO meta_tracks(id,source,sourceId,title,artist,updatedAt) VALUES(?,'kw','30','公共条目','测试组',1)").run(id)
 save('lx',id,'31','甲条目')
 const lyrics=async user=>(await api(user,'getLyrics',{id})).lyrics.value
 assert.equal(await lyrics('guest'),'[00:00.00]30')
 assert.equal(await lyrics('lx'),'[00:00.00]31')
 assert.equal(await lyrics('guest'),'[00:00.00]30')
 const shared='lx-equal'
 save('lx',shared,'41','同名条目')
 save('guest',shared,'42','同名条目')
 for(const [user,rid] of [['lx','41'],['guest','42'],['lx','41']]){
  const response=await request(user,'getCoverArt',{id:shared})
  assert.equal(await response.text(),'/'+rid)
  assert.match(response.headers.get('cache-control'),/private/)
  assert.equal((await api(user,'getLyrics',{title:'同名条目',artist:'测试组'})).lyrics.value,'[00:00.00]'+rid)
 }
})

test('a derived cover URL is cached only within the owner of a saved track',async t=>{
 clearCoverCache()
 t.after(clearCoverCache)
 t.mock.method(globalThis,'fetch',async raw=>Response.json({data:[{album:{mid:new URL(raw).searchParams.get('songmid')}}]}))
 const lookup=(username,mid)=>fetchCoverUrl({username,source:'tx',sourceId:'1',refs:{mid}})
 assert.match(await lookup('lx','first'),/first\.jpg$/)
 assert.match(await lookup('guest','second'),/second\.jpg$/)
})

test('replacing a cloud playlist is restricted to the existing owner',async t=>{
 const {api}=database(t)
 const {playlist:{id:playlistId}}=await api('lx','createPlaylist',{name:'原歌单'})
 const replace=(user,name)=>api(user,'createPlaylist',{playlistId,name})
 assert.equal((await replace('guest','跨账号')).error?.code,70)
 assert.equal((await api('lx','getPlaylist',{id:playlistId})).playlist.name,'原歌单')
 assert.equal((await replace('lx','新歌单')).playlist.name,'新歌单')
})

test('warm shared hits reuse the current public row until a personal copy is saved',async t=>{
 const {DB,save}=database(t)
 clearTrackCache()
 t.after(clearTrackCache)
 const track={id:'lx-public',source:'kw',sourceId:'10',title:'公共条目',artist:'测试组'}
 save('lx',track.id,'10','个人条目')
 await rememberTracks([track])
 const lookup=user=>findTrack(DB,user,track.id)
 const reads=t.mock.method(DB,'prepare').mock
 assert.equal((await lookup('guest')).title,track.title)
 const cold=reads.callCount()
 await rememberTracks([{...track,title:'公共条目更新'}])
 const next=await lookup('guest')
 assert.equal(next.title,'公共条目更新')
 assert.equal(reads.callCount(),cold)
 assert.equal((await lookup('lx')).title,'个人条目')
 await saveTrackIfNeeded(DB,'guest',next)
 await rememberTracks([{...track,title:'再次更新'}])
 assert.equal((await lookup('guest')).title,next.title)
})

test('saving a public song for one account preserves only matching alternate versions',async t=>{
 const {DB}=database(t)
 clearTrackCache()
 t.after(clearTrackCache)
 const base={id:'lx-alt',source:'kw',sourceId:'10',title:'测试曲目',artist:'甲组',refs:{rid:'10'}}
 const same={source:'tx',sourceId:'11',title:base.title,artist:base.artist}
 const wrong={...same,sourceId:'12',title:'测试曲目 (Live)'}
 await saveTrackIfNeeded(DB,'guest',{...base,alts:[wrong,same]})
 const saved=await findTrack(DB,'guest',base.id)
 assert.deepEqual(saved.alts,[same])
 assert.deepEqual(saved.refs,base.refs)
})

test('the track cache remains bounded when loading saved tracks from multiple accounts',async t=>{
 const {DB,save}=database(t)
 clearTrackCache()
 t.after(clearTrackCache)
 for(let i=0;i<1002;i++){
  const user=i%2?'lx':'guest',id='lx-'+i
  save(user,id,String(i),'条目')
  await findTrack(DB,user,id)
 }
 assert.ok(trackCacheSize()<=1000)
 assert.equal((await findTrack(DB,'guest','lx-0')).sourceId,'0')
})

const fg=name=>({LX_FG_URL:'https://'+name+'.example.com/v1',LX_FG_KEY:'ab'.repeat(32)})
const success=data=>Response.json({v:1,data})

test('Cloud keeps simultaneous FunctionGraph searches, lyrics and streams scoped to their endpoint',async t=>{
 const a=database(t,fg('one')),b=database(t,fg('two')),direct=database(t)
 const id='lx-fg-cold'
 for(const account of [a,b,direct]){
  account.save('lx',id,'3102','私有标题')
  account.sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('active',?,'fg-cold')").run(script)
 }
 const calls=[]
 t.mock.method(globalThis,'fetch',async(raw,options)=>{
  const url=new URL(raw)
  const name=url.hostname.split('.')[0]
  if(name==='www')return Response.json({data:{lrclist:[{time:0,lineLyric:'直连'}]}})
  if(!['one','two'].includes(name))return Response.json({})
  const body=JSON.parse(options.body)
  calls.push(body)
  await new Promise(resolve=>setImmediate(resolve))
  if(body.op==='search')return success(JSON.stringify({abslist:[
   {MUSICRID:'MUSIC_3101',SONGNAME:'测试 '+name,ARTIST:'甲',DURATION:120}
  ]}))
  if(body.op==='lyrics')return success('[00:00.00]'+name)
  return success({url:'https://cdn.kuwo.cn/'+name+'.mp3',quality:'320k'})
 })
 const query=async account=>(await account.api('lx','search3',{query:'酷我 测试'})).searchResult3.song[0]?.title
 const lyrics=async account=>(await account.api('lx','getLyrics',{id})).lyrics.value
 const play=account=>account.request('lx','stream',{id})
 assert.deepEqual(await Promise.all([query(a),query(b),query(a)]),['测试 one','测试 two','测试 one'])
 assert.deepEqual(await Promise.all([lyrics(a),lyrics(b),lyrics(direct)]),['[00:00.00]one','[00:00.00]two','[00:00.00]直连'])
 const [first,second,other]=await Promise.all([play(a),play(b),play(direct)])
 assert.equal(first.headers.get('X-LX-Source'),'functiongraph-302')
 assert.equal(first.headers.get('Location'),'https://cdn.kuwo.cn/one.mp3')
 assert.equal(second.headers.get('Location'),'https://cdn.kuwo.cn/two.mp3')
 assert.equal(other.headers.get('Location'),'https://example.org/current.mp3')
 assert.equal((await play(a)).headers.get('X-LX-Source'),'lx-mem-302')
 assert.equal(a.sql.prepare('SELECT url FROM track_cache').get().url,'https://cdn.kuwo.cn/one.mp3')
 assert.equal(calls.length,6)
 assert.doesNotMatch(JSON.stringify(calls),/私有标题|测试组|demo|lx\.on/)
 const report=await a.diagnostics()
 assert.equal(report.functionGraph.requests,3)
 assert.equal(report.functionGraph.hits,3)
 assert.doesNotMatch(JSON.stringify(report.functionGraph),/example|abab|kuwo/)
 assert.equal((await direct.diagnostics()).functionGraph,undefined)
})

test('Cloud refreshes enabled charts through FunctionGraph on cron and falls back per chart',async t=>{
 const {sql,env}=database(t,fg('charts'))
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('preferences',?,'fg')").run(JSON.stringify({enabledCharts:['chart-kw-hot','chart-kw-soar']}))
 sql.prepare("INSERT INTO lx_scripts(id,script,profile,updatedAt) VALUES('pool_meta','{}',?,'fg')").run(JSON.stringify({updatedAt:new Date().toISOString()}))
 const requests=[]
 t.mock.method(globalThis,'fetch',async(raw,options)=>{
  const url=new URL(raw)
  if(url.hostname==='kbangserver.kuwo.cn'){
   return Response.json({musiclist:[{id:'3104',name:'直连榜单',artist:'直连'}]})
  }
  const {id}=JSON.parse(options.body)
  requests.push(id)
  if(id!=='chart-kw-hot')return new Response(null,{status:503})
  return success({id,source:'kw',updated:'2026-09-05T23:00:00.000Z',coverUrl:null,
   tracks:[{source:'kw',sourceId:'3103',title:'节点榜单',artist:'甲',album:'',duration:120,refs:{rid:'3103'},coverUrl:null}]})
 })
 const work=[]
 await worker.scheduled({cron:'*/2 * * * *',scheduledTime:0},env,{waitUntil:job=>work.push(job)})
 await Promise.all(work)
 assert.deepEqual(requests.sort(),['chart-kw-hot','chart-kw-soar'])
 const rows=sql.prepare('SELECT tracks FROM charts ORDER BY id').all().map(r=>JSON.parse(r.tracks)[0])
 assert.deepEqual(rows.map(r=>r.title),['节点榜单','直连榜单'])
 assert.match(rows[0].id,/^lx-[a-f0-9]{32}$/)
})

test('Cloud rejects unusable FunctionGraph links before caching and never blames the LX script',async t=>{
 const {sql,save,request,diagnostics}=database(t,fg('resolve'))
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('active',?,'fg-resolve')").run(script)
 const urls=['https://cdn.kuwo.cn/old.ogg','https://cdn.kuwo.cn/0123456789abcdef0123456789abcdef/65432100/old.mp3']
 let count=0
 t.mock.method(globalThis,'fetch',async()=>success({url:urls[count++],quality:'320k'}))
 for(const rid of ['3111','3112']){
  const id='lx-fg-'+rid
  save('lx',id,rid,'测试')
  assert.equal((await request('lx','stream',{id})).headers.get('Location'),'https://example.org/current.mp3')
 }
 assert.equal(count,2)
 assert.equal((await diagnostics('listScripts')).scripts[0].stats.successes,2)
 assert.equal(sql.prepare("SELECT count(*) AS n FROM track_cache WHERE url LIKE '%kuwo%'").get().n,0)
})

test('Cloud replaces a stale FunctionGraph proxy URL with a script result once',async t=>{
 const {sql,save,request}=database(t,fg('resolve'))
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt,streamMode) VALUES('active',?,'fg-retry','proxy')").run(script)
 const id='lx-fg-retry',stale='https://cdn.kuwo.cn/stale.mp3'
 save('lx',id,'3113','代理')
 const audio=[]
 t.mock.method(globalThis,'fetch',async raw=>{
  if(new URL(raw).hostname==='resolve.example.com')return success({url:stale,quality:'320k'})
  audio.push(String(raw))
  if(raw===stale)return new Response(null,{status:403})
  return new Response('ID3fresh',{status:206,headers:{'Content-Type':'audio/mpeg'}})
 })
 const response=await request('lx','stream',{id})
 assert.equal(await response.text(),'ID3fresh')
 assert.deepEqual(audio,[stale,'https://example.org/current.mp3'])
 assert.equal(sql.prepare('SELECT url FROM track_cache').get().url,'https://example.org/current.mp3')
})

test('Cloud never resolves disabled platforms through FunctionGraph or passes bindings into an unconfigured Worker',async t=>{
 const {sql,save,request,api}=database(t,fg('restricted'))
 const direct=database(t)
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt,profile) VALUES('active',?,'fg-disabled',?)").run(script,JSON.stringify({sources:{tx:['320k']}}))
 const id='lx-fg-disabled'
 save('lx',id,'3120','受限')
 const calls=[]
 let nested
 t.mock.method(globalThis,'fetch',async(raw,options)=>{
  if(new URL(raw).hostname==='www.kuwo.cn')return Response.json({data:{lrclist:[{time:0,lineLyric:'直连'}]}})
  calls.push(JSON.parse(options.body).op)
  nested=await direct.diagnostics()
  return new Response(null,{status:503})
 })
 assert.equal((await request('lx','stream',{id})).status,404)
 assert.equal((await api('lx','getLyrics',{id})).lyrics.value,'[00:00.00]直连')
 assert.deepEqual(calls,['lyrics'])
 assert.equal(nested.functionGraph,undefined)
})

test('Cloud identifies FunctionGraph as the source of an exact Kuwo fallback and counts one switch',async t=>{
 const {sql,request,diagnostics}=database(t,fg('switch'))
 const candidate={source:'kw',sourceId:'3121',title:'候选',artist:'甲',refs:{rid:'3121'}}
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt,profile) VALUES('active',?,'fg-switch',?)").run(script,JSON.stringify({sources:{kw:['320k']}}))
 sql.prepare("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,refs,added) VALUES('lx','lx-fg-switch','tx','abc','候选','甲',?,'')").run(JSON.stringify({_alts:[candidate]}))
 const calls=[]
 t.mock.method(globalThis,'fetch',async(raw,{body})=>{
  calls.push(JSON.parse(body).id)
  return success({url:'https://cdn.kuwo.cn/alternate.mp3',quality:'320k'})
 })
 const before=(await diagnostics()).playback
 const response=await request('lx','stream',{id:'lx-fg-switch'})
 assert.equal(response.headers.get('X-LX-Source'),'functiongraph-302')
 assert.equal(response.headers.get('Location'),'https://cdn.kuwo.cn/alternate.mp3')
 assert.equal((await diagnostics()).playback.fallbacks,before.fallbacks+1)
 assert.deepEqual(calls,['3121'])
 assert.equal((await diagnostics('listScripts')).scripts[0].stats,null)
})

test('only Cloud administrators can ping the configured FunctionGraph function',async t=>{
 const {env,diagnostics}=database(t,{LX_FG_URN:'urn:fss:cn-north-4:0123456789abcdef0123456789abcdef:function:default:lx-music:latest',
  LX_FG_AK:'A'.repeat(20),LX_FG_SK:'b'.repeat(40),LX_FG_KEY:'ab'.repeat(32)})
 const calls=[]
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  calls.push([new URL(url).hostname,JSON.parse(JSON.parse(init.body).body)])
  return Response.json({status:200,result:JSON.stringify({statusCode:200,isBase64Encoded:false,body:JSON.stringify({v:1,data:'pong'})})})
 })
 const denied=await worker.fetch(new Request('https://example.org/api/sources',{
  method:'POST',body:JSON.stringify({action:'probeFunctionGraph',u:'guest',p:'demo'})
 }),env)
 assert.equal(denied.status,403)
 assert.equal(calls.length,0)
 const result=await diagnostics('probeFunctionGraph')
 assert.deepEqual(result,{ok:true,available:true,ms:result.ms})
 assert.ok(result.ms>=0)
 assert.deepEqual(calls,[['functiongraph.cn-north-4.myhuaweicloud.com',{v:1,op:'ping'}]])
})
