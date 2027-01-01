import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync,StatementSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {collection} from '../src/library/collection.mjs'
import {defaultRecommendations} from '../src/shared/recommendations.js'

const track=n=>({source:'kw',sourceId:String(n),title:'Song '+n,artist:'Band',duration:n,refs:{rid:String(n)}})
function open(t,options,file=':memory:'){
 const db=collection(file,options)
 t.after(()=>db.close())
 return db
}
function lists(db,{files=[],bind,charts,display,pool,settings}={}){
 return db.handle('getPlaylists',new URLSearchParams(),files,'GET',null,bind,charts,display,pool,settings).playlists.playlist
}
// Count real rows crossing the SQLite boundary, without timing thresholds.
function countReads(t){
 const reads=[]
 const original=StatementSync.prototype.all
 t.mock.method(StatementSync.prototype,'all',function(...args){
  const rows=original.apply(this,args)
  if(/\b(?:lx_tracks|playlists|discovery_stats|discovery_marks|stars)\b/i.test(this.sourceSQL))reads.push(rows.length)
  return rows
 })
 return reads
}

test('summaries skip unlisted imports, retain duplicate durations and reuse reads across playback',t=>{
 const db=open(t,{username:'alice'})
 db.saveSearchedPlaylist('old',{name:'Short',tracks:Array.from({length:500},(_,i)=>track(i+1))})
 db.saveSearchedPlaylist('old',{name:'Short',tracks:[track(1),track(2),track(1)]})
 const ids=[]
 const bind=row=>{ids.push(row.sourceId);return row.sourceId==='2'?{duration:9,coverArt:'art'}:null}
 const reads=countReads(t)
 const [first]=lists(db,{bind})
 assert.deepEqual(ids.sort(),['1','2'])
 assert.equal(first.songCount,3)
 assert.equal(first.duration,11)
 assert.equal(first.coverArt,'art')
 assert.equal(first.entry,undefined)
 assert.equal(first.owner,'alice')
 assert.ok(Math.max(...reads)<=2)
 first.name='client mutation'
 db.handle('scrobble',new URLSearchParams({id:'local-1'}),[{id:'local-1'}],'POST')
 reads.length=0
 const [again]=lists(db,{bind})
 assert.deepEqual(reads,[])
 assert.equal(again.name,'Short')
 assert.equal(again.duration,11)
 const [newBinding]=lists(db,{bind:()=>({duration:7,coverArt:'other'})})
 assert.equal(newBinding.duration,21)
 assert.equal(newBinding.coverArt,'other')
 const [local]=lists(db,{files:[{id:'local-2',sourceKey:'kw_2',duration:4,coverArt:'local-cover'}]})
 assert.equal(local.duration,6)
 assert.equal(local.coverArt,'local-cover')
})

test('large imports reuse the snapshot while resolving fresh bindings with stored identifiers',t=>{
 const db=open(t,{})
 const album='A'.repeat(128)
 const tracks=Array.from({length:51000},(_,i)=>({...track(i+1),album,duration:180}))
 tracks[0].alts=[{source:'wy',sourceId:'901',title:'Song 1',artist:'Band',duration:180}]
 db.importLists([{name:'Large',tracks}])
 const [first]=lists(db)
 assert.equal(first.songCount,51000)
 assert.equal(first.duration,51000*180)
 const reads=countReads(t)
 const bind=row=>row.source==='kw'&&row.refs.rid==='1'&&row.alts?.[0].sourceId==='901'&&row.album===album
   ?{duration:181,coverArt:'new-art'}:null
 const [again]=lists(db,{bind})
 assert.equal(again.duration,first.duration+1)
 assert.equal(again.coverArt,'new-art')
 assert.deepEqual(reads,[])
})

test('oversized lists with repeated short IDs render without retaining the entry array',t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-summary-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'music.db')
 const db=open(t,{},file)
 db.importLists([{name:'Repeated',tracks:[]}])
 const other=new DatabaseSync(file)
 try{other.prepare('UPDATE playlists SET entries=?').run(JSON.stringify(Array(250001).fill('local-x')))}finally{other.close()}
 const files=[{id:'local-x',duration:1}]
 assert.equal(lists(db,{files})[0].songCount,250001)
 const reads=countReads(t)
 assert.equal(lists(db,{files})[0].duration,250001)
 assert.ok(reads.includes(1))
})

test('cached lists refresh after same-connection edits, imports and external commits',t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-summary-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'music.db')
 const db=open(t,{},file)
 db.importLists([{name:'A',tracks:[track(7),track(9)]}])
 const [{id}]=lists(db)
 const reads=countReads(t)
 lists(db)
 assert.deepEqual(reads,[])
 db.handle('updatePlaylist',new URLSearchParams({id,name:'Changed',songIndexToRemove:0,public:'true'}),[],'POST')
 const [changed]=lists(db)
 assert.equal(changed.name,'Changed')
 assert.equal(changed.duration,9)
 assert.equal(changed.public,true)
 db.importLists([{name:'B',tracks:[]}])
 assert.deepEqual(lists(db).map(p=>p.name),['Changed','B'])
 const other=new DatabaseSync(file)
 try{other.prepare("UPDATE playlists SET name='External' WHERE id=?").run(id)}finally{other.close()}
 assert.equal(lists(db)[0].name,'External')
 db.handle('deletePlaylist',new URLSearchParams({id}),[],'POST')
 assert.deepEqual(lists(db).map(p=>p.name),['B'])
})

test('existing daily snapshots only resolve selected songs and stay separate from chart visibility',t=>{
 const db=open(t,{recommendations:true,username:'guest'})
 db.saveSearchedPlaylist('old',{name:'Empty',tracks:Array.from({length:90},(_,i)=>track(i+1))})
 db.saveSearchedPlaylist('old',{name:'Empty',tracks:[]})
 const settings={...defaultRecommendations,limit:2,personal:1}
 const chart={id:'chart-kw-hot',name:'Chart',tracks:[{...track(91),id:'lx-91'}]}
 const display={enabledCharts:[chart.id],includeChartsInPlaylists:true}
 let calls=0
 const bind=row=>{calls++;return {onlinePlayable:true,coverArt:row.id}}
 const options={bind,settings,display,charts:[chart]}
 const [,daily,roaming,hot]=lists(db,options)
 assert.equal(daily.songCount,2)
 assert.equal(daily.owner,'guest')
 assert.equal(roaming.songCount,2)
 assert.equal(hot.duration,91)
 calls=0
 display.includeChartsInPlaylists=false
 assert.deepEqual(lists(db,options).slice(1),[daily,roaming])
 assert.ok(calls>=2&&calls<=4)
 settings.limit=1
 assert.equal(lists(db,options)[1].songCount,1)
 settings.enabled=false
 assert.equal(lists(db,options).length,1)
})

test('an offline account with no files does not rescan unavailable songs for an empty daily mix',t=>{
 const db=open(t,{recommendations:true})
 db.saveSearchedPlaylist('old',{name:'Offline',tracks:Array.from({length:200},(_,i)=>track(i+1))})
 db.saveSearchedPlaylist('old',{name:'Offline',tracks:[track(3)]})
 const reads=countReads(t)
 assert.deepEqual(lists(db).map(p=>p.duration),[3])
 assert.ok(reads.every(n=>n<=1))
 const [,daily]=lists(db,{bind:row=>({onlinePlayable:true,coverArt:row.id})})
 assert.equal(daily.songCount,30)
 assert.equal(lists(db).length,1)
})

test('legacy NetEase lists expose one entry per ID and edit by visible position',t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-netease-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'db'),db=open(t,{},file)
 db.saveSearchedPlaylist('plsearch:wy:12',{name:'Imported',tracks:[track(1),track(1),track(2),track(3)]})
 const raw=new DatabaseSync(file)
 t.after(()=>raw.close())
 const {id,entries}=raw.prepare('SELECT id,entries FROM playlists').get()
 const ids=[...new Set(JSON.parse(entries))]
 const call=(op,params)=>db.handle(op,new URLSearchParams(params),[],'POST')
 raw.prepare("UPDATE playlists SET entries=?,importKey='wy:12:legacy'").run(JSON.stringify([ids[0],...ids]))
 const [summary]=lists(db)
 assert.equal(summary.songCount,3)
 assert.equal(summary.duration,6)
 const detail=()=>call('getPlaylist',{id}).playlist.entry.map(t=>t.id)
 assert.deepEqual(detail(),ids)
 call('updatePlaylist',{playlistId:id,songIndexToRemove:1})
 assert.deepEqual(detail(),[ids[0],ids[2]])
 assert.deepEqual(JSON.parse(entries),ids)
 call('updatePlaylist',{playlistId:id,songIdToAdd:ids[0]})
 assert.deepEqual(JSON.parse(raw.prepare('SELECT entries FROM playlists').get().entries),[ids[0],ids[2]])
})

test('NetEase summary and detail advertise the saved playlist cover independently of the first song',t=>{
 const db=open(t,{username:'alice'})
 const bind=row=>({onlinePlayable:true,coverArt:row.id})
 for(const key of ['wy:123:legacy','plsearch:wy:456']){
  db.saveSearchedPlaylist(key,{name:key,tracks:[track(1),track(2)]})
  const list=lists(db,{bind}).find(l=>l.name===key)
  assert.equal(list.coverArt,list.id)
  const detail=db.handle('getPlaylist',new URLSearchParams({id:list.id}),[],'GET',null,bind).playlist
  assert.equal(detail.coverArt,list.id)
  assert.equal(detail.entry[0].coverArt,detail.entry[0].id)
  assert.equal(db.playlistSourceId(list.id),key.includes('123')?'123':'456')
  assert.equal(open(t,{username:'bob'}).playlistSourceId(list.id),null)
 }
})
