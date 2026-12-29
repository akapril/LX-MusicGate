import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,copyFile,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {collection} from '../src/library/collection.mjs'
import {library} from '../src/library/local-library.mjs'
import {parseRows} from '../src/library/lx-import.mjs'
import {fileKey,sourceIndex} from '../src/library/lx-sources.mjs'
// These assertions exercise the optional source labels in song titles.
process.env.LX_TITLE_SUFFIX='1'

const hash='a'.repeat(32)
const seed={name:'同曲',singer:'甲',interval:'02:09'}
const rows=[
  {...seed,source:'kg',meta:{songId:42,hash,albumAudioId:71}},
  {...seed,source:'kw',rid:'MUSIC_42'},
  {...seed,source:'tx',meta:{id:42,songId:'0QqMID',strMediaMid:'MediaMID'}}
]
const parse=list=>parseRows([{name:'Demo',list}])
const tracks=parse(rows)[0].tracks
test('desktop and mobile identifiers retain provider-specific aliases',()=>{
 assert.deepEqual(tracks.map(x=>x.sourceId),['42','42','0QqMID'])
 assert.deepEqual(tracks.map(x=>x.refs),[{hash:hash.toUpperCase(),albumAudioId:'71'},{rid:'42'},{mid:'0QqMID',numericId:'42',mediaMid:'MediaMID'}])
 assert.equal(parse([{...seed,source:'kg',id:'42_'+hash}])[0].tracks[0].refs.hash,hash.toUpperCase())
 assert.equal(parse([{...seed,source:'kw',id:'kw_MUSIC_42'}])[0].tracks[0].sourceId,'42')
 assert.equal(parse([{...seed,source:'tx',songmid:'00MID',songId:123}])[0].tracks[0].refs.numericId,'123')
 assert.throws(()=>parse([{...seed,source:'kw',rid:'../escaping'}]))
})
test('distinct Kugou recording hashes, no loss of old stars on enrichment and reimport',t=>{
 const c=collection(':memory:');t.after(()=>c.close())
 const api=(action,p='')=>c.handle(action,new URLSearchParams(p),[],'POST')
 const old=parse(rows)
 old[0].tracks.forEach(t=>delete t.refs)
 c.importLists(old)
 const playlistId=api('getPlaylists').playlists.playlist[0].id
 const id=api('getPlaylist',{id:playlistId}).playlist.entry[0].id
 api('star',{id})
 assert.equal(c.importLists(parse(rows)).skipped,1)
 assert.equal(api('getStarred2').starred2.song[0].id,id)
 assert.equal(c.resolve(id,[{id:'local-file',duration:129,sourceKey:fileKey('kg_'+hash)}]),'local-file')
 const variant={...rows[0],meta:{songId:42,hash:'B'.repeat(32)}}
 assert.equal(c.importLists(parse([variant])).tracks,1)
 assert.equal(c.importLists(parse([variant])).skipped,1)
})
test('specific aliases must not cross platforms or silently select conflicting files',()=>{
 const row=stem=>({id:'local-'+stem,duration:129,title:'同曲',artist:'甲',sourceKey:fileKey(stem)})
 for(const [i,stem] of [[0,'kg_42'],[0,'kg_audio_71'],[1,'kw_MUSIC_42'],[2,'tx_42'],[2,'tx_media_MediaMID']]){
  const match=sourceIndex([row(stem)])
  tracks.forEach((t,j)=>assert.equal(!!match(t),i===j))
 }
 const explicit=row('tx_0QqMID')
 const generic=row('generic')
 assert.equal(sourceIndex([explicit,generic])(tracks[2]),explicit)
 assert.equal(sourceIndex([explicit,explicit,generic])(tracks[2]),null)
 assert.equal(sourceIndex([{...explicit,duration:90},generic])(tracks[2]),null)
 assert.equal(sourceIndex([row('tx_0qqmid')])(tracks[2]),null)
})
test('three platform records resolve only their own local files, play byte ranges, and keep aliases private',async t=>{
 const dir=await mkdtemp(join(await realpath(tmpdir()),'lx-adapter-'))
 const lib=library([dir]),c=collection(':memory:')
 t.after(async()=>{c.close();await rm(dir,{recursive:true,force:true})})
 c.importLists(parse(rows))
 const all=()=>c.handle('search3',new URLSearchParams(),lib.tracks(),'GET').searchResult3.song.filter(s=>s.id.startsWith('lx-'))
 assert(all().every(s=>s.title.includes('仅记录')))
 const names=['kg_'+hash,'kw_42','tx_0QqMID']
 for(let i=0;i<3;i++){
   await copyFile('assets/sample.mp3',join(dir,names[i]+'.mp3'))
   await lib.refresh()
   assert.equal(all().filter(x=>!x.title.includes('仅记录')).length,i+1)
 }
 for(const s of all()){
   const id=c.resolve(s.id,lib.tracks())
   assert(id)
   const r=await lib.stream(new Request('http://localhost',{headers:{Range:'bytes=100-299'}}),id)
   assert.equal(r.status,206)
   assert.equal((await r.arrayBuffer()).byteLength,200)
   assert(!JSON.stringify(s).includes('sourceKey'))
 }
})
