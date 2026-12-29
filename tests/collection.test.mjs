import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {collection} from '../src/library/collection.mjs'
// These assertions exercise the optional source labels in song titles.
process.env.LX_TITLE_SUFFIX='1'

const sample={id:'s1',title:'甲',artist:'乙',album:'丙',artistId:'r1',albumId:'a1',duration:50}
const songs=[sample,{...sample,id:'s2',title:'丁',duration:100}]
function setup(t) {
  const tmp=mkdtempSync(join(tmpdir(),'lx-collection-')),path=join(tmp,'test.db')
  let c=collection(path)
  t.after(()=>{c.close();rmSync(tmp,{recursive:true,force:true})})
  return {api:(action,p={},method='GET')=>c.handle(action,new URLSearchParams(p),songs,method),
    load:l=>c.importLists(l),resolve:(id,s)=>c.resolve(id,s),restart:()=>{c.close();c=collection(path)}}
}
test('starred in search, both favorite endpoints, albums, unstar, persistence',t=>{
  const {api,restart}=setup(t)
  assert.deepEqual(api('star','id=s1&id=s2&albumId=a1&artistId=r1'),{})
  restart()
  for(const [op,key] of [['getStarred2','starred2'],['getStarred','starred']]){
    const r=api(op)[key]
    assert.equal(r.song.length,2)
    assert(r.artist[0].starred&&r.album[0].starred&&r.song[1].starred)
  }
  assert.equal(api('getAlbumList2',{type:'starred'}).albumList2.album.length,1)
  assert(api('search3',{query:'甲'}).searchResult3.song[0].starred)
  assert(api('getAlbum',{id:'a1'}).album.song[0].starred)
  api('unstar','id=s1&id=s2&albumId=a1&artistId=r1')
  assert.equal(api('getSong',{id:'s1'}).song.starred,undefined)
  assert.deepEqual(api('getStarred2').starred2,{song:[],album:[],artist:[]})
  assert(api('star','id=s1&id=missing').error)
  assert.equal(api('getStarred2').starred2.song.length,0)
})
test('playlist creation, multiple indexes, failed transactions, reorder and deletion',t=>{
  const {api,restart}=setup(t)
  const pl=api('createPlaylist','name=歌单&songId=s1&songId=s2&songId=s1').playlist
  const {id}=pl
  assert.equal(pl.duration,200)
  const get=()=>api('getPlaylist',{id}).playlist
  assert.deepEqual(api('updatePlaylist','playlistId='+id+'&name=测试&comment=你好&songIndexToRemove=0&songIndexToRemove=2&songIdToAdd=s1'),{})
  restart()
  assert.equal(get().name,'测试')
  assert.deepEqual(get().entry.map(x=>x.id),['s2','s1'])
  assert(api('updatePlaylist',{playlistId:id,name:'不应保存',songIndexToRemove:'3'}).error)
  assert.equal(get().name,'测试')
  assert.equal(api('getPlaylists').playlists.playlist[0].duration,150)
  api('createPlaylist','playlistId='+id+'&songId=s1&songId=s2')
  assert.deepEqual(get().entry.map(x=>x.id),['s1','s2'])
  assert(api('deletePlaylist',{id},'HEAD').error)
  assert.deepEqual(api('deletePlaylist',{id}),{})
  assert.equal(api('getPlaylists').playlists.playlist.length,0)
  assert.equal(api('getPlaylist',{id}).error.code,70)
})
test('LX import snapshots deduplicate without overwriting edits; metadata is matched only to unique local audio',t=>{
  const {api,load,resolve,restart}=setup(t)
  const items=[{name:'我的收藏',favorite:true,tracks:[{title:'甲',artist:'乙',album:'丙',source:'tx',sourceId:'test',duration:50}]}]
  assert.equal(load(items).created,1)
  const id=api('getPlaylists').playlists.playlist[0].id
  api('updatePlaylist',{playlistId:id,name:'已改名'})
  restart()
  assert.equal(load(items).skipped,1)
  assert.equal(api('getPlaylist',{id}).playlist.name,'已改名')
  const track=api('getStarred2').starred2.song[0]
  assert(track.title.includes('仅记录'))
  const local={...sample,id:'local-1'}
  assert.equal(resolve(track.id,[local]),local.id)
  assert.equal(resolve(track.id,[local,{...local,id:'local-2'}]),null)
  assert.equal(resolve(track.id,[{...local,duration:150}]),null)
  assert.throws(()=>load([{name:'first',tracks:[]},{name:' ',tracks:[]}]))
  assert.equal(api('getPlaylists').playlists.playlist.length,1)
})
