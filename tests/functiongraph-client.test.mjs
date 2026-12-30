import test from 'node:test'
import assert from 'node:assert/strict'
import {createFunctionGraph} from '../src/shared/functiongraph.js'
import {createProviderSearch} from '../src/providers/provider-search.mjs'
import {createHandler} from '../src/functiongraph/handler.mjs'

const env={LX_FG_URL:'https://fg.example.com/music',LX_FG_KEY:'5a'.repeat(32)}
const answer=data=>Response.json({v:1,data})
const raw={abslist:[{MUSICRID:'MUSIC_55',SONGNAME:'测试',ARTIST:'测试者',DURATION:'120'}]}
const row={source:'kw',sourceId:'55',title:'私有标题',username:'alice',duration:120,refs:{rid:'55',secret:'private'},script:'private'}

test('disabled, unsafe or incomplete endpoints never receive queries',()=>{
 for(const url of ['','http://example.org/','https://127.1/','https://169.254.169.254','https://[::1]/','https://example.local/',
  'https://user:pw@example.com/','https://example.org?p=private','https://example.org/#x','https://host:4000/']){
  assert.equal(createFunctionGraph({...env,LX_FG_URL:url}),null,url)
 }
 assert.equal(createFunctionGraph({LX_FG_URL:env.LX_FG_URL}),null)
 assert.equal(createFunctionGraph({...env,LX_FG_KEY:'short'}),null)
})

test('a signed search reaches the real handler, preserves provider parsing, cache and privacy gates',async()=>{
 const call=createHandler({fetchImpl:async()=>Response.json(raw)})
 const requests=[]
 const helper=createFunctionGraph(env,async(url,init)=>{
  requests.push([url,init.method,init.redirect,JSON.parse(init.body),new Headers(init.headers)])
  const res=await call({httpMethod:init.method,headers:init.headers,body:Buffer.from(init.body).toString('base64'),isBase64Encoded:true},
   {getUserData:k=>env[k]})
  return new Response(res.body,{status:res.statusCode,headers:res.headers})
 })
 const search=createProviderSearch({helper,fetchImpl:async()=>Response.json({abslist:[]})})
 const results=await Promise.all([search('  公开  ',['kw']),search('公开',['kw'])])
 assert.deepEqual(results.map(list=>list[0]?.refs),[{rid:'55'},{rid:'55'}])
 assert.equal((await search('公开',['kw']))[0].title,'测试')
 assert.deepEqual(await search('cookie:private',['kw']),[])
 assert.equal(requests.length,1)
 const [url,method,redirect,body,headers]=requests[0]
 assert.deepEqual([url,method,redirect,body],[env.LX_FG_URL,'POST','manual',{v:1,op:'search',source:'kw',q:'公开'}])
 assert.doesNotMatch(JSON.stringify([...headers]),/5a5a5a5a5a|cookie|authorization/i)
 assert.equal(helper.stats().hits,1)
})

test('failed, malformed and slow lookups use the original search within its remaining budget',async()=>{
 for(const bad of [
  ()=>new Response(null,{status:302,headers:{Location:'https://other.example/'}}),
  ()=>answer('{"abslist":[]}'),()=>answer('<html>failed</html>'),()=>Response.json({v:2,data:JSON.stringify(raw)}),
  ()=>new Response('x'.repeat(800000),{headers:{'Content-Type':'application/json'}}),
  ()=>new Promise(()=>{})
 ]){
  const helper=createFunctionGraph(env,bad)
  const search=createProviderSearch({helper,timeoutMs:120,fetchImpl:async()=>Response.json(raw)})
  assert.equal((await search('测试',['kw']))[0]?.sourceId,'55')
  assert.equal(helper.stats().fallbacks,1)
 }
})

test('only a public song identifier and duration can leave the server, including Kugou hashes',async()=>{
 const calls=[]
 const helper=createFunctionGraph(env,async(url,{body})=>{
  calls.push(JSON.parse(body))
  return answer('[offset:100]\n[00:01.00]测试')
 })
 assert.match(await helper.lyrics(row),/offset:100/)
 assert.match(await helper.lyrics({...row,source:'kg',refs:{hash:'a'.repeat(32)}}),/测试/)
 assert.equal(await helper.lyrics({...row,source:'unknown'}),null)
 assert.equal(await helper.resolve({...row,source:'tx'},'auto'),null)
 assert.deepEqual(calls,[
  {v:1,op:'lyrics',source:'kw',id:'55',duration:120},
  {v:1,op:'lyrics',source:'kg',id:'a'.repeat(32),duration:120}
 ])
})

test('track IDs and refs are rebuilt locally and malformed or off-platform results do not enter caches',async()=>{
 const chart={id:'chart-kw-hot',source:'kw',updated:'2026-10-23T23:00:00.000Z',tracks:[
  {...row,id:'lx-private',artist:'测试者',coverUrl:'https://127.0.0.1/p',refs:{rid:'7',_pool:'private'}}]}
 let next=chart
 const helper=createFunctionGraph(env,async()=>answer(next))
 const hit=await helper.chart(chart.id)
 assert.match(hit.tracks[0].id,/^lx-[0-9a-f]{32}$/)
 assert.deepEqual(hit.tracks[0].refs,{rid:'55'})
 assert.doesNotMatch(JSON.stringify(hit),/private|127\.0|alice/)
 next={...chart,source:'tx'}
 assert.equal(await helper.chart(chart.id),null)
 next={url:'https://example.com/private',quality:'128k'}
 assert.equal(await helper.resolve(row,'128k'),null)
 next={url:'https://cdn.kuwo.cn/55.mp3',quality:'320k'}
 assert.deepEqual(await helper.resolve(row,'320k'),next)
 assert.equal(await helper.resolve(row,'flac'),null)
})

test('caller cancellation stops pending work, repeated failures back off and recover without leaking configuration',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1800000000000})
 let calls=0,stopped
 const helper=createFunctionGraph(env,async(url,{signal})=>{
  calls++
  if(calls===1){stopped=signal;return new Promise(()=>{})}
  if(calls<=4)return new Response(null,{status:503})
  return answer('pong')
 })
 const ctl=new AbortController()
 const attempt=helper.resolve(row,'auto',ctl.signal)
 ctl.abort()
 assert.equal(await attempt,null)
 assert.equal(stopped.aborted,true)
 for(let i=0;i<5;i++)assert.equal(await helper.ping(),null)
 assert.equal(calls,4)
 assert.ok(helper.stats().remainingMs>0)
 assert.doesNotMatch(JSON.stringify(helper.stats()),/example|5a5a|alice|private/)
 t.mock.timers.tick(31000)
 assert.equal(await helper.ping(),'pong')
 assert.equal(helper.stats().remainingMs,0)
})
