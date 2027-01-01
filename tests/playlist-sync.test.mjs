import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {syncPlaylistBatch} from '../src/providers/playlist-sync.js'
import {importPlaylistBatch} from '../src/providers/netease-batches.js'

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
const ids=n=>Array.from({length:n},(_,i)=>String(i+1))
const local=id=>'lx-'+id
const song=id=>({id,name:'Fixture'+id,ar:[{name:'Artist'}],dt:180000,al:{picUrl:'http://example.test/'+id}})
function existing(source,slots){
 const entries=slots.filter(Boolean)
 return {entries:JSON.stringify(entries),importKey:'wy:123:'+digest(source)+':'+digest(entries)+':'+slots.map(x=>x?'1':'0').join('')}
}
function create(source){
 let active=0
 const fixture={
  source,queries:[],details:[],miss:new Set(),peak:0,
  async readJson(raw){
   const url=new URL(raw)
   if(url.pathname.endsWith('/playlist/detail')){
    assert.equal(url.searchParams.get('id'),'123')
    return {code:200,playlist:{id:123,name:'Fixture list',trackCount:fixture.source.length,
     tracks:fixture.source.slice(0,2).map(song),trackIds:fixture.source.map(id=>({id})),...fixture.patch}}
   }
   assert.ok(url.pathname.endsWith('/song/detail'))
   const wanted=JSON.parse(url.searchParams.get('c')).map(row=>String(row.id))
   fixture.details.push([...wanted])
   return {songs:wanted.reverse().map(song)}
  },
  async search(q,providers){
   assert.deepEqual(providers,['kw','tx','kg'])
   const id=q.match(/^Fixture(\d+) Artist$/)[1]
   fixture.queries.push(id)
   fixture.peak=Math.max(fixture.peak,++active)
   await Promise.resolve()
   active--
   return fixture.miss.has(id)?[]:[{title:'Fixture'+id+' (Live)',artist:'Artist',source:'kw',sourceId:'wrong'},
    {title:'Fixture'+id,artist:'Artist',source:'tx',sourceId:id,duration:180}]
  }
 }
 return fixture
}
function finish(batch){
 return batch.finish(batch.hits.map(hit=>local(hit.track.sourceId)))
}

test('sync checkpoints are JSON-only, bounded and never expose partial playlist entries',async()=>{
 const source=ids(21),f=create(source)
 f.miss.add('2')
 const first=await syncPlaylistBatch('123',{},f)
 assert.equal(first.name,'Fixture list')
 assert.equal(first.total,21)
 assert.equal(first.hits[0].coverUrl,'https://example.test/1')
 assert.equal(f.peak,3)
 assert.equal(f.queries.length,9)
 assert.deepEqual(f.details,[source.slice(2,9)])
 const a=finish(first)
 assert.deepEqual([a.processed,a.matched,a.saved,a.entries,a.importKey],[9,8,null,null,null])
 assert.ok(a.pending)
 assert.doesNotMatch(JSON.stringify(a.pending),/Fixture|https:|Artist/)
 const progress=JSON.parse(JSON.stringify(a.pending))
 const next=await import('../src/providers/playlist-sync.js?cold')
 const b=finish(await next.syncPlaylistBatch('123',{pending:progress},f))
 assert.deepEqual([b.processed,b.matched,b.entries],[18,17,null])
 assert.deepEqual(a.pending,progress)
 const c=finish(await next.syncPlaylistBatch('123',{pending:b.pending},f))
 const slots=source.map(id=>id==='2'?null:local(id))
 assert.deepEqual(c,{matched:20,processed:21,pending:null,saved:{ids:source,slots},...existing(source,slots)})
 assert.deepEqual(f.queries,source)
 f.miss.clear()
 f.queries=[]
 const retry=finish(await syncPlaylistBatch('123',{saved:c.saved,existing:c},f))
 assert.deepEqual(f.queries,['2'])
 assert.deepEqual(JSON.parse(retry.entries),source.map(local))
 f.queries=[]
 const repeated=finish(await syncPlaylistBatch('123',{saved:retry.saved,existing:retry},f))
 assert.deepEqual(retry,repeated)
 assert.deepEqual(f.queries,[])
})

test('sync aligns occurrences after additions, removals and reordering without rematching known recordings',async()=>{
 const saved={ids:['1','2','3','2'],slots:['lx-one','lx-a','lx-three','lx-b']}
 const f=create(['2','4','1','4','2','1','2'])
 const batch=await syncPlaylistBatch('123',{saved,existing:existing(saved.ids,saved.slots)},f)
 assert.deepEqual(f.queries,['4'])
 const result=finish(batch)
 assert.deepEqual(JSON.parse(result.entries),['lx-a','lx-4','lx-one','lx-b'])
 assert.deepEqual(result.saved.slots,['lx-a','lx-4','lx-one','lx-4','lx-b','lx-one','lx-a'])
 assert.equal(result.matched,7)
 assert.deepEqual(saved.slots,['lx-one','lx-a','lx-three','lx-b'])
})

test('sync compacts old duplicate local IDs and reuses their source matches after a reorder',async()=>{
 const saved={ids:['1','2','3'],slots:['lx-shared','lx-other','lx-shared']}
 const f=create(saved.ids)
 const result=finish(await syncPlaylistBatch('123',{saved,existing:existing(saved.ids,saved.slots)},f))
 assert.deepEqual(JSON.parse(result.entries),['lx-shared','lx-other'])
 assert.equal(result.importKey,existing(saved.ids,['lx-shared','lx-other',null]).importKey)
 assert.equal(result.matched,3)
 f.source=['2','3']
 const next=finish(await syncPlaylistBatch('123',{saved:result.saved,existing:result},f))
 assert.deepEqual(JSON.parse(next.entries),['lx-other','lx-shared'])
 assert.deepEqual(f.queries,[])
})

test('reimport repairs duplicate local IDs even if all positions were matched previously',async()=>{
 const f=create(ids(3))
 let row=existing(f.source,['lx-shared','lx-other','lx-shared'])
 const store={load:()=>row,save:({assemble})=>{row=assemble([]);return true}}
 const result=await importPlaylistBatch('123',null,{...f,store})
 assert.equal(result.ok,true)
 assert.deepEqual(row,existing(f.source,['lx-shared','lx-other',null]))
 assert.deepEqual(f.queries,[])
})

test('a previously imported public playlist can be subscribed to without losing manual edits',async()=>{
 const previous=existing(ids(3),['lx-saved',null,'lx-third'])
 const f=create(ids(4))
 const result=finish(await syncPlaylistBatch('123',{existing:previous},f))
 assert.deepEqual(f.queries,['2','4'])
 assert.deepEqual(result.saved.slots,['lx-saved','lx-2','lx-third','lx-4'])
 f.queries=[]
 for(const edited of [
  {...previous,entries:'["lx-saved"]'},
  {...previous,entries:'not json'},
  {...previous,importKey:previous.importKey.replace(/101$/,'111')},
  {...previous,importKey:previous.importKey.replace('wy:123:', 'wy:999:')},
  {...previous,importKey:null}
 ])await assert.rejects(syncPlaylistBatch('123',{existing:edited},f),{message:'SYNC_EDITED'})
 assert.deepEqual(f.queries,[])
})

test('an interrupted sync cannot overwrite local data with a mixture of two source orders',async()=>{
 const f=create(ids(10))
 const a=finish(await syncPlaylistBatch('123',{},f))
 f.source.reverse()
 await assert.rejects(syncPlaylistBatch('123',{pending:a.pending},f),{message:'SYNC_CHANGED'})
 assert.deepEqual(f.queries,ids(9))
})

test('empty, private, partial or failed upstreams cannot publish a truncated playlist',async()=>{
 const saved={ids:['10'],slots:['lx-old']}
 const f=create(ids(3))
 for(const [patch,error] of [
  [{privacy:10},'SYNC_PRIVATE'],[{id:456},'NETEASE_UNAVAILABLE'],
  [{trackCount:10},'SYNC_INCOMPLETE'],[{trackCount:10001},'SYNC_TOO_LARGE']
 ]){
  f.patch=patch
  await assert.rejects(syncPlaylistBatch('123',{saved},f),{message:error})
 }
 delete f.patch
 f.source=[]
 await assert.rejects(syncPlaylistBatch('123',{saved},f),{message:'SYNC_EMPTY'})
 f.source=ids(3)
 await assert.rejects(syncPlaylistBatch('not-an-id',{saved},f),{message:'INVALID_PLAYLIST'})
 await assert.rejects(syncPlaylistBatch('123',{saved},{...f,readJson:async()=>{throw Error('private upstream text')}}),{message:'NETEASE_UNAVAILABLE'})
 await assert.rejects(syncPlaylistBatch('123',{saved},{...f,search:async()=>{throw Error('private upstream text')}}),{message:'NETEASE_UNAVAILABLE'})
 f.miss=new Set(f.source)
 await assert.rejects(async()=>finish(await syncPlaylistBatch('123',{saved},f)),{message:'SYNC_UNMATCHED'})
 assert.deepEqual(saved,{ids:['10'],slots:['lx-old']})
})

test('sync validates the local ID mapping and checkpoint before continuing',async()=>{
 const f=create(ids(11))
 const batch=await syncPlaylistBatch('123',{},f)
 assert.throws(()=>batch.finish([]),{message:'SYNC_INVALID'})
 assert.throws(()=>batch.finish(batch.hits.map(()=>null)),{message:'SYNC_INVALID'})
 const a=finish(batch)
 const queries=f.queries.length
 for(const patch of [{id:'456'},{slots:[]},{offset:-1},{offset:11}])
  await assert.rejects(syncPlaylistBatch('123',{pending:{...a.pending,...patch}},f),{message:'SYNC_INVALID'})
 assert.equal(f.queries.length,queries)
})

test('legacy manual markers and local edits are checked even while a subscription is active',async()=>{
 const f=create(ids(2))
 const original=finish(await syncPlaylistBatch('123',{},f))
 const modified={...original,entries:'["lx-2","lx-1"]'}
 for(const current of [modified,existing(ids(2),['lx-2','lx-1'])]){
  await assert.rejects(syncPlaylistBatch('123',{saved:original.saved,existing:current},f),{message:'SYNC_EDITED'})
 }
 const reordered=create(['2','1'])
 const adopted=finish(await syncPlaylistBatch('123',{existing:original},reordered))
 assert.deepEqual(adopted.saved.slots,['lx-2','lx-1'])
 assert.deepEqual(reordered.queries,['2','1'])
})

test('fresh refreshes skip stale public caches, including the last continued batch',async()=>{
 const f=create(ids(20))
 let reads=0
 const read=f.readJson
 f.readJson=async url=>{if(url.includes('/playlist/detail'))reads++;return read(url)}
 const first=finish(await syncPlaylistBatch('123',{},f))
 const next=finish(await syncPlaylistBatch('123',{pending:first.pending},f))
 assert.equal(reads,1)
 f.source.reverse()
 await assert.rejects(syncPlaylistBatch('123',{pending:next.pending},f),{message:'SYNC_CHANGED'})
 assert.equal(reads,2)
 const again=finish(await syncPlaylistBatch('123',{},f))
 assert.equal(reads,3)
 assert.equal(again.pending.slots[0],'lx-20')
})

test('sync supports order-only updates at the 10,000-song limit using only ID state',async()=>{
 const old=ids(10000),slots=old.map(id=>'lx-'+digest([id]))
 const f=create(old.slice().reverse())
 const batch=await syncPlaylistBatch('123',{saved:{ids:old,slots},existing:existing(old,slots)},f)
 const done=finish(batch)
 assert.equal(batch.hits.length,0)
 assert.equal(done.processed,10000)
 assert.deepEqual(done.saved.slots,slots.slice().reverse())
 assert.ok(Buffer.byteLength(JSON.stringify(done.saved))<600000)
 assert.ok(done.importKey.length<=10100)
 assert.deepEqual(f.queries,[])
 assert.deepEqual(f.details,[])
})

test('duplicate positions survive a detail-only upstream, while invalid or incomplete IDs never replace old entries',async()=>{
 const f=create(['5','5','6'])
 f.patch={trackIds:undefined,tracks:f.source.map(song)}
 const result=finish(await syncPlaylistBatch('123',{},f))
 assert.deepEqual(result.saved.slots,['lx-5','lx-5','lx-6'])
 assert.deepEqual(JSON.parse(result.entries),['lx-5','lx-6'])
 f.patch={trackIds:[{id:'5'},{id:'unreadable'},{id:'6'}],trackCount:2}
 await assert.rejects(syncPlaylistBatch('123',{saved:result.saved},f),{message:'SYNC_INCOMPLETE'})
})

test('partial search failures can be retried from the same immutable checkpoint',async()=>{
 const f=create(ids(13))
 const first=finish(await syncPlaylistBatch('123',{},f))
 const state={pending:structuredClone(first.pending)}
 const search=q=>q.startsWith('Fixture11 ')?Promise.reject(Error('fixture')):f.search(q,['kw','tx','kg'])
 await assert.rejects(syncPlaylistBatch('123',state,{...f,search}),{message:'NETEASE_UNAVAILABLE'})
 assert.deepEqual(state.pending,first.pending)
 const done=finish(await syncPlaylistBatch('123',state,f))
 assert.deepEqual(done.saved.slots,f.source.map(local))
})
