import test from 'node:test'
import assert from 'node:assert/strict'
import {StatementSync} from 'node:sqlite'
import {collection} from '../src/library/collection.mjs'

const track=n=>({source:'kw',sourceId:String(n),title:'Song '+n,artist:'Band',duration:180})
function open(t){
 const db=collection(':memory:')
 t.after(()=>db.close())
 return db
}

test('scrobble validates saved IDs without loading unrelated tracks or decorating the catalog',t=>{
 const db=open(t)
 db.importLists([{name:'Saved',favorite:true,tracks:Array.from({length:300},(_,i)=>track(i))}])
 const [{id}]=db.previewPlaylist([track(1)])
 const reads=[],bindings=[]
 const all=StatementSync.prototype.all
 const spy=t.mock.method(StatementSync.prototype,'all',function(...args){
  const rows=all.apply(this,args)
  if(/\b(?:lx_tracks|stars|discovery_stats|discovery_marks)\b/.test(this.sourceSQL))reads.push(rows.length)
  return rows
 })
 const params=new URLSearchParams('id='+id+'&id[]='+id+'&time=2000&time[]=1000')
 const local=[{id:'local-1',sourceKey:'kw_1',duration:180}]
 assert.deepEqual(db.handle('scrobble',params,local,'POST',null,(row,file)=>{
  bindings.push(row.id)
  return file
 }),{})
 spy.mock.restore()
 assert.deepEqual(reads,[1])
 assert.equal(bindings.length,0)
 const {song}=db.handle('getSong',new URLSearchParams({id}),local,'GET')
 assert.equal(song.playCount,2)
 assert.equal(song.played,'1970-01-01T00:00:02.000Z')
 assert.equal(db.handle('getSong',new URLSearchParams({id:'local-1'}),local,'GET').song.playCount,undefined)
})

test('scrobble resolves only requested temporary tracks and preserves local, service and online counts',t=>{
 const db=open(t)
 db.importLists([{name:'Other',tracks:[track(90)]}])
 db.registerTracks([{...track(1),id:'lx-temp'},{...track(2),id:'lx-online'}])
 const local=[{id:'local-1',sourceKey:'kw_1',duration:180},{id:'svc-3',duration:180}]
 const charts=[{id:'chart-test',tracks:[{...track(3),id:'lx-chart'},{...track(4),id:'lx-unused'}]}]
 const bindings=[]
 const bind=(row,file)=>{
  bindings.push(row.id)
  return row.id==='lx-chart'?{id:'svc-3'}:file||{onlinePlayable:true}
 }
 const call=(action,query)=>db.handle(action,new URLSearchParams(query),local,'GET',null,bind,charts)
 assert.deepEqual(call('scrobble','id=lx-temp&id=lx-chart&id=lx-online&id[]=lx-temp'),{})
 assert.deepEqual(bindings.sort(),['lx-chart','lx-online','lx-temp'])
 assert.equal(call('getSong','id=local-1').song.playCount,2)
 assert.equal(call('getSong','id=svc-3').song.playCount,1)
 assert.equal(call('getSong','id=lx-online').song.playCount,1)
 assert.deepEqual(db.adapterTracks().map(row=>row.sourceId),['90'])
})

test('scrobble rejects invalid batches atomically and announces local playback without counting it',t=>{
 const db=open(t)
 const local=[{id:'local-1',duration:180}]
 const call=(query,method='POST')=>db.handle('scrobble',new URLSearchParams(query),local,method)
 assert.equal(call('id=local-1&id=missing').error.code,70)
 assert.equal(call('id=local-1&time=1&time=2').error.code,10)
 assert.equal(call('id=local-1','HEAD').error.code,10)
 assert.deepEqual(call('id[]=local-1&submission=false&c=mobile'),{})
 const [now]=db.handle('getNowPlaying',new URLSearchParams(),local,'GET').nowPlaying.entry
 assert.equal(now.id,'local-1')
 assert.equal(now.playerName,'mobile')
 assert.equal(now.playCount,undefined)
})

test('a temporary binding must resolve to an existing catalog ID before any play is counted',t=>{
 const db=open(t)
 db.importLists([{name:'Saved',tracks:[track(7)]}])
 const [{id}]=db.adapterTracks()
 db.registerTracks([{...track(9),id:'lx-hit'}])
 const params=new URLSearchParams('id=lx-hit&id[]=lx-hit')
 const play=target=>db.handle('scrobble',params,[],'POST',null,()=>({id:target}))
 assert.equal(play('svc-missing').error.code,70)
 assert.deepEqual(play(id),{})
 assert.equal(db.handle('getSong',new URLSearchParams({id}),[],'GET').song.playCount,2)
 assert.deepEqual(params.getAll('id[]'),['lx-hit'])
})
