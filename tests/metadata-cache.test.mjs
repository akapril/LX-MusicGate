import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {createLXExtras} from '../src/lx/lx-extras.mjs'
import * as cloud from '../src/cloud/extras.js'
import {normalizeLrc} from '../src/shared/lyrics.js'

const row={source:'kw',sourceId:'123',title:'Fixture',artist:'Singer',duration:101}
const mockNode=(value,type='application/json')=>Object.assign(Readable.from([value]),{statusCode:200,headers:{'content-type':type}})
function mockCloud(t,fetch){
 cloud.clearCoverCache()
 t.mock.method(globalThis,'fetch',fetch)
 t.after(()=>cloud.clearCoverCache())
}

test('Node coalesces concurrent cover bytes, misses and lyrics per account',async()=>{
 let images=0,requests=0
 const extras=createLXExtras({
  open:async()=>{requests++;return mockNode('{"data":{"lrclist":[{"time":59.999,"lineLyric":"test"}]}}')},
  follow:async()=>{images++;return {res:mockNode('cover','image/jpeg')}}
 })
 extras.primeCover(row,'https://fixture.test/picture','alice')
 const covers=await Promise.all([1,2,3].map(()=>extras.getCover(row,'alice')))
 assert.deepEqual(await Promise.all(covers.map(r=>r.text())),['cover','cover','cover'])
 assert.equal(images,1)
 const [a,b]=await Promise.all(['getLyrics','getLyricsBySongId'].map(action=>extras.getLyrics(action,row,'alice')))
 assert.equal(requests,1)
 assert.equal(a.lyrics.value,'[01:00.00]test')
 assert.equal(b.lyricsList.structuredLyrics[0].line[0].start,60000)
 await extras.getLyrics('getLyrics',row,'bob')
 assert.equal(requests,2)
})

test('cover selection rejects the first unrelated hit on both platforms and caches misses',async t=>{
 const wrong=JSON.stringify({abslist:[{MUSICRID:'MUSIC_456',SONGNAME:'Fixture (Live)',ARTIST:'Singer',DURATION:101,web_albumpic_short:'120/wrong.jpg'}]})
 let opens=0,searches=0
 const extras=createLXExtras({open:async()=>{opens++;return mockNode(wrong)},follow:async()=>({res:mockNode('wrong','image/png')})})
 mockCloud(t,async()=>{searches++;return new Response(wrong)})
 for(const result of await Promise.all([1,2].map(()=>extras.getCover(row,'alice'))))assert.equal(result,null)
 assert.equal(opens,1)
 for(const result of await Promise.all([1,2].map(()=>cloud.fetchCoverUrl(row))))assert.equal(result,null)
 assert.equal(searches,1)
})

test('cloud lyrics share bounded results, cache misses briefly, clear both caches and isolate accounts',async t=>{
 let n=0
 mockCloud(t,async()=>{n++;return Response.json({data:{lrclist:[{time:59.999,lineLyric:'test'}]}})})
 const read=username=>cloud.fetchLyrics({...row,username})
 assert.deepEqual(await Promise.all([read('a'),read('a')]),['[01:00.00]test','[01:00.00]test'])
 await read('a')
 await read('b')
 assert.equal(n,2)
 cloud.clearCoverCache()
 await read('a')
 assert.equal(n,3)
})

test('lyrics normalize repeated timestamps and apply a trailing offset consistently',()=>{
 const text='[00:03.5][00:01.10]fixture\n[offset:100]'
 assert.equal(normalizeLrc(text),'[00:01.00]fixture\n[00:03.40]fixture')
 const s=cloud.parseStructured(text,'Singer','Fixture').lyricsList.structuredLyrics[0]
 assert.equal(s.offset,100)
 assert.deepEqual(s.line,[{start:1100,value:'fixture'},{start:3500,value:'fixture'}])
})

test('Cloud retains validated, bounded cover bytes per account, one response per reader',async t=>{
 let calls=0
 mockCloud(t,async url=>{
  calls++
  return url.endsWith('error')?new Response('html',{headers:{'content-type':'text/html'}}):
   new Response('fixture',{headers:{'content-type':'image/png'}})
 })
 const get=(user,suffix='image')=>cloud.fetchCoverImage('https://example.org/'+suffix,user,()=>true)
 const covers=await Promise.all([get('a'),get('a'),get('a')])
 assert.deepEqual(await Promise.all(covers.map(x=>x.text())),['fixture','fixture','fixture'])
 await get('a')
 assert.equal(calls,1)
 await get('b')
 assert.equal(calls,2)
 assert.equal(await get('a','error'),null)
 assert.equal(await get('a','error'),null)
 assert.equal(calls,3)
})

test('cloud title-based lyrics never select a different recording or an unrelated artist',async t=>{
 const store=await import('../src/cloud/track-store.js')
 store.clearTrackCache()
 t.after(store.clearTrackCache)
 mockCloud(t,async()=>Response.json({}))
 await store.rememberTracks([{...row,id:'lx-variant',title:'Fixture (Live)'},{...row,id:'lx-other',artist:'Another Artist'}],null)
 assert.equal(await store.findTrackByMeta('Singer','Fixture','a'),null)
 assert.equal((await store.findTrackByMeta('Singer','Fixture (Live)','a'))?.id,'lx-variant')
})

test('miss expires quickly and a delayed lookup cannot undo a cache clear',async t=>{
 const {metadataCache}=await import('../src/shared/metadata-cache.js')
 let now=0
 t.mock.method(Date,'now',()=>now)
 const cache=metadataCache({bytes:8})
 const missing=await cache.load('m',async()=>null)
 assert.equal(missing,null)
 assert.equal(await cache.load('m',async()=>1),null)
 now+=15001
 assert.equal(await cache.load('m',async()=>1),1)
 const old=Promise.withResolvers()
 const pending=cache.load('pending',()=>old.promise)
 cache.clear()
 cache.put('pending','new')
 old.resolve('old')
 assert.equal(await pending,'old')
 assert.equal(cache.get('pending'),'new')
 cache.put('cover',{data:new Uint8Array(4)})
 assert.equal(cache.get('pending'),undefined)
})

test('Cloud rejects oversized covers and checks redirect targets before fetching them',async t=>{
 let requests=0
 mockCloud(t,async url=>{
  requests++
  if(url.endsWith('/redirect'))return Response.redirect('https://blocked.test/cover')
  return new Response(new Uint8Array(4*1024*1024+1),{headers:{'content-type':'image/png'}})
 })
 for(const name of ['redirect','huge'])assert.equal(await cloud.fetchCoverImage('https://example.org/'+name,'user',
  url=>new URL(url).hostname==='example.org'),null)
 assert.equal(requests,2)
})
