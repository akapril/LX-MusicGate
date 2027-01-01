import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {createLXStream} from '../src/lx/lx-stream.mjs'

const url='https://audio.kuwo.cn/track.mp3?token=fixture'
const row={source:'kw',sourceId:'71',title:'Song',artist:'Artist',duration:210,refs:{rid:'71'}}
const req=(headers={},method='GET',signal)=>new Request('https://gateway.example.org/rest/stream.view?u=demo',{headers,method,signal})
const reply=(code=200,headers={},body='ID3')=>Object.assign(
 Readable.from([Buffer.from(body)]),{statusCode:code,headers:{'content-type':'audio/mpeg',...headers}})
const profile={sources:{kw:['128k'],tx:['128k']}}
const cfg={mode:'lx',quality:'128k',profile,script:'// unused helper fixture'}
const stream=(options={})=>createLXStream({
 enabled:true,getConfig:()=>cfg,getProfile:()=>profile,helper:{resolve:async()=>({url,quality:'128k'})},...options})
const direct={canRedirect:true}

test('Node auto sends an HTTPS CDN link on compatible starts without opening audio',async()=>{
 let opens=0,saved
 const player=stream({mode:'auto',persist:v=>saved=v,open:async()=>{opens++;return reply()}})
 assert.equal(player.state().lxStreamMode,'auto')
 for(const headers of [{},{range:'bytes=0-'}]){
  const r=await player.stream(req(headers),row,direct)
  assert.equal(r.status,302)
  assert.equal(r.headers.get('location'),url)
  assert.equal(r.headers.get('referrer-policy'),'no-referrer')
 }
 assert.equal(opens,0)
 assert.equal(player.set(true,'proxy').lxStreamMode,'proxy')
 assert.equal((await player.stream(req(),row,direct)).status,200)
 assert.equal(player.set(true,'auto').lxStreamMode,'auto')
 assert.deepEqual(saved,{enabled:true,mode:'auto'})
})

test('auto keeps Apple clients, partial reads, POST, downloads, HEAD and untrusted links on the proxy',async()=>{
 let target=url
 const player=stream({mode:'auto',transcodeOgg:false,open:async()=>reply(),
  helper:{resolve:async()=>({url:target,quality:'128k'})}})
 for(const r of [
  req({'user-agent':'AVFoundation/1.0'}),req({'user-agent':'Music/4 CFNetwork/1485 Darwin/23.1'}),
  req({'user-agent':'iPhone'}),req({range:'bytes=0-1'}),req({range:'bytes=15-'}),req({},'HEAD'),req({},'POST')
 ])assert.notEqual((await player.stream(r,row,direct))?.status,302)
 assert.equal((await player.stream(req(),row)).status,200)
 for(target of ['https://kuwo.cn.evil.org/track.mp3','https://other.example.com/media','https://audio.kuwo.cn:444/file',
     'http://audio.kuwo.cn/song.mp3','https://audio.kuwo.cn/track.ogg','https://audio.kuwo.cn/track.opus']){
  player.clearCache()
  assert.equal((await player.stream(req(),row,direct))?.status,200,target)
 }
})

test('redirect mode does not hand local or credential-bearing targets to players',async()=>{
 const local=stream({mode:'redirect',helper:{resolve:async()=>({url:'https://nas.local./a'})},open:async()=>{throw Error('unreachable')}})
 assert.equal(await local.stream(req(),row,direct),null)
 for(const target of ['https://127.0.0.1/file','https://100.64.0.1/a','https://[::1]/','https://device.tailnet.ts.net/a','https://user:key@cdn.kuwo.cn/a']){
  const player=stream({mode:'redirect',helper:{resolve:async()=>({url:target,quality:'128k'})},open:async()=>{throw Error('unreachable')}})
  assert.equal(await player.stream(req(),row,direct),null)
 }
})

test('a failed mode write keeps the last saved enabled state, mode and cache',async()=>{
 const player=stream({mode:'auto',persist:()=>{throw Error('disk full')}})
 await player.resolve(row)
 assert.throws(()=>player.set(false,'proxy'),/disk full/)
 assert.equal(player.mode,'auto')
 assert.equal(player.enabled,true)
 assert.equal(player.diagnostics().cache.cache,1)
 assert.equal((await player.stream(req(),row,direct)).status,302)
})

const other={...row,source:'tx',sourceId:'99',refs:{mid:'99'}}
const lookup=(id,priority=0,qualitys=['128k'])=>({
 id,priority,profile:{sources:{tx:qualitys}},
 script:`lx.on("request",({info})=>new Promise((ok,fail)=>{
  lx.request("https://resolve.example.org/${id}?q="+info.type,{},(e,r,b)=>e||!b?.url?fail(Error("miss")):ok(b.url))
 }))
 lx.send("inited",{status:true,sources:{tx:{actions:["musicUrl"],qualitys:${JSON.stringify(qualitys)}}}})`
})
const media=id=>'https://cdn.example.org/'+id+'.mp3'
const resolved=id=>reply(200,{'content-type':'application/json'},JSON.stringify(id?{url:media(id)}:{}))
const scripted=(scripts,open,quality='128k')=>createLXStream({
 enabled:true,getConfig:()=>({mode:'lx',quality,scripts}),open
})

test('a stalled first script leaves time for the next script and is counted once',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const started=Promise.withResolvers()
 const scripts=[lookup('slow'),lookup('backup',1)]
 const player=scripted(scripts,async(target,{signal})=>{
  if(new URL(target).pathname==='/backup')return resolved('ok')
  started.resolve(signal)
  return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
 })
 const pending=player.resolve(other)
 const signal=await started.promise
 t.mock.timers.tick(3000)
 await nextTurn()
 const stopped=signal.aborted
 if(!stopped)t.mock.timers.tick(3500)
 assert.equal(await pending,media('ok'))
 assert.ok(stopped)
 assert.equal(player.scriptStats(scripts[0]).total,1)
 assert.equal(player.scriptStats(scripts[0]).lastFailure,'timeout')
})

test('after CDN rejection the refresh prefers a different enabled script without changing priorities',async()=>{
 const scripts=[lookup('bad'),lookup('good',1)],calls=[]
 const player=scripted(scripts,async target=>{
  const {pathname,hostname}=new URL(target)
  calls.push(pathname)
  if(hostname==='resolve.example.org')return resolved(pathname.slice(1))
  return pathname==='/bad.mp3'?reply(403):reply()
 })
 assert.equal(await player.resolve(other),media('bad'))
 const res=await player.stream(req(),other)
 assert.equal(await res.text(),'ID3')
 assert.deepEqual(calls,['/bad','/bad.mp3','/good','/good.mp3'])
 assert.deepEqual(scripts.map(s=>s.id),['bad','good'])
 assert.equal(await player.resolve(other),media('good'))
})

test('automatic quality still tries a playable middle bitrate after both edge choices fail',async()=>{
 const attempts=[]
 const player=scripted([lookup('three',0,['flac','320k','128k'])],async target=>{
  const q=new URL(target).searchParams.get('q')
  attempts.push(q)
  return resolved(q==='320k'&&q)
 },'auto')
 assert.equal(await player.resolve(other),media('320k'))
 assert.deepEqual(attempts,['flac','128k','320k'])
})

function pair(open){
 return stream({getConfig:()=>({...cfg,script:lookup('matched').script}),
  open:(target,opts)=>new URL(target).hostname==='resolve.example.org'?resolved('backup'):open(target,opts)})
}

test('a stored match can rescue a stalled Kuwo start and cancels only the losing audio connection',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
 const started=Promise.withResolvers()
 let backup
 const player=pair(async(target,{signal})=>{
  if(target===url){
   started.resolve(signal)
   return new Promise(()=>{})
  }
  backup=signal
  return reply()
 })
 assert.equal(await player.resolve(other),media('backup'))
 const pending=player.stream(req(),{...row,alts:[other]})
 const primary=await started.promise
 t.mock.timers.tick(500)
 await nextTurn()
 const early=primary.aborted
 t.mock.timers.tick(8000)
 const res=await pending
 assert.equal(early,true)
 assert.equal(backup.aborted,false)
 assert.equal(res.headers.get('x-lx-source'),'lx-stream-fallback-tx')
 assert.equal(await res.text(),'ID3')
})

test('a slower matched alternate stops when the primary wins, without cancelling the winner',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const release=Promise.withResolvers(),started=Promise.withResolvers()
 let primary
 const player=pair(async(target,{signal})=>{
  if(target===url){started.resolve(signal);return new Promise(()=>{})}
  primary=signal
  await release.promise
  return reply()
 })
 await player.resolve(other)
 const pending=player.stream(req(),{...other,alts:[row]})
 t.mock.timers.tick(1)
 const alternate=await started.promise
 release.resolve()
 const res=await pending
 assert.equal(alternate.aborted,true)
 assert.equal(primary.aborted,false)
 assert.equal(await res.text(),'ID3')
})

test('a seek does not race byte offsets across different providers',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const release=Promise.withResolvers(),calls=[]
 const player=pair(async target=>{
  calls.push(target)
  if(target!==url)await release.promise
  return reply(206,{'content-range':'bytes 3-5/6'})
 })
 await player.resolve(other)
 const pending=player.stream(req({range:'bytes=3-'}),{...other,alts:[row]})
 t.mock.timers.tick(500)
 await nextTurn()
 release.resolve()
 const res=await pending
 assert.deepEqual(calls,[media('backup')])
 assert.equal(res.status,206)
 assert.equal(await res.text(),'ID3')
})

test('two scripts share one bounded race, keeping the selected quality and cancelling the loser',{timeout:5000},async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const first=Promise.withResolvers(),second=Promise.withResolvers(),release=Promise.withResolvers()
 const scripts=[lookup('first',0,['320k','128k']),{...lookup('off',1),enabled:false},
  lookup('low',2),lookup('second',3,['320k','128k']),lookup('third',4,['320k'])]
 const calls=[]
 const player=scripted(scripts,async(target,{signal})=>{
  const {pathname,search}=new URL(target)
  calls.push(pathname+search)
  if(pathname==='/first'){
   first.resolve(signal)
   return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  }
  second.resolve()
  await release.promise
  return resolved('ok')
 },'320k')
 const pending=Promise.all([player.resolve(other),player.resolve(other)])
 const signal=await first.promise
 t.mock.timers.tick(500)
 await second.promise
 t.mock.timers.tick(500)
 await nextTurn()
 const concurrent=!signal.aborted
 release.resolve()
 assert.deepEqual(await pending,[media('ok'),media('ok')])
 assert.equal(concurrent,true)
 assert.equal(signal.aborted,true)
 assert.deepEqual(calls,['/first?q=320k','/second?q=320k'])
 assert.equal(player.scriptStats(scripts[0]),null)
 assert.equal(player.scriptStats(scripts[3]).total,1)
 assert.equal(await player.resolve(other),media('ok'))
})

test('a stalled Kuwo start can search for a matched alternative within the startup budget',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:100000})
 const started=Promise.withResolvers(),calls=[]
 const player=stream({getConfig:()=>({...cfg,script:lookup('alternate').script}),
  fallbackSearch:async()=>{calls.push('search');return [{...other,title:'Song (Live)'},other]},
  open:async(target,{signal})=>{
   if(target===url){started.resolve(signal);return new Promise(()=>{})}
   return new URL(target).hostname==='resolve.example.org'?resolved('backup'):reply()
  }})
 await player.resolve(other)
 const pending=player.stream(req(),row)
 const primary=await started.promise
 t.mock.timers.tick(900)
 await nextTurn()
 const stopped=primary.aborted
 t.mock.timers.tick(8000)
 const res=await pending
 assert.equal(stopped,true)
 assert.deepEqual(calls,['search'])
 assert.equal(res.headers.get('x-lx-source'),'lx-stream-fallback-tx')
 assert.equal(await res.text(),'ID3')
})

test('a missed next-track lookup warms only a verified stored alternative without searching or opening audio',{timeout:5000},async()=>{
 const calls=[],ready=Promise.withResolvers()
 const player=stream({getConfig:()=>({...cfg,script:lookup('miss').script}),
  helper:{resolve:async track=>{calls.push(track.sourceId);ready.resolve();return {url,quality:'128k'}}},
  fallbackSearch:async()=>{calls.push('search');return []},
  open:async target=>{calls.push(new URL(target).pathname);return resolved(null)}})
 player.warm({...other,alts:[{...row,title:'Song (Live)',sourceId:'22'},row]})
 await ready.promise
 assert.equal(await player.resolve(row),url)
 assert.deepEqual(calls,['/miss','71'])
 assert.deepEqual(player.diagnostics().cache,{cache:1,failCache:0})
})

test('automatic prewarm falls back after a stalled high bitrate without parallel workers',{timeout:5000},async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const started=Promise.withResolvers(),calls=[]
 let primary
 const player=scripted([lookup('auto',0,['flac','128k'])],async(target,{signal})=>{
  const q=new URL(target).searchParams.get('q')
  calls.push(q)
  if(q==='flac'){
   primary=signal
   started.resolve()
   return new Promise(()=>{})
  }
  assert.equal(primary.aborted,true)
  return resolved('fallback')
 },'auto')
 player.warm(other)
 await started.promise
 const joined=player.resolve(other)
 t.mock.timers.tick(1800)
 assert.equal(await joined,media('fallback'))
 assert.deepEqual(calls,['flac','128k'])
})

test('queue prefetch limits concurrency, replaces stale work and drops pending jobs on reset',{timeout:5000},async()=>{
 const calls=[],gate=Promise.withResolvers(),done=Promise.withResolvers()
 let active=0,peak=0
 const player=stream({helper:{resolve:async song=>{
  calls.push(song.sourceId)
  peak=Math.max(peak,++active)
  await gate.promise
  active--
  if(song.sourceId==='10')done.resolve()
  return {url,quality:'128k'}
 }}})
 const songs=n=>Array.from({length:6},(_,i)=>({...row,sourceId:String(n+i)}))
 player.warmNext(songs(1),'alice')
 assert.deepEqual(calls,['1','2','3'])
 player.warmNext(songs(6),'alice')
 gate.resolve()
 await done.promise
 await nextTurn()
 assert.equal(peak,3)
 assert.deepEqual(calls,['1','2','3','6','7','8','9','10'])
 assert.equal(player.diagnostics().cache.cache,8)
 calls.length=0
 player.warmNext(songs(20),'bob')
 player.reset()
 await nextTurn()
 assert.deepEqual(calls,['20','21','22'])
 assert.equal(player.diagnostics().cache.cache,0)
})

test('queue prefetch prepares a verified backup even when primary succeeds, without opening audio',{timeout:5000},async()=>{
 const calls=[],done=Promise.withResolvers()
 const player=stream({getConfig:()=>({...cfg,script:lookup('alt').script}),
  helper:{resolve:async t=>{calls.push(t.sourceId);return {url,quality:'128k'}}},
  open:async target=>{calls.push(new URL(target).pathname);done.resolve();return resolved('alt')},
  fallbackSearch:async()=>{calls.push('search');return []}})
 player.warmNext([{...row,alts:[{...other,title:'Song (Live)'},other]}],'alice')
 await done.promise
 assert.equal(await player.resolve(other),media('alt'))
 assert.equal(await player.resolve(row),url)
 assert.deepEqual(calls,['71','/alt'])
 assert.deepEqual(player.diagnostics().cache,{cache:2,failCache:0})
})

test('queued lookups rotate accounts, expire and ignore duplicate starts',{timeout:5000},async t=>{
 t.mock.timers.enable({apis:['Date'],now:1000})
 const gate=Promise.withResolvers(),calls=[]
 const player=stream({helper:{resolve:async song=>{
  calls.push(song.sourceId)
  await gate.promise
  return {url,quality:'128k'}
 }}})
 const songs=n=>Array.from({length:5},(_,i)=>({...row,sourceId:String(n+i)}))
 player.warmNext(songs(1),'a')
 player.warmNext(songs(1),'a')
 player.warmNext(songs(6),'b')
 t.mock.timers.tick(16000)
 player.warmNext(songs(11),'c')
 player.warmNext(songs(16),'d')
 gate.resolve()
 await nextTurn()
 assert.deepEqual(calls.slice(0,5),['1','2','3','11','16'])
 assert.equal(new Set(calls).size,13)
 assert.equal(calls.length,13)
})
