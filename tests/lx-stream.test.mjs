import {loadWorker} from '../scripts/load-worker.mjs'
import {ffmpeg} from '../src/shared/ffmpeg.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {createLXPort,createLXStream,openPublic,parsePublicUrl} from '../src/lx/lx-stream.mjs'
import {createLXExtras} from '../src/lx/lx-extras.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {collection} from '../src/library/collection.mjs'
import * as diagnostics from '../src/shared/diagnostics.js'

const {default:worker,publicTrack,streamPublic}=await loadWorker()

const mockResponse=(statusCode,headers,body='')=>Object.assign(
 Readable.from(body===null?[]:[Buffer.isBuffer(body)?body:Buffer.from(body)]),
 {statusCode,headers}
)

const demoScript=`
lx.on(lx.EVENT_NAMES.request, ({source, action, info}) => new Promise((resolve, reject) => {
  const meta = info.musicInfo
  const url = 'https://resolver.example.com/api?source=' + source + '&id=' + encodeURIComponent(meta.songmid)
  lx.request(url, {method:'GET', headers:{Accept:'application/json'}}, (err, resp, body) => {
    if (err || !body || !body.url) return reject(err || new Error('no url'))
    resolve(body.url)
  })
}))
lx.send(lx.EVENT_NAMES.inited, {
  status: true,
  sources: {
    kw: {actions:['musicUrl'], qualitys:['128k','320k']},
    tx: {actions:['musicUrl'], qualitys:['128k','320k','flac']},
    kg: {actions:['musicUrl'], qualitys:['128k']}
  }
})
`

test('SSRF guards reject private, loopback, tailnet, fake-IP and userinfo URLs',async()=>{
 for(const bad of [
  'ftp://example.com/a.mp3',
  'http://user:pass@example.com/a.mp3',
  'http://localhost/secret',
  'http://127.0.0.1/secret',
  'http://10.0.0.1/secret',
  'http://100.64.0.1/tailnet',
  'http://169.254.169.254/meta',
  'http://192.168.1.1/router',
  'http://198.18.0.1/fakeip',
  'http://[::1]/local',
  'http://service.internal/x'
 ]){
  await assert.rejects(()=>openPublic(bad,{timeoutMs:500}))
 }
 assert.doesNotThrow(()=>parsePublicUrl('https://audio.example.com/track.mp3'))
})

test('LX port filters headers, preserves safe redirect location and bounds bodies',async()=>{
 const port=createLXPort(async(url,opts)=>{
  if(url==='https://api.example.com/redir'){
   return mockResponse(302,{location:'/next.json','set-cookie':'secret=1'},'ignored')
  }
  if(url==='https://api.example.com/json'){
   return mockResponse(200,{'content-type':'application/json','set-cookie':'secret=1'},JSON.stringify({ok:true}))
  }
  if(url==='https://cdn.example.com/audio.mp3'){
   assert.equal(opts.headers.range,'bytes=0-2047')
   return mockResponse(206,{'content-type':'audio/mpeg','content-range':'bytes 0-2047/9999'},Buffer.alloc(4096,0x41))
  }
  throw Error('unexpected '+url)
 })
 const r1=await port.request('https://api.example.com/redir',{method:'GET'})
 assert.equal(r1.statusCode,302)
 assert.equal(r1.headers.location,'https://api.example.com/next.json')
 assert.equal(r1.headers['set-cookie'],undefined)
 assert.equal(r1.body,'')

 const r2=await port.request('https://api.example.com/json',{method:'GET'})
 assert.equal(r2.body.ok,true)
 assert.equal(r2.headers['set-cookie'],undefined)

 const r3=await port.request('https://cdn.example.com/audio.mp3',{method:'GET',headers:{Range:'bytes=0-2047'}})
 assert.equal(r3.statusCode,206)
 assert.equal(r3.body.length,2048)
})

test('playback metrics bound latency samples and exclude canceled, partial and non-play requests',async()=>{
 let time=0
 const stats=diagnostics.createPlaybackStats(()=>time)
 assert.equal(stats.snapshot().p95Ms,null)
 const req=new Request('https://example.org/rest/stream.view?u=someone&p=private')
 const play=async(ms,code=200,request=req)=>stats.measure(request,async sample=>{
  time+=ms
  sample.cacheHit=true
  sample.retried=true
  sample.fallback=true
  return new Response(null,{status:code})
 })
 for(const code of [416,499])await play(500,code)
 for(const init of [{method:'HEAD'},{headers:{Range:'bytes=21-'}},{signal:AbortSignal.abort()}]){
  await play(500,200,new Request(req.url,init))
 }
 await play(500,200,new Request('https://example.org/rest/download.view'))
 assert.equal(stats.snapshot().total,0)
 await play(15000,502)
 for(let ms=1;ms<=200;ms++)await play(ms,ms===1?302:ms===2?502:206)
 assert.deepEqual(stats.snapshot(),{limit:200,total:200,successes:199,failures:1,redirects:1,
  cacheHits:199,fallbacks:199,retries:200,avgMs:101,p95Ms:190})
 await assert.rejects(stats.measure(req,async()=>{throw Error('offline')}))
 assert.equal(stats.snapshot().failures,2)
})

test('createLXStream caches URLs for seeking, follows redirects, retries stale 403 and rejects HTML',async()=>{
 let resolveCalls=0,audioCalls=0,stale=true
 const audio=Buffer.from('ID3'+ 'x'.repeat(200))
 const open=async(url,opts)=>{
  if(url.startsWith('https://resolver.example.com/api')){
   resolveCalls++
   return mockResponse(200,{'content-type':'application/json'},JSON.stringify({
    url:resolveCalls===1?'https://cdn.example.com/old.mp3':'https://cdn.example.com/fresh.mp3'
   }))
  }
  if(url==='https://cdn.example.com/old.mp3'){
   if(stale){stale=false;return mockResponse(403,{'content-type':'text/plain'},'expired')}
  }
  if(url==='https://cdn.example.com/fresh.mp3'){
   return mockResponse(302,{location:'https://edge.example.com/stream.mp3'},'')
  }
  if(url==='https://edge.example.com/stream.mp3'){
   audioCalls++
   if(opts.method==='HEAD')return mockResponse(200,{'content-type':'audio/mpeg','content-length':String(audio.length)},'')
   const range=opts.headers.range
   if(range==='bytes=3-12'){
    return mockResponse(206,{'content-type':'audio/mpeg','content-range':'bytes 3-12/'+audio.length,'content-length':'10'},audio.subarray(3,13))
   }
   return mockResponse(200,{'content-type':'audio/mpeg','content-length':String(audio.length)},audio)
  }
  if(url==='https://cdn.example.com/html.mp3'){
   return mockResponse(200,{'content-type':'audio/mpeg'},'<!doctype html><html>denied</html>')
  }
  throw Error('unexpected '+url)
 }
 const cfg={mode:'lx',script:demoScript,quality:'320k',providers:['kw','tx','kg']}
 const profile={name:'Test',version:'1.0',sources:{kw:['128k','320k'],tx:['128k','320k','flac'],kg:['128k']}}
 const lxStream=createLXStream({getConfig:()=>cfg,getProfile:()=>profile,enabled:true,mode:'proxy',open})
 const row={source:'kw',sourceId:'12345',title:'Test Song',artist:'Singer',duration:200,refs:{rid:'12345'}}

 // First call hits 403 on cached/first URL, evicts cache, retries and streams via 302 edge.
 const r1=await lxStream.stream(new Request('http://localhost/rest/stream.view'),row)
 assert.equal(r1.status,200)
 assert.equal(r1.headers.get('x-lx-source'),'lx-stream')
 assert.equal(Buffer.from(await r1.arrayBuffer()).length,audio.length)
 assert.equal(resolveCalls,2)

 // Seeking hits cache — no extra resolver call.
 const r2=await lxStream.stream(new Request('http://localhost/rest/stream.view',{headers:{Range:'bytes=3-12'}}),row)
 assert.equal(r2.status,206)
 assert.equal(r2.headers.get('content-range'),'bytes 3-12/'+audio.length)
 assert.equal(Buffer.from(await r2.arrayBuffer()).toString(),'x'.repeat(10))
 assert.equal(resolveCalls,2)

 // HEAD succeeds cleanly.
 const r3=await lxStream.stream(new Request('http://localhost/rest/stream.view',{method:'HEAD'}),row)
 assert.equal(r3.status,200)
 assert.equal(r3.headers.get('content-length'),String(audio.length))
 assert.equal(resolveCalls,2)
 assert(audioCalls>=3)

 // Redirect mode emits 302 for HTTPS streams when allowed.
 lxStream.set(true,'redirect')
 const r4=await lxStream.stream(new Request('http://localhost/rest/stream.view'),row,{canRedirect:true})
 assert.equal(r4.status,302)
 assert.equal(r4.headers.get('location'),'https://cdn.example.com/fresh.mp3')
 await lxStream.stream(new Request('http://localhost/rest/stream.view',{headers:{range:'bytes=0-1'}}),row,{canRedirect:true})
 const {playback}=lxStream.diagnostics()
 assert.equal(playback.total,3)
 assert.equal(playback.successes,3)
 assert.equal(playback.redirects,2)
 assert.equal(playback.cacheHits,1)
 assert.equal(playback.retries,1)
})

const warmRow=sourceId=>({source:'tx',sourceId,title:'Demo',artist:'Artist',duration:200,refs:{mid:sourceId}})
const warmStream=open=>createLXStream({
 enabled:true,open,getConfig:()=>({mode:'lx',script:demoScript,quality:'128k'}),
 getProfile:()=>({sources:{tx:['128k']}})
})
const resolvedAudio=id=>mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/'+id+'.mp3'}))

test('Node never reopens a rejected URL and skips refresh on timeout or rate limit',async()=>{
 for(const status of [403,429,'timeout']){
  let resolutions=0,opens=0
  const stream=warmStream(async url=>{
   if(url.includes('resolver.example.com')){resolutions++;return resolvedAudio('same')}
   opens++
   if(status==='timeout')throw new DOMException('Timed out','TimeoutError')
   return mockResponse(status,{},'blocked')
  })
  assert.equal(await stream.stream(new Request('https://example.org/rest/stream'),warmRow('a')),null)
  assert.equal(opens,1,String(status))
  assert.equal(resolutions,status===403?2:1)
  assert.equal(stream.diagnostics().playback.retries,status===403?1:0)
  if(status===403)assert.equal(stream.diagnostics().cache.cache,0)
 }
})

test('Node evicts a second rejected link without a third attempt',async()=>{
 let opened=0,resolved=0
 const stream=warmStream(async url=>{
  if(url.includes('resolver.example.com'))return resolvedAudio(String(++resolved))
  opened++
  return mockResponse(410,{},'expired')
 })
 assert.equal(await stream.stream(new Request('https://example.org/rest/stream'),warmRow('bad')),null)
 assert.equal(resolved,2)
 assert.equal(opened,2)
 assert.equal(stream.diagnostics().cache.cache,0)
})

test('a late 403 gives the new lookup only the remaining startup time without aborting other listeners',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
 const pending=Promise.withResolvers(),release=Promise.withResolvers()
 const row=warmRow('late')
 let lookups=0,opens=0
 const stream=warmStream(async url=>{
  if(url.includes('resolver.example.com')){
   if(++lookups===1)return resolvedAudio('expired')
   pending.resolve()
   await release.promise
   return resolvedAudio('fresh')
  }
  opens++
  t.mock.timers.tick(7900)
  return mockResponse(403,{},'expired')
 })
 const first=stream.stream(new Request('https://example.org/rest/stream'),row)
 await pending.promise
 const second=stream.resolve(row)
 t.mock.timers.tick(101)
 const result=await Promise.race([first,new Promise(resolve=>setImmediate(()=>resolve('still blocked')))])
 release.resolve()
 assert.equal(await second,'https://cdn.example.com/fresh.mp3')
 assert.equal(result,null)
 assert.equal(opens,1)
})

test('Node resolution deadline stops slow work without caching a late response',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const started=Promise.withResolvers(),release=Promise.withResolvers()
 const stream=warmStream(async(url,options)=>{
  started.resolve(options.signal)
  await release.promise
  return resolvedAudio('late')
 })
 const pending=stream.resolve(warmRow('slow'))
 const signal=await started.promise
 t.mock.timers.tick(6500)
 release.resolve()
 assert.equal(await pending,null)
 assert.equal(signal?.aborted,true)
 assert.equal(stream.diagnostics().logs[0].reason,'timeout')
 assert.equal(stream.diagnostics().cache.cache,0)
 assert.equal(stream.diagnostics().health[0]?.failures,1)
})

test('prewarming a burst leaves room for playback and shares the first three tracks',{timeout:8000},async()=>{
 const started=Promise.withResolvers(),release=Promise.withResolvers(),calls=[]
 const stream=warmStream(async address=>{
  const id=new URL(address).searchParams.get('id')
  calls.push(id)
  if(id!=='play'){
   if(calls.length===3)started.resolve()
   await release.promise
  }
  return resolvedAudio(id)
 })
 const rows=Array.from({length:8},(_,i)=>warmRow(String(i)))
 stream.warm(rows[0])
 rows.forEach(stream.warm)
 await started.promise
 const joined=stream.resolve(rows[0])
 let played
 try{played=await stream.resolve(warmRow('play'))}finally{release.resolve()}
 assert.equal(await joined,'https://cdn.example.com/0.mp3')
 await Promise.all(rows.slice(1,3).map(row=>stream.resolve(row)))
 assert.equal(played,'https://cdn.example.com/play.mp3')
 assert.deepEqual(calls.sort(),['0','1','2','play'])
 assert.deepEqual(stream.diagnostics().cache,{cache:4,failCache:0})
})

test('a failed prewarm lets waiting listeners retry once while normal failures stay cached',async()=>{
 let calls=0
 const stream=warmStream(async()=>{
  if(++calls===2)return resolvedAudio('ok')
  return mockResponse(404,{'content-type':'application/json'},'{}')
 })
 const row=warmRow('try')
 stream.warm(row)
 const played=await Promise.all([stream.resolve(row),stream.resolve(row)])
 assert.deepEqual(played,['https://cdn.example.com/ok.mp3','https://cdn.example.com/ok.mp3'])
 assert.equal(calls,2)
 assert.equal(await stream.resolve(warmRow('missing')),null)
 assert.equal(await stream.resolve(warmRow('missing')),null)
 assert.equal(calls,3)
 assert.deepEqual(stream.diagnostics().cache,{cache:1,failCache:1})
})

test('reset discards a pending prewarm without retrying it against the new settings',{timeout:8000},async()=>{
 const started=Promise.withResolvers(),release=Promise.withResolvers()
 let calls=0
 const stream=warmStream(async()=>{
  if(++calls===1){
   started.resolve()
   await release.promise
   return resolvedAudio('old')
  }
  return resolvedAudio('new')
 })
 const row=warmRow('reset')
 stream.warm(row)
 await started.promise
 const old=stream.resolve(row)
 stream.reset()
 try{assert.equal(await stream.resolve(row),'https://cdn.example.com/new.mp3')}finally{release.resolve()}
 assert.equal(await old,null)
 assert.equal(await stream.resolve(row),'https://cdn.example.com/new.mp3')
 assert.equal(calls,2)
})

test('createLXExtras parses structured synced lyrics and serves validated covers',async()=>{
 const png=Buffer.from('89504e470d0a1a0a0000000d49484452','hex')
 const open=async url=>{
  if(url.includes('fcg_query_lyric_new')){
   return mockResponse(200,{'content-type':'application/json'},JSON.stringify({lyric:'[00:01.20]第一句\n[00:05.00]I&apos;m back'}))
  }
  if(url.includes('fcg_play_single_song')){
   return mockResponse(200,{'content-type':'application/json'},JSON.stringify({data:[{album:{mid:'004HaG7p4ZkhXA'}}]}))
  }
  throw Error('unexpected '+url)
 }
 const follow=async url=>{
  assert.match(url,/y\.gtimg\.cn\/music\/photo_new\/T002R300x300M000004HaG7p4ZkhXA\.jpg/)
  return {res:mockResponse(200,{'content-type':'image/png'},png),finalUrl:url}
 }
 const extras=createLXExtras({open,follow})
 const row={source:'tx',sourceId:'001auUcH4WQs2V',title:'恋人',artist:'李荣浩',duration:275,refs:{mid:'001auUcH4WQs2V'}}
 const lrc=await extras.getLyrics('getLyricsBySongId',row)
 assert.equal(lrc.lyricsList.structuredLyrics[0].synced,true)
 assert.deepEqual(lrc.lyricsList.structuredLyrics[0].line,[
  {start:1200,value:'第一句'},
  {start:5000,value:"I'm back"}
 ])
 const cover=await extras.getCover(row)
 assert.equal(cover.status,200)
 assert.equal(cover.headers.get('content-type'),'image/png')
 assert.deepEqual(Buffer.from(await cover.arrayBuffer()),png)
})

test('panel and worker integrate LX stream toggle, playable search and cover metadata',async t=>{
 const pass=randomBytes(16).toString('hex')
 const dir=mkdtempSync(join(tmpdir(),'lx-stream-panel-'))
 const db=collection(':memory:',{recommendations:true})
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 const localLibrary={tracks:()=>[]}
 const panel=createPanel({pass,localLibrary,collections:db,dataDir:pathToFileURL(dir+'/'),publicTrack,streamPublic})
 const env={MUSIC_PASS:pass,collections:db,localLibrary,panel,
  providerSearch:panel.search(async()=>[{source:'tx',sourceId:'001auUcH4WQs2V',title:'恋人',artist:'李荣浩',album:'黑马',duration:275,refs:{mid:'001auUcH4WQs2V'}}])}
 const callSettings=(action,data={})=>panel.handle(new Request('http://localhost/api/sources',{
  method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,u:'lx',p:pass,...data})
 })).then(r=>r.json())
 const api=async(a,p={})=>(await(await worker.fetch(new Request('http://localhost/rest/'+a+'.view?'+new URLSearchParams({u:'lx',p:pass,f:'json',...p})),env)).json())['subsonic-response']

 assert.equal((await callSettings('setLXStream',{enabled:true})).ok,false)
 assert((await callSettings('save',{config:{mode:'lx',providers:['kw','tx','kg'],quality:'auto',script:demoScript}})).ok)
 const enabled=await callSettings('setLXStream',{enabled:true,mode:'proxy'})
 assert.equal(enabled.ok,true)
 assert.equal(enabled.lxStream,true)
 assert.equal(enabled.lxStreamMode,'proxy')

 const res=await api('search3',{query:'可播放 恋人'})
 const song=res.searchResult3.song[0]
 assert(song)
 assert.equal(song.title,'恋人')
 assert.equal(song.coverArt,song.id)

 const disabled=await callSettings('setLXStream',{enabled:false})
 assert.equal(disabled.lxStream,false)
})

test('auto quality falls back from flac to 320k/128k when higher quality fails',async()=>{
 const tried=[]
 const fallbackScript=`
 lx.on(lx.EVENT_NAMES.request, ({info}) => new Promise((resolve, reject) => {
   lx.request('https://r.example.com/?q=' + info.type, {method:'GET'}, (e, r, b) => {
     if (e || !b || !b.url) return reject(e || new Error('unavailable'))
     resolve(b.url)
   })
 }))
 lx.send(lx.EVENT_NAMES.inited, {status:true, sources:{tx:{actions:['musicUrl'], qualitys:['128k','320k','flac']}}})
 `
 const open=async url=>{
  const q=new URL(url).searchParams.get('q')
  tried.push(q)
  if(q==='128k')return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/ok.mp3'}))
  return mockResponse(404,{'content-type':'application/json'},JSON.stringify({error:'nope'}))
 }
 const lxStream=createLXStream({
  getConfig:()=>({mode:'lx',script:fallbackScript,quality:'auto',providers:['tx']}),
  getProfile:()=>({sources:{tx:['128k','320k','flac']}}),
  enabled:true,mode:'proxy',open
 })
 const resolved=await lxStream.resolve({source:'tx',sourceId:'001',title:'Demo',artist:'Artist',duration:200,refs:{mid:'001'}})
 assert.equal(resolved,'https://cdn.example.com/ok.mp3')
 assert.deepEqual(tried,['flac','128k'])
})

test('auto quality hedges slow primary with fast 128k and coalesces concurrent stale-URL retries',async()=>{
 const raceScript=`
 lx.on(lx.EVENT_NAMES.request, ({info}) => new Promise((resolve, reject) => {
   lx.request('https://r.example.com/?q=' + info.type, {method:'GET'}, (e, r, b) => {
     if (e || !b || !b.url) return reject(e || new Error('unavailable'))
     resolve(b.url)
   })
 }))
 lx.send(lx.EVENT_NAMES.inited, {status:true, sources:{tx:{actions:['musicUrl'], qualitys:['128k','320k','flac']}}})
 `
 const openRace=async url=>{
  const q=new URL(url).searchParams.get('q')
  if(q==='flac'){await new Promise(r=>setTimeout(r,1200));return mockResponse(404,{'content-type':'application/json'},'{}')}
  return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/fast128.mp3'}))
 }
 const t0=Date.now()
 const fast=createLXStream({
  getConfig:()=>({mode:'lx',script:raceScript,quality:'auto',providers:['tx']}),
  getProfile:()=>({sources:{tx:['128k','320k','flac']}}),
  enabled:true,mode:'proxy',open:openRace
 })
 const url=await fast.resolve({source:'tx',sourceId:'race1',title:'Fast',artist:'A',duration:200,refs:{mid:'race1'}})
 const elapsed=Date.now()-t0
 assert.equal(url,'https://cdn.example.com/fast128.mp3')
 assert(elapsed<1100,'expected hedge to beat slow flac, got '+elapsed+'ms')

 // Coalesced stale-URL retries across 6 concurrent stream calls
 let resolveCount=0
 const openCoalesce=async url=>{
  if(url.startsWith('https://r.example.com/')){
   resolveCount++
   await new Promise(r=>setTimeout(r,60))
   return mockResponse(200,{'content-type':'application/json'},JSON.stringify({
    url:resolveCount===1?'https://cdn.example.com/stale.mp3':'https://cdn.example.com/new.mp3'
   }))
  }
  if(url.endsWith('stale.mp3'))return mockResponse(403,{'content-type':'text/plain'},'expired')
  return mockResponse(200,{'content-type':'audio/mpeg','content-length':'64'},Buffer.alloc(64,0x49))
 }
 const coal=createLXStream({
  getConfig:()=>({mode:'lx',script:raceScript,quality:'128k',providers:['tx']}),
  getProfile:()=>({sources:{tx:['128k']}}),
  enabled:true,mode:'proxy',open:openCoalesce
 })
 const row={source:'tx',sourceId:'c1',title:'Coal',artist:'A',duration:200,refs:{mid:'c1'}}
 const replies=await Promise.all(Array.from({length:6},()=>coal.stream(new Request('http://localhost/rest/stream.view'),row)))
 assert(replies.every(r=>r?.status===200))
 assert.equal(resolveCount,2)
})

test('stream falls back to an exact match on another platform when the selected platform fails',async()=>{
 const fallbackScript=`
 lx.on(lx.EVENT_NAMES.request, ({source}) => new Promise((resolve, reject) => {
   lx.request('https://r.example.com/' + source, {method:'GET'}, (e, r, b) => {
     if (e || !b || !b.url) return reject(e || new Error('unavailable'))
     resolve(b.url)
   })
 }))
 lx.send(lx.EVENT_NAMES.inited, {status:true, sources:{kw:{actions:['musicUrl'], qualitys:['128k']}, tx:{actions:['musicUrl'], qualitys:['128k']}}})
 `
 const open=async url=>{
  if(url==='https://r.example.com/tx')return mockResponse(404,{'content-type':'application/json'},'{}')
  if(url==='https://r.example.com/kw')return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/kw.mp3'}))
  return mockResponse(200,{'content-type':'audio/mpeg','content-length':'32'},Buffer.alloc(32,0x49))
 }
 const lxStream=createLXStream({
  getConfig:()=>({mode:'lx',script:fallbackScript,quality:'128k',providers:['kw','tx']}),
  getProfile:()=>({sources:{kw:['128k'],tx:['128k']}}),
  enabled:true,mode:'proxy',open,
  fallbackSearch:async()=>[
   {source:'kw',sourceId:'999',title:'晴天',artist:'周杰伦',duration:269,refs:{rid:'999'}},
   {source:'kw',sourceId:'888',title:'别的歌',artist:'周杰伦',duration:269,refs:{rid:'888'}}
  ]
 })
 const res=await lxStream.stream(new Request('http://localhost/rest/stream.view'),{source:'tx',sourceId:'001',title:'晴天',artist:'周杰伦',duration:269,refs:{mid:'001'}})
 assert.equal(res.status,200)
 assert.equal(res.headers.get('x-lx-source'),'lx-stream-fallback-kw')

 const resJP=await lxStream.stream(new Request('http://localhost/rest/stream.view'),{source:'tx',sourceId:'002',title:'晴天 (注释)',artist:'周杰伦 (Jay Chou)',duration:269,refs:{mid:'002'}})
 assert.equal(resJP.status,200)
 assert.equal(resJP.headers.get('x-lx-source'),'lx-stream-fallback-kw')
 const live=await lxStream.stream(new Request('http://localhost/rest/stream.view'),{source:'tx',sourceId:'003',title:'晴天 (Live/注释)',artist:'周杰伦',duration:269,refs:{mid:'003'}})
 assert.equal(live,null)
 const stats=lxStream.diagnostics().playback
 assert.equal(stats.total,3)
 assert.equal(stats.fallbacks,2)
 assert.equal(stats.failures,1)
})

test('fallback rechecks merged and stored alternatives before limiting candidates or searching',async()=>{
 const queries=[],resolved=[]
 const row={source:'wy',sourceId:'10',title:'测试 A',artist:'甲组',duration:150}
 const match={...row,source:'kw',sourceId:'11'}
 const stale=[{...match,sourceId:'12',title:'测试 A (Live)'},{...match,sourceId:'13',artist:''}]
 const stream=createLXStream({
  enabled:true,mode:'redirect',getConfig:()=>({mode:'lx',script:demoScript,quality:'128k'}),
  getProfile:()=>({sources:{kw:['128k']}}),
  fallbackSearch:async q=>{queries.push(q);return [{...match,sourceId:'14'}]},
  open:async url=>{
   resolved.push(new URL(url).searchParams.get('id'))
   return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/audio.mp3'}))
  }
 })
 const play=overrides=>stream.stream(new Request('http://localhost/rest/stream.view'),{...row,...overrides},{canRedirect:true})
 assert.equal((await play({alts:[...stale,match]}))?.status,302)
 assert.deepEqual(queries,[])
 assert.deepEqual(resolved,['11'])
 assert.equal((await play({refs:{_alts:stale}}))?.status,302)
 assert.deepEqual(queries,['测试 A 甲组'])
 assert.deepEqual(resolved,['11','14'])
})

test('Ogg prefers non-Ogg cross-platform source first, then falls back to ffmpeg MP3 transcode',async()=>{
 const {execFileSync}=await import('node:child_process')
 const oggBytes=execFileSync(ffmpeg,[
  '-nostdin','-v','error','-f','lavfi','-i','anullsrc=r=44100:cl=stereo','-t','0.4',
  '-c:a','vorbis','-strict','-2','-f','ogg','pipe:1'
 ])
 const script=`
 lx.on(lx.EVENT_NAMES.request, ({source}) => new Promise((resolve, reject) => {
   lx.request('https://r.example.com/' + source, {method:'GET'}, (e, r, b) => {
     if (e || !b || !b.url) return reject(e || new Error('unavailable'))
     resolve(b.url)
   })
 }))
 lx.send(lx.EVENT_NAMES.inited, {status:true, sources:{kw:{actions:['musicUrl'], qualitys:['128k']}, tx:{actions:['musicUrl'], qualitys:['128k']}}})
 `
 // 1. Non-Ogg alternative wins over Ogg with zero transcode
 const preferNonOgg=createLXStream({
  getConfig:()=>({mode:'lx',script,quality:'128k',providers:['kw','tx']}),
  getProfile:()=>({sources:{kw:['128k'],tx:['128k']}}),
  enabled:true,mode:'proxy',transcodeOgg:true,
  open:async url=>{
   if(url==='https://r.example.com/kw')return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/song.ogg'}))
   if(url==='https://r.example.com/tx')return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/song.mp3'}))
   if(url.endsWith('.ogg'))return mockResponse(200,{'content-type':'audio/ogg','content-length':String(oggBytes.length)},oggBytes)
   return mockResponse(200,{'content-type':'audio/mpeg','content-length':'64'},Buffer.alloc(64,0x49))
  },
  fallbackSearch:async()=>[{source:'tx',sourceId:'t1',title:'夜色',artist:'玉置浩二',duration:313,refs:{mid:'t1'}}]
 })
 const r1=await preferNonOgg.stream(new Request('http://localhost/rest/stream.view'),{source:'kw',sourceId:'k1',title:'夜色',artist:'玉置浩二',duration:313,refs:{rid:'k1'}})
 assert.equal(r1.status,200)
 assert.equal(r1.headers.get('content-type'),'audio/mpeg')
 assert.equal(r1.headers.get('x-lx-source'),'lx-stream-fallback-tx')
 await r1.arrayBuffer()

 // 2. When no non-Ogg exists, ffmpeg transcodes Ogg to MP3
 const transcodeOnly=createLXStream({
  getConfig:()=>({mode:'lx',script,quality:'128k',providers:['kw']}),
  getProfile:()=>({sources:{kw:['128k']}}),
  enabled:true,mode:'proxy',transcodeOgg:true,
  open:async url=>{
   if(url==='https://r.example.com/kw')return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/only.ogg'}))
   return mockResponse(200,{'content-type':'audio/ogg','content-length':String(oggBytes.length)},oggBytes)
  },
  fallbackSearch:async()=>[]
 })
 const r2=await transcodeOnly.stream(new Request('http://localhost/rest/stream.view'),{source:'kw',sourceId:'k2',title:'夜色',artist:'玉置浩二',duration:313,refs:{rid:'k2'}})
 assert.equal(r2.status,200)
 assert.equal(r2.headers.get('content-type'),'audio/mpeg')
 assert.equal(r2.headers.get('accept-ranges'),'none')
 assert.equal(r2.headers.get('x-lx-source'),'lx-stream-transcode')
 const mp3=Buffer.from(await r2.arrayBuffer())
 assert(mp3.length>500,'expected real transcoded mp3 bytes')
 assert(mp3.subarray(0,3).toString('ascii')==='ID3'||(mp3[0]===0xff&&(mp3[1]&0xe0)===0xe0),'expected MP3 header')

 // 3. When transcodeOgg is disabled (cloud mode), original Ogg is passed through
 const cloudMode=createLXStream({
  getConfig:()=>({mode:'lx',script,quality:'128k',providers:['kw']}),
  getProfile:()=>({sources:{kw:['128k']}}),
  enabled:true,mode:'proxy',transcodeOgg:false,
  open:async url=>{
   if(url==='https://r.example.com/kw')return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/only.ogg'}))
   return mockResponse(200,{'content-type':'audio/ogg','content-length':String(oggBytes.length)},oggBytes)
  },
  fallbackSearch:async()=>[]
 })
 const r3=await cloudMode.stream(new Request('http://localhost/rest/stream.view'),{source:'kw',sourceId:'k3',title:'夜色',artist:'玉置浩二',duration:313,refs:{rid:'k3'}})
 assert.equal(r3.status,200)
 assert.equal(r3.headers.get('content-type'),'audio/ogg')
 assert.equal(r3.headers.get('x-lx-source'),'lx-stream')
})

test('a fast primary redirect finishes without starting a remote fallback search',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 let searches=0
 const script='lx.on("request",async()=>"https://cdn.example.com/primary.mp3");lx.send("inited",{status:true,sources:{tx:{actions:["musicUrl"],qualitys:["128k"]}}})'
 const stream=createLXStream({
  enabled:true,mode:'redirect',getConfig:()=>({mode:'lx',script,quality:'128k'}),
  getProfile:()=>({sources:{tx:['128k'],kw:['128k']}}),
  fallbackSearch:async()=>{searches++;return []}
 })
 const response=stream.stream(new Request('http://localhost/rest/stream'),warmRow('1'),{canRedirect:true})
 t.mock.timers.tick(1)
 assert.equal((await response).status,302)
 t.mock.timers.tick(1000)
 assert.equal(searches,0)
})

test('stored alternatives can win while the primary is pending with catalog search off',async()=>{
 const release=Promise.withResolvers()
 const audio=[]
 let primaryFinished=false
 const track=warmRow('slow')
 const alt={...track,source:'kw',sourceId:'fast',refs:{rid:'fast'}}
 const stream=createLXStream({
  enabled:true,mode:'proxy',getConfig:()=>({mode:'lx',script:demoScript,quality:'128k'}),
  getProfile:()=>({sources:{kw:['128k'],tx:['128k']}}),
  open:async url=>{
   if(url.startsWith('https://cdn.example.com/')){
    audio.push(url)
    return mockResponse(200,{'content-type':'audio/mpeg'},Buffer.alloc(32,0x49))
   }
   if(new URL(url).searchParams.get('id')==='fast')return resolvedAudio('fast')
   await release.promise
   primaryFinished=true
   return resolvedAudio('slow')
  }
 })
 const timer=setTimeout(release.resolve,2000)
 try{
  const res=await stream.stream(new Request('http://localhost/rest/stream'),{...track,alts:[alt]})
  assert.equal(res.headers.get('x-lx-source'),'lx-stream-fallback-kw')
  await res.arrayBuffer()
  assert.equal(primaryFinished,false)
 }finally{clearTimeout(timer);release.resolve()}
 // The slow URL can populate the cache, but must not open a second audio stream.
 await stream.resolve(track)
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual(audio,['https://cdn.example.com/fast.mp3'])
})

test('tx stream hedges a slow upstream with kw before the primary times out',async()=>{
 const script=`
 lx.on(lx.EVENT_NAMES.request, ({source}) => new Promise((resolve, reject) => {
   lx.request('https://r.example.com/' + source, {method:'GET'}, (e, r, b) => {
     if (e || !b || !b.url) return reject(e || new Error('unavailable'))
     resolve(b.url)
   })
 }))
 lx.send(lx.EVENT_NAMES.inited, {status:true, sources:{kw:{actions:['musicUrl'], qualitys:['128k']}, tx:{actions:['musicUrl'], qualitys:['128k']}}})
 `
 const t0=Date.now()
 const lxStream=createLXStream({
  getConfig:()=>({mode:'lx',script,quality:'128k',providers:['kw','tx']}),
  getProfile:()=>({sources:{kw:['128k'],tx:['128k']}}),
  enabled:true,mode:'proxy',
  open:async url=>{
   if(url==='https://r.example.com/tx'){await new Promise(r=>setTimeout(r,4500));return mockResponse(404,{'content-type':'application/json'},'{}')}
   if(url==='https://r.example.com/kw')return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/kw.mp3'}))
   return mockResponse(200,{'content-type':'audio/mpeg','content-length':'64'},Buffer.alloc(64,0x49))
  },
  fallbackSearch:async()=>[{source:'kw',sourceId:'k9',title:'愿与愁',artist:'林俊杰',duration:230,refs:{rid:'k9'}}]
 })
 const res=await lxStream.stream(new Request('http://localhost/rest/stream.view'),{source:'tx',sourceId:'009',title:'愿与愁',artist:'林俊杰',duration:230,refs:{mid:'009'}})
 const elapsed=Date.now()-t0
 assert.equal(res.status,200)
 assert.equal(res.headers.get('x-lx-source'),'lx-stream-fallback-kw')
 assert(elapsed<3200,'expected hedge to start kw well before tx timeout, got '+elapsed+'ms')
})

test('LX scripts respect priority, ignore disabled and unsupported entries, and fall through misses and Ogg',async()=>{
 const attempts=[]
 const open=async url=>{
  const id=new URL(url).pathname
  attempts.push(id)
  return mockResponse(200,{'content-type':'application/json'},JSON.stringify(id==='/miss'?{}:{url:'https://media.example.com'+id}))
 }
 const entry=(id,priority,enabled=true,source='tx')=>({id,priority,enabled,
  script:demoScript.replace('/api?', '/'+id+'?'),profile:{sources:{[source]:['128k']}}})
 const cfg={mode:'lx',quality:'128k',scripts:[entry('win.mp3',4),entry('miss',2),entry('off',0,false),entry('other',1,true,'kw'),entry('audio.ogg',3)]}
 const stream=createLXStream({getConfig:()=>cfg,open,enabled:true})
 const row={source:'tx',sourceId:'001',title:'Demo',artist:'Artist',duration:200,refs:{mid:'001'}}
 assert.equal(await stream.resolve(row),'https://media.example.com/win.mp3')
 assert.deepEqual(attempts,['/miss','/audio.ogg','/win.mp3'])
})

test('Node script health changes resolver order without editing the saved priority',async()=>{
 const calls=[]
 const scripts=['main','backup'].map((id,priority)=>({id,priority,name:id,profile:{sources:{tx:['128k']}},
  script:demoScript.replace('/api?', '/'+id+'?')}))
 const stream=createLXStream({enabled:true,getConfig:()=>({mode:'lx',quality:'128k',scripts}),
  open:async url=>{
   const path=new URL(url).pathname
   calls.push(path)
   return path==='/main'?mockResponse(404,{'content-type':'application/json'},'{}'):resolvedAudio('good')
  }})
 for(const id of ['1','2','3','4'])assert.equal(await stream.resolve(warmRow(id)),'https://cdn.example.com/good.mp3')
 assert.deepEqual(calls,['/main','/backup','/main','/backup','/main','/backup','/backup'])
 const [bad]=stream.diagnostics().health
 assert.equal(bad.name,'main')
 assert.equal(bad.failures,3)
 assert.ok(bad.remainingMs>0)
 assert.deepEqual(scripts.map(s=>s.id),['main','backup'])
 stream.resetHostCircuit()
 assert.deepEqual(stream.diagnostics().health,[])
 await stream.resolve(warmRow('5'))
 assert.deepEqual(calls.slice(-2),['/main','/backup'])
})

test('diagnostics cap history, omit credentials, probe audio and clear both caches',async()=>{
 const row={source:'kw',sourceId:'12345',title:'Demo',artist:'Singer',duration:200,refs:{rid:'12345'}}
 const url='https://cdn.example.org/audio.mp3?sig=hidden-value'
 const open=async address=>{
  if(address===url)return mockResponse(206,{'content-type':'audio/mpeg; extra=private'},'ID3demo')
  if(address.includes('12345'))return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url}))
  throw Error('timeout '+url)
 }
 const cfg={mode:'lx',script:demoScript,quality:'128k',providers:['kw']}
 const stream=createLXStream({getConfig:()=>cfg,open,fallbackSearch:async()=>[row,row]})
 const probe=await stream.probe('Demo')
 assert.equal(probe.ok,true)
 assert.equal(probe.matchedCount,2)
 assert.equal(probe.host,'cdn.example.org')
 assert.equal(probe.status,206)
 assert.equal(probe.ext,'mp3')
 assert.doesNotMatch(JSON.stringify(probe),/https:|hidden-value|private|[?]/)
 for(let i=0;i<55;i++)await stream.resolve({...row,title:i===54?url:'Demo'})
 await stream.resolve({...row,sourceId:'987',refs:{rid:'987'}})
 const data=stream.diagnostics()
 assert.equal(data.logs.length,50)
 assert.equal(data.logs[1].mode,'cache')
 assert.equal(data.logs[0].reason,'timeout')
 assert.doesNotMatch(JSON.stringify(data),/https:|hidden-value|[?]/)
 assert.deepEqual(data.cache,{cache:1,failCache:1})
 stream.clearCache()
 stream.resetHostCircuit()
 assert.deepEqual(stream.diagnostics().cache,{cache:0,failCache:0})
 assert.deepEqual(stream.diagnostics().circuit,[])
})

test('prewarm an exact stored alternative when the primary provider is unavailable',async()=>{
 const calls=[]
 const stream=createLXStream({
  enabled:true,mode:'redirect',getConfig:()=>({mode:'lx',script:demoScript,quality:'128k'}),
  getProfile:()=>({sources:{kw:['128k']}}),
  fallbackSearch:async()=>{calls.push('search');return []},
  open:async url=>{
   const id=new URL(url).searchParams.get('id')
   calls.push(id)
   return resolvedAudio(id)
  }
 })
 const row={source:'wy',sourceId:'9',title:'歌',artist:'甲'}
 const alt={...row,source:'kw',sourceId:'10'}
 const track={...row,alts:[{...alt,sourceId:'11',title:'歌 (Live)'},alt]}
 stream.warm(track)
 const response=await stream.stream(new Request('http://localhost/rest/stream'),track,{canRedirect:true})
 assert.equal(response.headers.get('location'),'https://cdn.example.com/10.mp3')
 assert.deepEqual(calls,['10'])
 assert.deepEqual(stream.diagnostics().logs.map(log=>log.source),['kw','kw'])
})

test('NetEase playback with a Kuwo-only profile resolves an exact match on demand',async()=>{
 const queries=[],requests=[]
 const stream=createLXStream({
  enabled:true,getConfig:()=>({mode:'lx',script:demoScript,quality:'128k'}),
  getProfile:()=>({sources:{kw:['128k']}}),
  fallbackSearch:async(q,sources)=>{
   queries.push([q,sources])
   return ['乙','甲'].map((artist,i)=>({source:'kw',sourceId:String(i+1),title:'歌',artist,refs:{rid:String(i+1)}}))
  },
  open:async url=>{
   requests.push(url)
   if(url.startsWith('https://resolver.example.com/'))return mockResponse(200,{'content-type':'application/json'},JSON.stringify({url:'https://cdn.example.com/test.mp3'}))
   return mockResponse(200,{'content-type':'audio/mpeg'},Buffer.alloc(32,0x49))
  }
 })
 assert(stream.supports('wy'))
 const row={source:'wy',sourceId:'9',title:'歌',artist:'甲',refs:{wyId:'9'}}
 const res=await stream.stream(new Request('http://localhost/rest/stream.view'),{
  ...row,alts:[{...row,source:'tx',sourceId:'10'}]
 })
 assert.deepEqual(queries,[['歌 甲',['kw']]])
 assert.equal(requests[0],'https://resolver.example.com/api?source=kw&id=2')
 assert.equal(res.headers.get('x-lx-source'),'lx-stream-fallback-kw')
 await res.arrayBuffer()
})

test('NetEase lyrics use the anonymous original LRC',async()=>{
 const extras=createLXExtras({open:async url=>{
  assert.equal(url,'https://music.163.com/api/song/lyric?id=9&lv=1&tv=-1')
  return mockResponse(200,{'content-type':'application/json'},JSON.stringify({lrc:{lyric:'[00:01.00]歌词'}}))
 }})
 const result=await extras.getLyrics('getLyrics',{source:'wy',sourceId:'9',refs:{wyId:'9'}})
 assert.equal(result.lyrics.value,'[00:01.00]歌词')
})
