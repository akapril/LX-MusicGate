import test from 'node:test'
import assert from 'node:assert/strict'
import {collection} from '../src/library/collection.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'

test('scan counts stay current without binding tracks or awaiting remote charts',async t=>{
 const db=collection(':memory:')
 t.after(()=>db.close())
 const song={title:'Test',artist:'a',source:'wy',sourceId:'1'}
 db.saveSearchedPlaylist('a',{name:'test',tracks:[song]})
 const chart={id:'chart-test',tracks:[song,{...song,sourceId:'2',title:'Other'}]}
 const {default:worker}=await loadWorker()
 let loaded=0,bindings=0,refreshes=0
 const panel={lxStreamEnabled:true,display:{enabledCharts:[chart.id]},lxCharts:()=>{loaded++;return [chart]},
  lxCachedCharts:()=>[chart],binding:()=>()=>{bindings++},discoveryPool:()=>({tracks:chart.tracks})}
 const localLibrary={tracks:()=>[{id:'file',title:'TE ST',artist:'A'}],refresh(){refreshes++;this.scanning=true}}
 const get=async(action='getScanStatus')=>{
  const response=await worker.fetch(new Request('https://test/rest/'+action+'?u=lx&p=test&f=json'),
   {MUSIC_PASS:'test',hideDemoTracks:true,collections:db,panel,localLibrary})
  return (await response.json())['subsonic-response'].scanStatus
 }
 assert.deepEqual(await get(),{count:3,scanning:false})
 panel.display.dedupeTracks=true
 assert.equal((await get()).count,2)
 db.saveSearchedPlaylist('b',{name:'test',tracks:[{...song,sourceId:'3',title:'New'}]})
 assert.deepEqual(await get('startScan'),{count:3,scanning:true})
 assert.equal(refreshes,1)
 assert.equal(loaded,0)
 assert.equal(bindings,0)
})
