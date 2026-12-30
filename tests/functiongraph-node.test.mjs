import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createLXCharts} from '../src/providers/lx-charts.mjs'
import {createLXExtras} from '../src/lx/lx-extras.mjs'
import {createLXStream} from '../src/lx/lx-stream.mjs'
import {createPanel} from '../src/settings/panel.mjs'

const json=data=>Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]),{statusCode:200})
const row={id:'lx-1',source:'kw',sourceId:'1',title:'Demo',artist:'Test',refs:{rid:'1'},duration:170}

test('Node reuses assisted charts, indexes only requested tracks and refreshes directly on a miss',async()=>{
 const requests=[],covers=[]
 const helper={async chart(id){
  requests.push(id)
  if(requests.length>1)return null
  return {id,source:'kw',updated:'2026-11-01T00:00:00.000Z',coverUrl:'https://img.kuwo.cn/all.jpg',
   tracks:[{...row,coverUrl:'https://img.kuwo.cn/one.jpg'},{...row,id:'lx-2',sourceId:'2',refs:{rid:'2'}}]}
 }}
 const charts=createLXCharts({helper,limit:1,primeCover:(track,url)=>covers.push([track.id,url]),
  open:async()=>json({musiclist:[{id:'3',name:'Direct',artist:'Test'}]})})
 const [a,b]=await Promise.all([charts.getChart('chart-kw-hot'),charts.getChart('chart-kw-hot')])
 assert.equal(a,b)
 assert.equal(a.name,'酷我热歌榜')
 assert.equal(a.tracks.length,1)
 assert.equal(charts.findTrack('lx-1'),a.tracks[0])
 assert.equal(charts.findTrack('lx-2'),null)
 assert.deepEqual(covers,[['lx-1','https://img.kuwo.cn/one.jpg']])
 assert.equal(await charts.getChart('chart-kw-hot'),a)
 assert.equal((await charts.getChart('chart-kw-hot',{force:true})).tracks[0].title,'Direct')
 assert.deepEqual(requests,['chart-kw-hot','chart-kw-hot'])
})

test('QQ charts append the missing second page once, deduplicate song IDs and tolerate a failed second page',async()=>{
 const song=mid=>({data:{songmid:mid,songname:'Track '+mid,singer:[{name:'Test'}]}})
 let failing=false
 const charts=createLXCharts({open:async url=>{
  const query=new URL(url).searchParams
  if(query.get('song_begin')==='0')return json({total_song_num:100,songlist:[song('a')]})
  if(failing||query.get('song_begin')!=='50'||query.get('song_num')!=='50')throw Error('offline')
  return json({songlist:[song('a'),song('b')]})
 }})
 assert.deepEqual((await charts.getChart('chart-tx-hot')).tracks.map(r=>r.sourceId),['a','b'])
 failing=true
 assert.deepEqual((await charts.getChart('chart-tx-new')).tracks.map(r=>r.sourceId),['a'])
})

test('Node reuses lyrics within one account and falls back to the provider when FunctionGraph misses',async()=>{
 let calls=0
 const helper={lyrics:async()=>++calls===1?'[00:01.00]demo':null}
 const extras=createLXExtras({helper,open:async()=>json({data:{lrclist:[{time:2,lineLyric:'direct'}]}})})
 assert.equal((await extras.getLyrics('getLyrics',row,'lx')).lyrics.value,'[00:01.00]demo')
 const timed=await extras.getLyrics('getLyricsBySongId',row,'lx')
 assert.deepEqual(timed.lyricsList.structuredLyrics[0].line,[{start:1000,value:'demo'}])
 assert.equal((await extras.getLyrics('getLyrics',row,'guest')).lyrics.value,'[00:02.00]direct')
 assert.equal(calls,2)
})

const script='lx.on("request",async()=>"https://cdn.example.com/local.mp3");lx.send("inited",{status:true,sources:{kw:{actions:["musicUrl"],qualitys:["320k"]},tx:{actions:["musicUrl"],qualitys:["320k"]}}})'
const profile={sources:{kw:['320k'],tx:['320k']}}
const config={mode:'lx',quality:'320k',script,profile}
const remote='https://cdn.kuwo.cn/assisted.mp3'
const createStream=(helper,getConfig=()=>config)=>createLXStream({enabled:true,helper,getConfig,getProfile:()=>getConfig().profile,
 open:async()=>{throw Error('unexpected request')}})

test('Node shares assisted prewarm and playback, ignores a rejected URL and counts only actual script attempts',async()=>{
 const requests=[]
 const stream=createStream({async resolve(track,quality,signal){
  requests.push([track.sourceId,quality,signal?.aborted])
  return {url:remote,quality:'320k'}
 }})
 stream.warm(row)
 assert.equal(await stream.resolve(row),remote)
 assert.equal(stream.diagnostics().logs[0].mode,'functiongraph')
 assert.equal(await stream.resolve(row),remote)
 assert.equal(stream.diagnostics().logs[0].mode,'cache')
 assert.deepEqual(requests,[['1','320k',false]])
 const entry={id:'active',updatedAt:null}
 assert.equal(stream.scriptStats(entry),null)
 assert.equal(await stream.resolve(row,{bypassCache:true,failedUrl:remote}),'https://cdn.example.com/local.mp3')
 assert.equal(stream.scriptStats(entry).total,1)
 assert.equal(requests.length,2)
})

test('Node never asks FunctionGraph to resolve unsupported platforms or a disabled source',async()=>{
 let cfg=config,calls=0
 const stream=createStream({resolve:async()=>{calls++;return null}},()=>cfg)
 assert.equal(await stream.resolve({...row,source:'tx',refs:{mid:'1'}}),'https://cdn.example.com/local.mp3')
 cfg={...config,profile:{sources:{tx:['320k']}}}
 assert.equal(await stream.resolve(row),null)
 assert.equal(calls,0)
 cfg=config
 assert.equal(await stream.resolve(row),'https://cdn.example.com/local.mp3')
 assert.equal(calls,1)
})

test('Node discards late FunctionGraph results when the shared playback deadline expires',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 const release=Promise.withResolvers()
 let signal
 const stream=createStream({resolve:async(track,quality,limit)=>{signal=limit;return release.promise}})
 const result=stream.resolve(row)
 t.mock.timers.tick(6500)
 release.resolve({url:remote,quality:'320k'})
 assert.equal(await result,null)
 assert.equal(signal?.aborted,true)
 const {logs,cache,health}=stream.diagnostics()
 assert.equal(logs[0].reason,'timeout')
 assert.equal(cache.cache,0)
 assert.deepEqual(health,[])
})

test('Node only exposes FunctionGraph counters in administrator diagnostics',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-functiongraph-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const stats={requests:5,hits:4,fallbacks:1,remainingMs:0}
 const panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass:'test',testing:true,helper:{stats:()=>stats,ping:async()=>'pong'}})
 panel.users.guest='test'
 const call=(action,u='lx')=>panel.handle(new Request('https://example.com/api/sources',{method:'POST',
  headers:{'Content-Type':'application/json'},body:JSON.stringify({action,u,p:'test'})}))
 assert.equal((await call('diagnostics','guest')).status,403)
 assert.equal((await call('probeFunctionGraph','guest')).status,403)
 const check=await (await call('probeFunctionGraph')).json()
 assert.deepEqual(check,{ok:true,available:true,ms:check.ms})
 assert.ok(check.ms>=0)
 assert.equal((await (await call('read','guest')).json()).functionGraph,undefined)
 for(const action of ['diagnostics','clearCache','resetCircuit']){
  assert.deepEqual((await (await call(action)).json()).functionGraph,stats)
 }
})

test('Raw lyrics keep offset tags for the FunctionGraph handler before timed rendering',async()=>{
 const extras=createLXExtras({open:async()=>json({lrc:{lyric:'[offset:200]\n[00:01.00]A&amp;B'}})})
 const song={source:'wy',sourceId:'21'}
 assert.equal(await extras.getLyricText(song),'[offset:200]\n[00:01.00]A&B')
 assert.equal((await extras.getLyrics('getLyrics',song)).lyrics.value,'[00:00.80]A&B')
})

test('managed Node loads only its own private credentials and never mixes them with environment settings',async t=>{
 const {nodeFunctionGraph}=await import('../src/server/functiongraph.mjs')
 const {writeFileSync,chmodSync}=await import('node:fs')
 const dir=mkdtempSync(join(tmpdir(),'lx-managed-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'node.fg.json')
 assert.equal(nodeFunctionGraph({},file),null)
 writeFileSync(file,JSON.stringify({LX_FG_KEY:'5'.repeat(64),LX_FG_AK:'Z'.repeat(20),LX_FG_SK:'y'.repeat(40),
  LX_FG_URN:'urn:fss:cn-east-3:'+'0'.repeat(32)+':function:default:demo:latest'}),{mode:0o600})
 assert.equal(nodeFunctionGraph({},file).stats().requests,0)
 assert.equal(nodeFunctionGraph({LX_FG_URL:'https://fg.example.org'},file),null)
 chmodSync(file,0o644)
 assert.equal(nodeFunctionGraph({},file),null)
})
