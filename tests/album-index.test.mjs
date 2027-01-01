import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync,StatementSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {collection} from '../src/library/collection.mjs'

function open(t,file=':memory:',username='alice'){
 const db=collection(file,{username,recommendations:true})
 t.after(()=>db.close())
 return db
}
const track=(n,artist='A',album='First')=>({source:'kw',sourceId:String(n),title:'Song '+n,artist,album,duration:n})
const read=(db,action,id,{files=[],bind,charts=[],display}={})=>
 db.handle(action,new URLSearchParams({id}),files,'GET',null,bind,charts,display)
const search=(db,options)=>read(db,'search3','',options).searchResult3.song

test('album, artist and covers share one lookup and resolve only the requested saved rows in import order',t=>{
 const db=open(t)
 db.importLists([{name:'Saved',tracks:[track(7),track(2),track(9,'A','Second'),
  ...Array.from({length:500},(_,i)=>track(10+i,'Band '+i))]}])
 const first=read(db,'getSong',db.backup.read().tracks[0].id).song
 const calls=[]
 const bind=row=>{calls.push(row.sourceId);return {duration:23,coverArt:'art'}}
 const {album}=read(db,'getAlbum',first.albumId,{bind})
 assert.deepEqual(album.song.map(s=>s.title),['Song 7','Song 2'])
 assert.equal(album.duration,46)
 assert.deepEqual(calls,['7','2'])
 const reads=[]
 const all=StatementSync.prototype.all
 const iterate=StatementSync.prototype.iterate
 t.mock.method(StatementSync.prototype,'iterate',function(...args){
  assert.doesNotMatch(this.sourceSQL,/\blx_tracks\b/,'warm details should not rebuild the index')
  return iterate.apply(this,args)
 })
 t.mock.method(StatementSync.prototype,'all',function(...args){
  const rows=all.apply(this,args)
  if(/\blx_tracks\b/.test(this.sourceSQL))reads.push(rows.length)
  return rows
 })
 calls.length=0
 const {artist}=read(db,'getArtist',first.artistId,{bind})
 assert.deepEqual(artist.album.map(a=>a.name),['First','Second'])
 assert.deepEqual(calls,['7','2','9'])
 assert.equal(db.coverFor(first.albumId).id,first.id)
 assert.equal(db.coverFor(first.artistId).id,first.id)
 assert.equal(read(db,'getAlbum',first.albumId).album.duration,9)
 assert.ok(reads.every(n=>n<=3))
 assert.equal(read(db,'getAlbum','lxa-missing',{bind}).error.code,70)
 assert.equal(calls.length,3)
})

test('saved index stays private and follows imports and external changes including cover lookup',t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-album-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'alice.db')
 const db=open(t,file)
 const other=open(t,':memory:','bob')
 db.importLists([{name:'One',tracks:[track(1)]}])
 const [{artistId,albumId}]=search(db)
 assert.equal(db.coverFor(albumId).sourceId,'1')
 assert.equal(other.coverFor(albumId),null)
 assert.equal(read(other,'getArtist',artistId).error.code,70)
 db.importLists([{name:'Two',tracks:[track(2)]}])
 assert.equal(read(db,'getAlbum',albumId).album.songCount,2)
 const writer=new DatabaseSync(file)
 try{writer.exec("UPDATE lx_tracks SET artist='B' WHERE sourceId='1'")}finally{writer.close()}
 assert.equal(db.coverFor(albumId).sourceId,'2')
 assert.equal(read(db,'getArtist',artistId).artist.album[0].songCount,1)
})

test('detail merges temporary results and visible snapshots but saved ids override changed chart metadata',t=>{
 const db=open(t)
 db.importLists([{name:'Saved',tracks:[track(1,'B')]}])
 const [saved]=search(db)
 const [temp]=db.previewPlaylist([track(2)])
 const {albumId}=read(db,'getSong',temp.id).song
 const chart={id:'chart-kw-hot',tracks:[{...track(1),id:saved.id},{...track(3),id:'lx-chart'}]}
 const pool={id:'discovery',tracks:[{...track(4),id:'lx-pool'},{...track(5,'B'),id:'lx-other'}]}
 const charts=[chart,pool]
 const calls=[]
 const bind=row=>{calls.push(row.id);return null}
 assert.deepEqual(read(db,'getAlbum',albumId,{charts,bind}).album.song.map(s=>s.id),[temp.id,'lx-chart','lx-pool'])
 assert.deepEqual(calls,[temp.id,'lx-chart','lx-pool'])
 assert.equal(db.coverFor(albumId).id,temp.id)
 chart.tracks=[{...track(6),id:'lx-new'}]
 assert.deepEqual(read(db,'getAlbum',albumId,{charts}).album.song.map(s=>s.id),[temp.id,'lx-new','lx-pool'])
 assert.deepEqual(read(db,'getAlbum',albumId,{charts,display:{enabledCharts:[]}}).album.song.map(s=>s.id),[temp.id,'lx-pool'])
})

test('dedupe includes rivals from other albums, normalized artist spellings and local files',t=>{
 const db=open(t)
 db.importLists([{name:'Saved',tracks:[{...track(1),source:'wy'},{...track(2,' Ａ ','Second'),title:'Song 1'},track(3,'B')]}])
 const [first,second]=db.backup.read().tracks.map(t=>read(db,'getSong',t.id).song)
 const display={dedupeTracks:true}
 const calls=[]
 const bind=row=>{calls.push(row.sourceId);return null}
 assert.equal(read(db,'getAlbum',first.albumId,{display,bind}).error.code,70)
 assert.ok(!calls.includes('3'))
 const files=[{id:'local-1',title:'Song 1',artist:'a',artistId:'artist-a',album:'Local',albumId:'album-a'}]
 assert.equal(read(db,'getAlbum',second.albumId,{display,files}).error.code,70)
 assert.equal(read(db,'getArtist','artist-a',{display,files}).artist.album[0].name,'Local')
})

test('daily rows remain discoverable after rotation and a new temporary result can replace one',t=>{
 const db=open(t)
 const row={...track(1),id:'lx-daily'}
 const bind=()=>({onlinePlayable:true})
 const charts=[{id:'discovery',tracks:[row]}]
 const [song]=read(db,'getPlaylist','auto-daily',{charts,bind}).playlist.entry
 assert.equal(read(db,'getAlbum',song.albumId).album.song[0].id,row.id)
 assert.equal(read(db,'getArtist',song.artistId).artist.album[0].id,song.albumId)
 db.registerTracks([{...row,album:'Changed'}])
 assert.equal(read(db,'getAlbum',song.albumId).error.code,70)
 assert.equal(read(db,'getArtist',song.artistId).artist.album[0].name,'Changed')
})
