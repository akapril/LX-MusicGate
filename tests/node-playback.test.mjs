import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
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
