import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync,StatementSync} from 'node:sqlite'
import {collection} from '../src/library/collection.mjs'
import {mergeSearchRows} from '../src/providers/merge-tracks.js'

const song={source:'wy',sourceId:'7',title:'春天',artist:'小组',album:'四季',duration:180,refs:{wyId:'7'}}
const kw={...song,source:'kw',sourceId:'8',duration:183,refs:{rid:'8'}}
const tx={...song,source:'tx',sourceId:'q',refs:{mid:'q',numericId:'9'}}
const yes=()=>true

function setup(t,tracks=[song],file=':memory:',sharedFallbacks){
 const c=collection(file,{sharedFallbacks})
 t.after(()=>c.close())
 c.importLists([{name:'春季',favorite:true,tracks}])
 const [list]=c.backup.read().playlists
 return {c,store:c.fallbackFill,list,id:list.entries[0]}
}

test('plan counts unique saved LX songs in order and only queues searchable uncovered songs',t=>{
 const {c,store,list,id}=setup(t,[song,song,{...song,sourceId:'2',alts:[kw]},
  {...song,sourceId:'3',artist:''},{...song,sourceId:'4',duration:0},
  {...song,sourceId:'5',title:'token secret'},{...song,sourceId:'6',title:'秋天'}])
 c.handle('createPlaylist',new URLSearchParams({name:'本地',songId:'local-1'}),[{id:'local-1'}],'POST')
 const local=c.backup.read().playlists[1]
 assert.deepEqual(store?.lists(),[{id:list.id,name:'春季'},{id:local.id,name:'本地'}])
 assert.deepEqual(store.plan('missing'),null)
 assert.deepEqual(store.plan(local.id),{total:0,covered:0,ids:[]})
 assert.deepEqual(store.plan(list.id),{total:6,covered:1,ids:[id,list.entries[6]]})
})

test('fill leaves the account backup untouched, expands merged search results and immediately supersedes transient cache',async t=>{
 const {c,store,list,id}=setup(t,[song,song])
 c.previewPlaylist([song])
 c.handle('getPlaylists',new URLSearchParams(),[],'GET')
 assert.equal(c.identify(id).alts,undefined)
 const before=c.backup.read()
 const search=async (query,sources)=>{
  assert.equal(query,'春天 小组')
  assert.deepEqual(sources,['kw','tx'])
  return mergeSearchRows([{...kw,coverUrl:'https://example.org/img'},tx])
 }
 assert.equal(await store.fill(list.id,id,search,['wy','kw','kw','constructor','tx'],yes),'added')
 assert.deepEqual(c.identify(id).alts,[kw,tx])
 assert.deepEqual(c.backup.read(),before)
 assert.deepEqual(store.plan(list.id),{total:1,covered:1,ids:[]})
 assert.equal(await store.fill(list.id,id,assert.fail,['kw'],yes),'skipped')
})

test('fill skips ambiguity per provider and rejects incompatible recordings',async t=>{
 const {c,store,list,id}=setup(t)
 const ambiguous=[kw,{...kw,sourceId:'99',refs:{rid:'99'}}]
 for(const rows of [[song,tx],ambiguous,[{...kw,title:'春天 (Live)'},{...kw,duration:186},
  {...kw,duration:0},{...kw,artist:'别人'},{...kw,artist:'小组、合唱团'}]]){
  assert.equal(await store.fill(list.id,id,async()=>rows,['kw'],yes),'unmatched')
  assert.equal(c.identify(id).alts,undefined)
 }
 assert.equal(await store.fill(list.id,id,async()=>[...ambiguous,tx,tx],['kw','tx'],yes),'added')
 assert.deepEqual(c.identify(id).alts,[tx])
})

test('fill propagates search failures and rechecks permissions and current membership after search',async t=>{
 const {c,store,list,id}=setup(t)
 const fill=(search,allowed=yes)=>store.fill(list.id,id,search,['kw'],allowed)
 await assert.rejects(fill(async()=>{throw Error('offline')}),/offline/)
 let permitted=true
 assert.equal(await fill(async()=>{permitted=false;return [kw]},()=>permitted),'skipped')
 assert.equal(await fill(async()=>{
  c.handle('updatePlaylist',new URLSearchParams({playlistId:list.id,songIndexToRemove:'0'}),[],'POST')
  return [kw]
 }),'skipped')
 assert.equal(await fill(assert.fail),'skipped')
 assert.equal(c.identify(id).alts,undefined)
})

test('fill does not overwrite concurrent metadata, refs or alternatives',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-fill-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'user.db')
 const {c,store,list,id}=setup(t,[song],file)
 const other=new DatabaseSync(file)
 t.after(()=>other.close())
 const fill=fn=>store.fill(list.id,id,async()=>{await fn();return [kw]},['kw'],yes)
 assert.equal(await fill(()=>other.exec("UPDATE lx_tracks SET duration=181")),'skipped')
 assert.equal(await fill(()=>other.exec("UPDATE lx_identifiers SET extra=json_set(extra,'$.albumId','88')")),'skipped')
 assert.equal(await fill(()=>store.fill(list.id,id,async()=>[tx],['tx'],yes)),'skipped')
 assert.deepEqual(c.identify(id).refs,{wyId:'7',albumId:'88'})
 assert.deepEqual(c.identify(id).alts,[tx])
})

test('a subscription publishing the same track retains the saved alternative',async t=>{
 const {c,store,list,id}=setup(t,[{...song,refs:undefined}])
 assert.equal(await store.fill(list.id,id,async()=>[kw],['kw'],yes),'added')
 const s=c.subscriptions
 await s.add('42')
 const job=await s.claim('42')
 const summary={...job.summary,playlistId:'pl-42',lastSync:new Date().toISOString()}
 assert.ok(await s.save(job,summary,{},{
  entries:JSON.stringify([id]),importKey:'wy:42:published',tracks:[s.snapshot({track:song})]
 }))
 assert.deepEqual(c.identify(id).alts,[kw])
})

test('priority plan interleaves stars with recent and frequent plays and stays within 500 saved songs',async t=>{
 const {c,store,id}=setup(t)
 const tracks=Array.from({length:510},(_,i)=>({...song,sourceId:String(i+100)}))
 c.importLists([{name:'更多',tracks}])
 const ids=c.backup.read().playlists[1].entries
 const p=new URLSearchParams()
 for(const i of [0,0,...ids.keys()]){
  p.append('id',ids[i])
  p.append('time',String(i+1))
 }
 assert.deepEqual(c.handle('scrobble',p,[],'POST'),{})
 const plan=store.plan('')
 assert.equal(plan.total,500)
 assert.equal(new Set(plan.ids).size,500)
 assert.deepEqual(plan.ids.slice(0,3),[id,ids[509],ids[0]])
 assert.equal(await store.fill('',ids[1],assert.fail,['kw'],yes),'skipped')
 assert.equal(await store.fill('',ids[509],async()=>[kw],['kw'],yes),'added')
 assert.equal(await store.fill('',id,async()=>{
  c.handle('unstar',new URLSearchParams({id}),[],'POST')
  return [kw]
 },['kw'],yes),'skipped')
 assert.equal(store.plan('').covered,1)
})

test('successful playback learns only for unchanged saved songs and retains the result after restart',t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-learn-'))
 const file=join(dir,'library.db')
 const c=collection(file)
 try{
  c.importLists([{name:'春季',tracks:[song]}])
  const [other]=c.previewPlaylist([{...song,sourceId:'other'}])
  const row=c.identify(c.backup.read().tracks[0].id)
  const store=c.fallbackFill
  assert.equal(store.remember(other,kw),false)
  assert.equal(store.remember({...row,sourceId:'no'},kw),false)
  assert.equal(store.remember({...row,title:'曾经的名字'},kw),false)
  assert.equal(store.remember(row,{...kw,title:'春天 (Live)'}),false)
  assert.equal(store.remember(row,{...kw,refs:{...kw.refs,_alts:[tx]},url:'https://example.org'}),true)
  assert.equal(store.remember(row,kw),false)
  assert.equal(store.remember(row,tx),false)
  assert.deepEqual(c.identify(row.id).alts,[kw])
 }finally{c.close()}
 const again=collection(file)
 t.after(()=>{again.close();rmSync(dir,{recursive:true,force:true})})
 const [saved]=again.backup.read().tracks
 assert.deepEqual(saved.refs,song.refs)
 assert.deepEqual(again.identify(saved.id).alts,[kw])
})

test('learned alternatives stay out of browse bindings and do not invalidate warmed snapshots',async t=>{
 const {c,store,list,id}=setup(t)
 const bind=row=>{assert.equal(row.alts,undefined);return null}
 const view=action=>c.handle(action,new URLSearchParams(),[],'GET',null,bind)
 view('getPlaylists')
 view('getArtists')
 assert.equal(await store.fill(list.id,id,async()=>[kw],['kw'],yes),'added')
 const read=StatementSync.prototype.all,reads=[]
 t.mock.method(StatementSync.prototype,'all',function(...args){
  if(/\b(?:lx_tracks|playlists)\b/.test(this.sourceSQL))reads.push(this.sourceSQL)
  return read.apply(this,args)
 })
 view('getPlaylists')
 view('getArtists')
 assert.deepEqual(reads,[])
 assert.deepEqual(c.identify(id).alts,[kw])
})

test('plan reads recordings and learned alternatives in bulk, then reuses list membership for each song',async t=>{
 const {store,list}=setup(t,Array.from({length:40},(_,i)=>({...song,sourceId:String(i+1)})))
 const get=StatementSync.prototype.get,reads=[]
 t.mock.method(StatementSync.prototype,'get',function(...args){
  if(/\b(?:lx_tracks|playlists|lx_fallbacks)\b/.test(this.sourceSQL))reads.push(this.sourceSQL)
  return get.apply(this,args)
 })
 assert.deepEqual(store.plan(list.id).ids,list.entries)
 assert.ok(reads.length<=1)
 for(const id of list.entries.slice(0,3)){
  assert.equal(await store.fill(list.id,id,async()=>[kw],['kw'],yes),'added')
 }
 assert.equal(reads.filter(q=>q.includes('playlists')).length,1)
 assert.equal(store.plan(list.id).covered,3)
})

test('same Kugou id with different recordings is ambiguous, including within a merged result',async t=>{
 const {c,store,id,list}=setup(t)
 const kg={...song,source:'kg',sourceId:'42',refs:{hash:'A'.repeat(32)}}
 const rows=mergeSearchRows([kg,{...kg,refs:{hash:'B'.repeat(32)}}])
 assert.equal(await store.fill(list.id,id,async()=>rows,['kg'],yes),'unmatched')
 assert.equal(c.identify(id).alts,undefined)
})

test('a saved fallback takes precedence when merged with learned alternatives',async t=>{
 const {c,store,list,id}=setup(t)
 assert.equal(store.remember(c.identify(id),kw),true)
 c.importLists([{name:'已有备用',tracks:[{...song,alts:[tx]}]}])
 assert.deepEqual(c.identify(id).alts,[tx,kw])
 assert.equal(await store.fill(list.id,id,assert.fail,['kw'],yes),'skipped')
})

test('a single enabled provider never consumes idle quota on its own catalog',t=>{
 const {store,list,id}=setup(t)
 assert.deepEqual(store.plan(list.id,['wy']).ids,[])
 assert.deepEqual(store.plan(list.id,['wy','kw']).ids,[id])
})

const sharedRow=(id,changes={})=>({id,source:'wy',sourceId:'7',title:'春天',artist:'小组',
 album:'别人的专辑',duration:180,extra:null,learned:JSON.stringify([kw]),...changes})

test('shared playback only borrows safe provider identifiers for saved tracks without local alternatives',t=>{
 const calls=[]
 const imported={...tx,artist:'小组 (备注)',album:'私人专辑',url:'https://example.org',
  refs:{...tx.refs,mediaMid:'secret-key',cookie:'private',albumId:'19',_alts:[song]}}
 const read=ids=>{
  calls.push(ids)
  return new Map(ids.map(id=>[id,[sharedRow(id,{extra:JSON.stringify({_alts:[imported]})})]]))
 }
 const {c,list,id}=setup(t,[song,{...song,sourceId:'2',alts:[kw]}],':memory:',read)
 const [temp]=c.previewPlaylist([{...song,sourceId:'3'}])
 assert.equal(c.identify(temp.id).alts,undefined)
 assert.deepEqual(c.identify(list.entries[1]).alts,[kw])
 assert.deepEqual(calls,[])
 assert.deepEqual(c.identify(id).alts,[tx,{...kw,duration:180}])
 assert.deepEqual(calls,[[id]])
 assert.deepEqual(c.backup.read().tracks[0].refs,{wyId:'7'})
})

test('a mismatched primary, unsafe provider identifiers, or conflicting recordings cannot supply shared playback',t=>{
 let rows
 const {c,id}=setup(t,[song],':memory:',ids=>new Map([[ids[0],rows]]))
 const bad=[{id:'lx-other'},{source:'tx'},{sourceId:'6'},{title:'春天 (Live)'},{artist:'小组、另一个人'},
  {duration:175},{duration:186},{duration:0},{extra:'malformed'}]
 const invalid=[{...kw,source:'custom'},{...kw,sourceId:'https://example.org'},{...kw,sourceId:'abc'},
  {...kw,refs:{rid:'72'}},{...kw,duration:0},{...kw,artist:'小组、另一个人'},
  {...tx,sourceId:'secretToken',refs:{}},{...tx,source:'mg',sourceId:'sk-danger',refs:{}},
  {...kw,source:'kg',refs:{hash:'bad'}}]
 rows=bad.map(change=>sharedRow(id,change)).concat(sharedRow(id,{learned:JSON.stringify(invalid)}))
 assert.equal(c.identify(id).alts,undefined)
 rows=[null,sharedRow(id,{learned:'malformed'}),sharedRow(id),sharedRow(id,{learned:JSON.stringify([
  {...kw,sourceId:'88',refs:{rid:'88'}},tx
 ])})]
 assert.deepEqual(c.identify(id).alts,[tx])
})

test('Kugou primary hashes must match and shared playback tolerates callback errors',t=>{
 const kg={...song,source:'kg',sourceId:'10',refs:{hash:'A'.repeat(32)}}
 let hash
 const {c,id}=setup(t,[kg],':memory:',ids=>{
  if(!hash)throw Error('unavailable')
  return new Map([[ids[0],[sharedRow(ids[0],{source:'kg',sourceId:'10',extra:JSON.stringify({hash})})]]])
 })
 assert.equal(c.identify(id).alts,undefined)
 hash='B'.repeat(32)
 assert.equal(c.identify(id).alts,undefined)
 hash='a'.repeat(32)
 assert.deepEqual(c.identify(id).alts,[{...kw,duration:180}])
})

test('plan looks up all and only uncovered saved IDs in one batch and falls back after a peer error',t=>{
 const requests=[]
 let offline=false
 const read=ids=>{
  requests.push(ids)
  if(offline)throw Error('unavailable')
  return new Map([[ids[0],[sharedRow(ids[0])]]])
 }
 const {store,list,id}=setup(t,[song,song,{...song,sourceId:'8',alts:[kw]},{...song,sourceId:'9'}],':memory:',read)
 const last=list.entries[3]
 assert.deepEqual(store.plan(list.id),{total:3,covered:2,ids:[last]})
 assert.deepEqual(requests,[[id,last]])
 offline=true
 assert.deepEqual(store.plan(list.id),{total:3,covered:1,ids:[id,last]})
})

test('a peer gaining a match during a search prevents a write and borrowed IDs never become local state',async t=>{
 const peers=new Map()
 const {c,store,list,id}=setup(t,[song],':memory:',()=>peers)
 const result=await store.fill(list.id,id,async()=>{
  peers.set(id,[sharedRow(id)])
  return [tx]
 },['kw','tx'],yes)
 assert.equal(result,'skipped')
 const row=c.identify(id)
 assert.equal(await store.fill(list.id,id,assert.fail,['kw'],yes),'skipped')
 assert.equal(store.remember(row,row.alts[0]),false)
 peers.clear()
 assert.equal(store.remember(row,row.alts[0]),false)
 assert.equal(c.identify(id).alts,undefined)
 assert.deepEqual(c.readFallbacks([id]),[])
})
