import test from 'node:test'
import assert from 'node:assert/strict'
import {catalog} from '../src/shared/catalog.js'

function song(id, artistId, artist, albumId, album, title, track, year) {
  return {id, artistId, artist, albumId, album, title, track, year, parent:albumId,
    isDir:false, duration:60, suffix:'mp3', genre:year===1908?'Archive':'Pop'}
}
const tracks = [
  song('s1','r1','Demo One','a1','Edison 1908','Ball Game',1,1908),
  song('live','r1','Demo One','a1','Edison 1908','Ball Game (在线公版)',2,1908),
  song('s2','r2','乐队 Q','a2','夜色','星 空',2,2020),
  song('s3','r2','乐队 Q','a2','夜色','月亮',1,2020),
  song('s4','r2','乐队 Q','a3','晨光','星空下',1,2024)
].map(Object.freeze)
const run = (action, args = {}) => catalog(tracks,action,k=>String(args[k]??''))
const ids = xs => xs.map(x=>x.id)

test('search3 searches normalized title, artist and album, keeping both public aliases',()=>{
  const search=query=>ids(run('search3',{query}).searchResult3.song)
  assert.deepEqual(search('  Ｑ 乐队　星空  '),['s2','s4'])
  assert.deepEqual(search('月 夜色'),['s3'])
  assert.deepEqual(search('dEMO 棒球'),['s1','live'])
  assert.deepEqual(search('1908'),['s1','live'])
  assert.deepEqual(search('在线公版'),['live'])
  assert.deepEqual(search('no such song'),[])
})
test('search2/3 handle independent paging and zero counts',()=>{
  const opts={songCount:2,songOffset:1,artistCount:0,albumOffset:2,albumCount:1}
  const r=run('search3',opts).searchResult3
  assert.deepEqual(ids(r.song),['live','s2'])
  assert.deepEqual(r.artist,[])
  assert.deepEqual(ids(r.album),['a3'])
  assert.deepEqual(run('search3',{songOffset:9999}).searchResult3.song,[])
  const legacy=run('search2',{query:'夜色',songCount:0}).searchResult2
  assert.deepEqual(legacy.song,[])
  assert.equal(legacy.album[0].title,'夜色')
  assert.equal(legacy.album[0].isDir,true)
})
test('artist and album browsing groups tracks and orders them by track number',()=>{
  const artist=run('getArtist',{id:'r2'}).artist
  assert.equal(artist.albumCount,2)
  assert.deepEqual(ids(artist.album),['a2','a3'])
  const album=run('getAlbum',{id:'a2'}).album
  assert.equal(album.duration,120)
  assert.equal(album.songCount,2)
  assert.deepEqual(ids(album.song),['s3','s2'])
  assert.equal(run('getSong',{id:'s4'}).song.title,'星空下')
  assert.deepEqual(ids(run('getAlbumList2',{type:'byYear',fromYear:2024,toYear:2010}).albumList2.album),['a3','a2'])
  assert.deepEqual(run('getAlbumList2',{offset:3}).albumList2.album,[])
})
test('folder navigation supports both index formats and excludes unknown IDs',()=>{
  for(const [action,key] of [['getIndexes','indexes'],['getArtists','artists']]){
    const list=run(action)[key].index.flatMap(x=>x.artist)
    assert.deepEqual(ids(list).sort(),['r1','r2'])
  }
  const children=id=>run('getMusicDirectory',{id}).directory.child
  assert.deepEqual(ids(children('1')).sort(),['r1','r2'])
  assert.deepEqual(ids(children('r2')),['a2','a3'])
  assert.deepEqual(ids(children('a2')),['s3','s2'])
  for(const action of ['getSong','getArtist','getAlbum','getMusicDirectory']){
    assert.equal(run(action,{id:'__proto__'}).error.code,70)
  }
  assert.equal(run('stream'),null)
  assert.deepEqual(run('search3',{musicFolderId:'2'}).searchResult3.song,[])
})
test('random and genre queries filter, limit, and avoid duplicates',()=>{
  const result=run('getRandomSongs',{genre:'pop',size:9}).randomSongs.song
  assert.deepEqual(ids(result).sort(),['s2','s3','s4'])
  assert.equal(run('getRandomSongs',{size:1}).randomSongs.song.length,1)
  assert.equal(run('getGenres').genres.genre.find(g=>g.value==='Pop').albumCount,2)
  assert.deepEqual(run('getAlbumList2',{type:'starred'}).albumList2.album,[])
})
test('internal paths and non-protocol fields are kept private',()=>{
  const data=[{...tracks[0],path:'/private/demo.mp3',file:'internal',raw:{device:'private'}}]
  const result=catalog(data,'getSong',k=>k==='id'?'s1':'').song
  assert.equal(result.id,'s1')
  for(const k of ['path','file','raw']) assert.equal(result[k],undefined)
})

test('search2 and search3 handle client quotes and wildcard wrappers',()=>{
  for(const action of ['search2','search3']){
    const songs=query=>run(action,{query})[action==='search2'?'searchResult2':'searchResult3'].song
    for(const q of ['"星空"','*星空*','星空*','“星空”','《星空》'])assert.deepEqual(ids(songs(q)),['s2','s4'])
    assert.deepEqual(ids(songs('*')),['s1','live','s2','s3','s4'])
    assert.deepEqual(ids(songs('""')),['s1','live','s2','s3','s4'])
  }
})
test('all-library selectors preserve results and other library IDs stay empty',()=>{
  for(const musicFolderId of ['0','-1','1']){
    assert.deepEqual(ids(run('search3',{musicFolderId,query:'月'}).searchResult3.song),['s3'])
  }
  assert.deepEqual(run('search3',{musicFolderId:'2'}).searchResult3.song,[])
})
const dated=[{...tracks[0],created:'2026-01-01T00:00:00.000Z'},tracks[1],
 {...tracks[2],created:'2026-03-01T00:00:00.000Z'},{...tracks[3],created:'2026-02-01T00:00:00.000Z'}]
const datedRun=(a,p={})=>catalog(dated,a,k=>String(p[k]??''))
test('empty sync requests sort by addition time before paging',()=>{
 for(const query of ['','*','""']){
  const page=songOffset=>ids(datedRun('search3',{query,songOffset,songCount:2}).searchResult3.song)
  assert.deepEqual(page(0),['s2','s3'])
  assert.deepEqual(page(2),['s1','live'])
 }
})
test('scan status and index metadata expose the current catalog',()=>{
 assert.deepEqual(datedRun('getScanStatus'),{scanStatus:{scanning:false,count:4}})
 assert.equal(datedRun('getIndexes').indexes.lastModified,Date.parse('2026-03-01T00:00:00.000Z'))
})
