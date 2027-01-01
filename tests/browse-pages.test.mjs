import test from 'node:test'
import assert from 'node:assert/strict'
import {collection} from '../src/library/collection.mjs'

const track=i=>({source:'wy',sourceId:String(i),title:'Title '+i,artist:'Artist '+(i%5),album:'Album '+i,duration:i+1})
function fixture(t){
 const db=collection(':memory:')
 t.after(()=>db.close())
 db.saveSearchedPlaylist('wy:1',{name:'music',tracks:Array.from({length:80},(_,i)=>track(i+1))})
 let reads=0
 const bind=row=>{reads++;return {onlinePlayable:true,coverArt:row.id}}
 const run=(action,params={},charts=[],display={})=>db.handle(action,new URLSearchParams(params),[],'GET',
  action.startsWith('search')?{rows:[]}:null,bind,charts,display)
 return {db,run,reads:()=>reads}
}

test('empty search pages only bind the selected ids, preserve ordering and read current stars',t=>{
 const {db,run,reads}=fixture(t)
 const first=run('search3',{songCount:80}).searchResult3
 const id=first.song[40].id
 assert.deepEqual(run('star',{id}),{})
 const n=reads()
 const page=run('search3',{songOffset:40,songCount:3,albumOffset:4,albumCount:2}).searchResult3
 assert.equal(reads()-n,3)
 assert.deepEqual(page.song.map(s=>s.id),first.song.slice(40,43).map(s=>s.id))
 assert.ok(page.song[0].starred)
 assert.deepEqual(page.album,first.album.slice(4,6))
 assert.deepEqual(run('search2',{songOffset:90}).searchResult2.song,[])
 assert.equal(run('search3',{query:'Title 17'}).searchResult3.song.length,1)
 db.saveSearchedPlaylist('wy:2',{name:'more',tracks:[track(81)]})
 assert.equal(run('search3',{songCount:100}).searchResult3.song.length,81)
})

test('browse pages isolate chart generations, dedupe, invalid folders and track changes',t=>{
 const {run}=fixture(t)
 const charts=[{id:'discovery',updated:'2026-01-01',tracks:[{...track(1),sourceId:'999'}]}]
 const count=(display,params={})=>run('search3',{songCount:100,...params},charts,display).searchResult3.song.length
 assert.equal(count({}),81)
 assert.equal(count({dedupeTracks:true}),80)
 assert.equal(count({},{musicFolderId:'5'}),0)
 charts[0].tracks=[]
 assert.equal(count({}),80)
})

test('artist and album views reuse groups, refresh stars, ratings and plays without rebuilding',t=>{
 const {run,reads}=fixture(t)
 const initial=run('search3',{songCount:80}).searchResult3
 const song=initial.song[12]
 const before=reads()
 const list=(type,offset=0)=>run('getAlbumList2',{type,offset,size:10}).albumList2.album
 assert.deepEqual(list('newest',3),initial.album.slice(3,13))
 const artist=run('getArtists').artists.index.flatMap(i=>i.artist)
 assert.equal(artist.length,5)
 assert.equal(reads(),before)
 assert.deepEqual(run('star',{albumId:song.albumId}),{})
 assert.equal(list('starred')[0].id,song.albumId)
 assert.deepEqual(run('unstar',{albumId:song.albumId}),{})
 assert.ok(!list('newest',10).some(a=>a.starred))
 assert.deepEqual(run('setRating',{id:song.albumId,rating:5}),{})
 assert.equal(list('highest')[0].userRating,5)
 const n=reads()
 assert.deepEqual(run('scrobble',{id:song.id}),{})
 assert.equal(list('recent')[0].id,song.albumId)
 assert.equal(list('frequent')[0].playCount,1)
 assert.ok(reads()-n<10)
})

test('random albums reuse eligible online groups but draw a fresh page',t=>{
 const {run,reads}=fixture(t)
 const charts=[{id:'discovery',tracks:[]}]
 const list=()=>run('getAlbumList2',{type:'random',size:4},charts).albumList2.album
 const random=t.mock.method(Math,'random',()=>0)
 const one=list()
 const n=reads()
 random.mock.mockImplementation(()=>.99)
 const two=list()
 assert.notDeepEqual(one,two)
 assert.equal(reads(),n)
})

test('album and artist browsing does not wait for remote charts',async t=>{
 const {loadWorker}=await import('../scripts/load-worker.mjs')
 const {default:worker}=await loadWorker()
 const {db}=fixture(t)
 let fetched=0
 const panel={binding:()=>null,lxStreamEnabled:true,lxCachedCharts:()=>[],lxCharts:async()=>{fetched++;return []}}
 for(const action of ['getAlbumList2','getArtists']){
  const res=await worker.fetch(new Request('https://bench.test/rest/'+action+'?u=lx&p=demo&f=json'),{MUSIC_PASS:'demo',collections:db,panel})
  assert.equal((await res.json())['subsonic-response'].status,'ok')
 }
 assert.equal(fetched,0)
})
