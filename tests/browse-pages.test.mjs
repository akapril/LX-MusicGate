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
