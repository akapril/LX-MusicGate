import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {parseNeteaseInput,fetchNeteaseUserPlaylists,fetchNeteasePlaylist,matchNeteaseTracks} from '../src/providers/netease-import.mjs'

const jsonRes=data=>Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]),{statusCode:200,headers:{'content-type':'application/json'}})

test('parseNeteaseInput handles IDs, playlist URLs, user URLs and share snippets',()=>{
 assert.deepEqual(parseNeteaseInput('3778678'),{type:'playlist',id:'3778678'})
 assert.deepEqual(parseNeteaseInput('123456','uid'),{type:'uid',id:'123456'})
 assert.deepEqual(parseNeteaseInput('https://music.163.com/#/playlist?id=987654321'),{type:'playlist',id:'987654321'})
 assert.deepEqual(parseNeteaseInput('分享歌单《夜曲》https://y.music.163.com/m/playlist?id=112233&userid=44'),{type:'playlist',id:'112233'})
 assert.deepEqual(parseNeteaseInput('https://music.163.com/#/user/home?id=556677'),{type:'uid',id:'556677'})
 assert.equal(parseNeteaseInput('not a link'),null)
})

test('fetchNeteaseUserPlaylists filters private playlists and normalizes cover URLs',async()=>{
 const list=await fetchNeteaseUserPlaylists('1',{
  open:async()=>jsonRes({
   code:200,
   playlist:[
    {id:10,name:'公开歌单',trackCount:12,privacy:0,coverImgUrl:'http://p1.music.126.net/a.jpg'},
    {id:11,name:'私密歌单',trackCount:5,privacy:10,coverImgUrl:'http://p1.music.126.net/b.jpg'}
   ]
  })
 })
 assert.equal(list.length,1)
 assert.equal(list[0].id,'10')
 assert.equal(list[0].coverUrl,'https://p1.music.126.net/a.jpg')
})

test('fetchNeteaseUserPlaylists paginates past 30 and deduplicates overlapping IDs',async()=>{
 const seen=[]
 const page1=Array.from({length:100},(_,i)=>({id:i+1,name:'歌单'+(i+1),trackCount:1,privacy:0}))
 const page2=[{id:100,name:'歌单100',trackCount:1,privacy:0},{id:101,name:'歌单101',trackCount:2,privacy:0}]
 const list=await fetchNeteaseUserPlaylists('42',{
  open:async url=>{
   seen.push(url)
   const offset=Number(new URL(url).searchParams.get('offset'))
   return jsonRes({code:200,more:offset===0,playlist:offset===0?page1:page2})
  }
 })
 assert.equal(seen.length,2)
 assert.equal(list.length,101)
 assert.equal(list[100].id,'101')
 assert.equal(list.incomplete,undefined)
 const partial=await fetchNeteaseUserPlaylists('42',{
  open:async url=>{
   const offset=Number(new URL(url).searchParams.get('offset'))
   return offset===0?jsonRes({code:200,more:true,playlist:page1}):jsonRes({code:500})
  }
 })
 assert.equal(partial.length,100)
 assert.equal(partial.incomplete,true)
})

test('fetchNeteasePlaylist fills truncated tracks via v3/song/detail',async()=>{
 const pl=await fetchNeteasePlaylist('3778678',{
  open:async url=>{
   if(url.includes('/api/v6/playlist/detail')){
    return jsonRes({
     code:200,
     playlist:{
      id:3778678,name:'热歌榜',trackCount:2,coverImgUrl:'http://p1.music.126.net/c.jpg',
      tracks:[{id:1,name:'歌A',ar:[{name:'歌手A'}],al:{name:'专辑A',picUrl:'http://p1.music.126.net/1.jpg'},dt:200000}],
      trackIds:[{id:1},{id:2}]
     }
    })
   }
   assert(url.includes('/api/v3/song/detail'))
   return jsonRes({
    songs:[{id:2,name:'歌B',ar:[{name:'歌手B'}],al:{name:'专辑B',picUrl:'http://p1.music.126.net/2.jpg'},dt:180000}]
   })
  }
 })
 assert.equal(pl.name,'热歌榜')
 assert.equal(pl.tracks.length,2)
 assert.equal(pl.tracks[1].title,'歌B')
 assert.equal(pl.tracks[1].duration,180)
 assert.equal(pl.tracks[1].coverUrl,'https://p1.music.126.net/2.jpg')
})

test('matchNeteaseTracks prefers kw exact match and ignores paren subtitles',async()=>{
 const tracks=[
  {wyId:'1',title:'行かないで (请别走)',artist:'玉置浩二',duration:382,coverUrl:'https://p1.music.126.net/1.jpg'},
  {wyId:'2',title:'完全不存在的歌',artist:'未知',duration:120,coverUrl:null}
 ]
 const {matched,unmatched}=await matchNeteaseTracks(tracks,async q=>{
  if(q.includes('行かないで'))return [
   {source:'tx',sourceId:'tx1',title:'行かないで',artist:'玉置浩二 (たまき こうじ)',duration:382,refs:{mid:'tx1'}},
   {source:'kw',sourceId:'kw1',title:'行かないで',artist:'玉置浩二',duration:382,refs:{rid:'kw1'}}
  ]
  return []
 })
 assert.equal(matched.length,1)
 assert.equal(unmatched,1)
 assert.equal(matched[0].track.source,'kw')
 assert.equal(matched[0].coverUrl,'https://p1.music.126.net/1.jpg')
})

test('NetEase import rejects other versions before ranking platforms',async()=>{
 const row={title:'测试 A',artist:'甲组',duration:120}
 const result=await matchNeteaseTracks([row,{...row,title:'测试 A (伴奏)'}],async()=>[
  {...row,source:'kw',sourceId:'1',title:'测试 A (现场版)'},
  {...row,source:'tx',sourceId:'2'}
 ])
 assert.equal(result.unmatched,1)
 assert.deepEqual(result.matched.map(r=>r.track.sourceId),['2'])
})

test('track matching folds Japanese/Traditional variants and escaped ampersands without relaxing duration or versions',async()=>{
 const {matchesTrackMetadata}=await import('../src/shared/track-match.js')
 assert.equal(matchesTrackMetadata(
  {title:'月光の雲海',artist:'久石譲',duration:153},
  {title:'月光の雲海',artist:'久石让',duration:153}
 ),true)
 assert.equal(matchesTrackMetadata(
  {title:'The Rain',artist:'久石譲',duration:338},
  {title:'The Rain',artist:'Healing Energy\\&久石 譲',duration:340}
 ),true)
 assert.equal(matchesTrackMetadata(
  {title:'紅蓮華',artist:'LiSA',duration:237},
  {title:'红莲华',artist:'LiSA',duration:237}
 ),false) // 蓮 not in fold table — confirm no blind fuzzy match
 assert.equal(matchesTrackMetadata(
  {title:'Summer',artist:'久石譲',duration:154},
  {title:'Summer',artist:'久石让',duration:236}
 ),false)
 assert.equal(matchesTrackMetadata(
  {title:'月光の雲海 (Live)',artist:'久石譲',duration:153},
  {title:'月光の雲海',artist:'久石让',duration:153}
 ),false)
})

test('matchNeteaseTracks keeps native wy track only when keepNative is enabled and cross-platform misses',async()=>{
 const tracks=[
  {wyId:'1',title:'歌A',artist:'歌手A',album:'专辑A',duration:200,coverUrl:'https://p1.music.126.net/1.jpg'},
  {wyId:'2',title:'Keyboard Sonata',artist:'Haydn',album:'Classical',duration:141,coverUrl:'https://p1.music.126.net/2.jpg'}
 ]
 const search=async q=>q.includes('歌A')?[{source:'kw',sourceId:'kw1',title:'歌A',artist:'歌手A',duration:200,refs:{rid:'kw1'}}]:[]
 const strict=await matchNeteaseTracks(tracks,search)
 assert.equal(strict.matched.length,1)
 assert.equal(strict.unmatched,1)
 const native=await matchNeteaseTracks(tracks,search,{keepNative:true})
 assert.equal(native.matched.length,2)
 assert.equal(native.unmatched,0)
 assert.equal(native.matched[0].track.source,'kw')
 assert.equal(native.matched[1].track.source,'wy')
 assert.equal(native.matched[1].track.sourceId,'2')
 assert.deepEqual(native.matched[1].track.refs,{wyId:'2'})
})

test('matchNeteaseTracks forwards configured searchSources excluding wy and orders by sourceRank',async()=>{
 const tracks=[{wyId:'1',title:'歌B',artist:'歌手B',album:'专辑B',duration:210}]
 const seen=[]
 const search=async(q,sources)=>{
  seen.push(sources)
  return [
   {source:'mg',sourceId:'mg1',title:'歌B',artist:'歌手B',duration:210,refs:{copyrightId:'mg1'}},
   {source:'tx',sourceId:'tx1',title:'歌B',artist:'歌手B',duration:210,refs:{mid:'tx1'}}
  ]
 }
 const res=await matchNeteaseTracks(tracks,search,{searchSources:['mg','wy','tx','mg']})
 assert.deepEqual(seen,[['mg','tx']])
 assert.equal(res.matched[0].track.source,'tx')
 const mgOnly=await matchNeteaseTracks(tracks,async(q,sources)=>{
  assert.deepEqual(sources,['mg'])
  return [{source:'mg',sourceId:'mg1',title:'歌B',artist:'歌手B',duration:210,refs:{copyrightId:'mg1'}}]
 },{searchSources:['mg']})
 assert.equal(mgOnly.matched[0].track.source,'mg')
})
