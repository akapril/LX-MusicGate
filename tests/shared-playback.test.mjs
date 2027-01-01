import assert from 'node:assert/strict'
import test from 'node:test'
import {matchesTrackMetadata,matchesFallbackTrack} from '../src/shared/track-match.js'
import {normalizeLrc} from '../src/shared/lyrics.js'
import {toDirectHttpsUrl} from '../src/shared/playback-url.js'
import {createSourceHealth} from '../src/shared/source-health.js'

test('source health demotes only failing scripts without changing manual priority or disabling the last option',()=>{
 const h=createSourceHealth({now:()=>0})
 const [a,b,c,d]=['a','b','c','d'].map(id=>({id,updatedAt:'v1'}))
 const entries=Object.freeze([a,b,c,d])
 for(const item of [a,c,a,c])h.record('kw',item,false)
 assert.deepEqual(h.order('kw',entries),[a,b,c,d])
 for(const item of [c,a])h.record('kw',item,false)
 assert.deepEqual(h.order('kw',entries),[b,d,a,c])
 assert.deepEqual(h.order('kw',[c]),[c])
 assert.deepEqual(h.order('kw',[c,a]),[c,a])
 assert.deepEqual(h.order('tx',entries),[a,b,c,d])
 const edited={...a,updatedAt:'v2'}
 assert.deepEqual(h.order('kw',[edited,b]),[edited,b])
 h.record('kw',a,true)
 assert.deepEqual(h.order('kw',entries),[a,b,d,c])
 h.reset()
 assert.deepEqual(h.order('kw',entries),[a,b,c,d])
 assert.deepEqual(h.snapshot(),[])
})

test('a rolling minute of consecutive failures triggers a fixed cooldown and then restores priority',()=>{
 let time=0
 const h=createSourceHealth({now:()=>time})
 const a={id:'active'},b={id:'backup'}
 h.record('kg',a,false)
 h.record('kg',a,false)
 h.record('kg',a,true)
 assert.deepEqual(h.snapshot(),[])
 for(time of [0,59000,60000])h.record('kg',a,false)
 assert.deepEqual(h.snapshot(),[{source:'kg',scriptId:'active',failures:2,remainingMs:0}])
 time=61000
 h.record('kg',a,false)
 assert.deepEqual(h.snapshot(),[{source:'kg',scriptId:'active',failures:3,remainingMs:60000}])
 time=120999
 h.record('kg',a,false)
 assert.deepEqual(h.order('kg',[a,b]),[b,a])
 assert.equal(h.snapshot()[0].remainingMs,1)
 time=121000
 assert.deepEqual(h.order('kg',[a,b]),[a,b])
 assert.deepEqual(h.snapshot(),[])
 h.record('kg',a,false)
 time+=60000
 assert.deepEqual(h.snapshot(),[])
})

test('health diagnostics are bounded and never retain script details or malformed identifiers',()=>{
 const h=createSourceHealth({now:()=>1})
 const entry={id:'active',name:'private',script:'https://example.org/?token=secret',updatedAt:'2026-12-29'}
 h.record('custom_1',entry,false)
 h.record('https://example.org',entry,false)
 h.record('kw',{...entry,id:entry.script},false)
 assert.deepEqual(h.snapshot(),[{source:'custom_1',scriptId:'active',failures:1,remainingMs:0}])
 assert.equal(h.snapshot([{...entry,name:'示例'}])[0].name,'示例')
 assert.doesNotMatch(JSON.stringify(h.snapshot([{...entry,name:entry.script}])),/token|example|secret/)
 assert.deepEqual(h.snapshot([{...entry,updatedAt:'new'}]),[])
 for(let i=0;i<300;i++)h.record('kw',{id:'script-'+i},false)
 const rows=h.snapshot()
 assert.ok(rows.length<=256)
 assert.equal(rows.at(-1).scriptId,'script-299')
 assert.ok(!rows.some(r=>r.scriptId==='active'))
})

const track={source:'kw',title:'测试 A（备注）',artist:'甲组',duration:120}
const other={source:'tx',title:'测试-Ａ',artist:'甲组、乙组',duration:125}

test('track matching tolerates title annotations, artist credits and five seconds of drift',()=>{
 assert.equal(matchesTrackMetadata(track,other),true)
 assert.equal(matchesTrackMetadata(track,{...other,duration:126}),false)
 assert.equal(matchesTrackMetadata(track,{...other,duration:0}),true)
 assert.equal(matchesTrackMetadata(track,{...other,artist:'丙组'}),false)
 assert.equal(matchesTrackMetadata(track,{...other,title:'测试 B'}),false)
 assert.equal(matchesTrackMetadata(track,{...other,title:'测试 A (Alive)'}),true)
 assert.equal(matchesTrackMetadata({title:''},{title:''}),false)
})

test('matching uses complete artist credits, not substrings of names',()=>{
 for(const artist of ['甲组长','小甲组','乙组、甲组长']){
  assert.equal(matchesFallbackTrack(track,{...other,artist}),false,artist)
  assert.equal(matchesFallbackTrack({...other,artist},track),false,artist)
 }
 for(const artist of ['乙组 & 甲组','甲组/乙组','甲组，乙组','乙组 feat. 甲组']){
  assert.equal(matchesFallbackTrack(track,{...other,artist}),true,artist)
  assert.equal(matchesFallbackTrack({...track,artist},other),true,artist)
 }
 assert.equal(matchesFallbackTrack({...track,artist:'甲组、丙组'},other),false)
})

test('playback fallback also requires a different source',()=>{
 assert.equal(matchesTrackMetadata(track,{...track}),true)
 assert.equal(matchesFallbackTrack(track,{...track}),false)
 assert.equal(matchesFallbackTrack(track,other),true)
 assert.equal(matchesFallbackTrack(track,{...other,artist:'丙组'}),false)
 assert.equal(matchesFallbackTrack(track,null),false)
})

test('recording versions survive title normalization in either fallback direction',()=>{
 const original={...track,title:'测试 A'}
 for(const tag of ['Live','现场版','演唱会','伴奏','Instrumental','翻唱','Cover','DJ版','Remix','混音版','纯音乐','Acoustic','３Ｄ环绕版','現場版','演唱會','純音樂']){
  const variant={...other,title:'测试 A（'+tag+'）'}
  assert.equal(matchesTrackMetadata(original,variant),false,tag)
  assert.equal(matchesFallbackTrack(variant,original),false,tag)
 }
 const live={...track,title:'测试 A（ＬＩＶＥ）'}
 assert.equal(matchesFallbackTrack(live,{...other,title:'测试 A (live)'}),true)
 assert.equal(matchesFallbackTrack(live,{...other,title:'测试 A (Remix)'}),false)
 assert.equal(matchesFallbackTrack({...track,title:'Alive'},{...other,title:'Alive (Live)'}),false)
})

test('fallback requires a verifiable title and artist for both tracks',()=>{
 for(const missing of [{title:''},{artist:' '},{artist:undefined}]){
  assert.equal(matchesFallbackTrack(track,{...other,...missing}),false)
  assert.equal(matchesFallbackTrack({...track,...missing},other),false)
 }
})

test('LRC normalization applies offsets, clamps negatives and sorts centiseconds',()=>{
 const text='\uFEFF[offset:+125]\r\n[00:02.345] B\r\n[00:00.1] A'
 assert.equal(normalizeLrc(text),'[00:00.00]A\n[00:02.22]B')
 assert.equal(normalizeLrc(' A \r\n\r\n B '),'A\nB')
})

test('direct playback only upgrades HTTP for supported hosts and their subdomains',()=>{
 const https='https://cdn.example.test/a?q=1'
 assert.equal(toDirectHttpsUrl(https),https)
 for(const host of ['kuwo.cn','a.qqmusic.qq.com','cdn.kugou.com','music.126.net']){
  assert.equal(toDirectHttpsUrl('http://'+host+'/a?q=1'),'https://'+host+'/a?q=1')
 }
 for(const host of ['notkuwo.cn','kuwo.cn.example.test','example.test']){
  assert.equal(toDirectHttpsUrl('http://'+host+'/a'),null)
 }
 assert.equal(toDirectHttpsUrl('file:///a'),null)
})

test('adaptive priorities require platform-specific evidence and expire without changing manual order',()=>{
 let time=0
 const h=createSourceHealth({now:()=>time,adaptive:true})
 const a={id:'first',updatedAt:'v1'},b={id:'second',updatedAt:'v1'}
 const entries=Object.freeze([a,b])
 for(let i=0;i<2;i++){
  h.record('wy',a,true,{ms:2100})
  h.record('wy',b,true,{ms:100})
 }
 assert.deepEqual(h.order('wy',entries),[a,b])
 h.record('wy',a,true,{ms:2200})
 h.record('wy',b,true,{ms:140})
 assert.deepEqual(h.order('wy',entries),[b,a])
 assert.deepEqual(h.order('kw',entries),[a,b])
 assert.deepEqual(h.order('wy',[{...a,updatedAt:'v2'},b]).map(x=>x.id),['first','second'])
 time+=300001
 assert.deepEqual(h.order('wy',entries),[a,b])
 for(let i=0;i<6;i++){
  h.record('wy',a,i%2===1,{ms:50})
  h.record('wy',b,true,{ms:250})
 }
 assert.deepEqual(h.order('wy',entries),[b,a])
 h.reset()
 assert.deepEqual(h.order('wy',entries),[a,b])
 assert.equal(h.summary(a).total,9)
})

test('adaptive ordering keeps near ties stable and cooldown always comes first',()=>{
 const h=createSourceHealth({adaptive:true})
 const a={id:'a'},b={id:'b'}
 for(let i=0;i<5;i++){
  h.record('tx',a,true,{ms:203})
  h.record('tx',b,true,{ms:199})
 }
 assert.deepEqual(h.order('tx',[a,b]),[a,b])
 for(let i=0;i<3;i++)h.record('tx',b,false,{ms:1})
 assert.deepEqual(h.order('tx',[b,a]),[a,b])
})
