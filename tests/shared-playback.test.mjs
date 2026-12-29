import assert from 'node:assert/strict'
import test from 'node:test'
import {matchesTrackMetadata,matchesFallbackTrack} from '../src/shared/track-match.js'
import {normalizeLrc} from '../src/shared/lyrics.js'
import {toDirectHttpsUrl} from '../src/shared/playback-url.js'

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
