import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {createLXStream} from '../src/lx/lx-stream.mjs'

const kw={source:'kw',sourceId:'1',title:'Song',artist:'Test',duration:180}
const tx={...kw,source:'tx',sourceId:'2'}
const request=(options={})=>new Request('https://gateway.example.org/rest/stream.view',options)
const reply=(statusCode=200)=>Object.assign(Readable.from([Buffer.from('ID3')]),{
 statusCode,headers:{'content-type':'audio/mpeg'}
})
const profile={sources:{kw:['128k'],tx:['128k']}}
const script=`lx.on("request",async({source})=>"https://cdn.example.org/"+source+".mp3")
 lx.send("inited",{status:true,sources:{tx:{actions:["musicUrl"],qualitys:["128k"]}}})`
async function fixture(t,primary,open,search,helper){
 t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
 const backup=primary===kw?tx:kw
 const opened=[],queries=[]
 const player=createLXStream({enabled:true,getProfile:()=>profile,getConfig:()=>({mode:'lx',quality:'128k',script}),
  helper:helper||{resolve:async()=>({url:'https://cdn.example.org/kw.mp3',quality:'128k'})},
  open:async(target,{signal})=>{
   const source=new URL(target).pathname.slice(1,3)
   opened.push({source,signal})
   return open(source,signal)
  },
  fallbackSearch:async(q,sources)=>{
   queries.push({q,sources})
   return search?search():[{...backup,title:'Song (Live)'},backup]
  }})
 // Isolate scheduling and first-byte latency from worker startup time.
 if(!helper)await player.resolve(kw)
 await player.resolve(tx)
 return {player,opened,queries,backup}
}

for(const [primary,window] of [[kw,250],[tx,180]])test(primary.source+' starts a single early search while the primary audio stalls',async t=>{
 const {player,opened,queries,backup}=await fixture(t,primary,source=>source===primary.source?new Promise(()=>{}):reply())
 const pending=player.stream(request(),primary)
 await nextTurn()
 t.mock.timers.tick(75)
 await nextTurn()
 assert.equal(queries.length,0)
 t.mock.timers.tick(window-75)
 await nextTurn()
 assert.deepEqual(queries,[{q:'Song Test',sources:[backup.source]}])
 assert.deepEqual(opened.map(x=>x.source),[primary.source,backup.source])
 assert.equal(opened[0].signal.aborted,true)
 const result=await pending
 assert.equal(result.headers.get('x-lx-source'),'lx-stream-fallback-'+backup.source)
 assert.equal(await result.text(),'ID3')
})

test('a stored alternate can win before a search would start and never queries the catalog',async t=>{
 const {player,opened,queries}=await fixture(t,kw,source=>source==='kw'?new Promise(()=>{}):reply())
 const pending=player.stream(request(),{...kw,alts:[tx]})
 await nextTurn()
 t.mock.timers.tick(125)
 await nextTurn()
 assert.equal(opened.length,2)
 assert.equal(await (await pending).text(),'ID3')
 assert.deepEqual(queries,[])
})

test('a rate-limited backup leaves the primary alive without retries or another search',async t=>{
 const release=Promise.withResolvers()
 const {player,opened,queries}=await fixture(t,kw,source=>source==='kw'?release.promise:reply(429))
 const pending=player.stream(request(),kw)
 await nextTurn()
 t.mock.timers.tick(1000)
 await nextTurn()
 assert.equal(opened[0].signal.aborted,false)
 release.resolve(reply())
 assert.equal((await pending).headers.get('x-lx-source'),'lx-stream')
 assert.deepEqual(opened.map(x=>x.source),['kw','tx'])
 assert.equal(queries.length,1)
 assert.equal(player.diagnostics().playback.retries,0)
})

test('a late catalog match cannot open after cancellation or extend the shared startup deadline',async t=>{
 const release=Promise.withResolvers()
 const {player,opened,queries}=await fixture(t,kw,()=>new Promise(()=>{}),()=>release.promise)
 const controller=new AbortController()
 const cancelled=player.stream(request({signal:controller.signal}),kw)
 const stalled=player.stream(request(),kw)
 await nextTurn()
 t.mock.timers.tick(1000)
 await nextTurn()
 assert.ok(queries.length)
 controller.abort()
 assert.equal((await cancelled).status,499)
 t.mock.timers.tick(7000)
 assert.equal(await stalled,null)
 release.resolve([tx])
 await nextTurn()
 assert.deepEqual(opened.map(x=>x.source),['kw','kw'])
 assert.ok(opened.every(x=>x.signal.aborted))
})

test('HEAD and seek requests do not speculatively search other platforms',async t=>{
 const release=Promise.withResolvers()
 const {player,queries}=await fixture(t,kw,()=>release.promise.then(()=>reply()))
 const pending=[{method:'HEAD'},{headers:{range:'bytes=7-'}},{headers:{'if-range':'"etag"'}}]
  .map(options=>player.stream(request(options),kw))
 await nextTurn()
 t.mock.timers.tick(1000)
 await nextTurn()
 release.resolve()
 await Promise.all(pending)
 assert.deepEqual(queries,[])
})

test('a rejected alternate lookup does not interrupt primary playback',async t=>{
 const release=Promise.withResolvers()
 const {player,opened,queries}=await fixture(t,tx,()=>release.promise,null,{
  resolve:async()=>{throw Error('offline')}
 })
 const pending=player.stream(request(),tx)
 await nextTurn()
 t.mock.timers.tick(1000)
 await nextTurn()
 release.resolve(reply())
 assert.equal(await (await pending).text(),'ID3')
 assert.equal(queries.length,1)
 assert.deepEqual(opened.map(x=>x.source),['tx'])
})

test('only a winning fresh fallback is reported, and persistence cannot break audio',async t=>{
 const {player}=await fixture(t,kw,s=>s==='kw'?new Promise(()=>{}):reply())
 const wins=[]
 const onFallback=alt=>{wins.push(alt.sourceId);throw Error('disk full')}
 const pending=player.stream(request(),kw,{onFallback})
 await nextTurn()
 t.mock.timers.tick(230)
 await nextTurn()
 assert.equal(await (await pending).text(),'ID3')
 assert.deepEqual(wins,['2'])
 const known=player.stream(request(),{...kw,alts:[tx]},{onFallback})
 await nextTurn()
 t.mock.timers.tick(110)
 await nextTurn()
 assert.equal(await (await known).text(),'ID3')
 assert.deepEqual(wins,['2'])
})
