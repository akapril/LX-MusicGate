import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {loadWorker} from '../scripts/load-worker.mjs'
import {collection} from '../src/library/collection.mjs'
import {createPanel} from '../src/settings/panel.mjs'

const {default:worker}=await loadWorker()
const hot='chart-kw-hot'
function fixture(t,enabledCharts=[hot]){
 const dir=mkdtempSync(join(tmpdir(),'lx-chart-list-'))
 const collections=collection(':memory:',{recommendations:false})
 collections.handle('createPlaylist',new URLSearchParams({name:'个人歌单'}),[],'POST')
 t.after(()=>{collections.close();rmSync(dir,{recursive:true,force:true})})
 writeFileSync(join(dir,'source-settings.json'),JSON.stringify({mode:'lx',providers:['kw'],script:'test'}))
 writeFileSync(join(dir,'lx-stream.json'),'true')
 writeFileSync(join(dir,'display-settings.json'),JSON.stringify({enabledCharts}))
 const source={calls:[],hold:null,duration:123}
 const helper={async chart(id){
  source.calls.push(id)
  await source.hold?.promise
  if(source.offline)throw Error('offline')
  return {id,source:'kw',updated:new Date().toISOString(),tracks:[{
   id:'lx-1',source:'kw',sourceId:'1',title:'测试',artist:'甲',refs:{rid:'1'},duration:source.duration
  }]}
 }}
 const panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass:'fixture',collections,helper})
 assert.ok(panel.lxStreamEnabled)
 const env={MUSIC_PASS:'fixture',collections,panel,hideDemoTracks:true}
 async function list(){
  const response=await worker.fetch(new Request('https://example.org/rest/getPlaylists?u=lx&p=fixture&f=json'),env)
  return (await response.json())['subsonic-response'].playlists.playlist
 }
 return {panel,source,list}
}

test('getPlaylists returns personal playlists before cold charts and reuses a pending detail request',async t=>{
 const {source,list,panel}=fixture(t)
 source.hold=Promise.withResolvers()
 t.after(()=>source.hold.resolve())
 const requests=Promise.all([list(),list()])
 const result=await Promise.race([requests,nextTurn()])
 assert.ok(result,'getPlaylists waited for a cold chart')
 for(const rows of result)assert.deepEqual(rows.map(p=>p.name),['个人歌单'])
 await nextTurn()
 assert.deepEqual(source.calls,[hot])
 const detail=panel.lxChart(hot)
 source.hold.resolve()
 assert.equal((await detail).tracks[0].duration,123)
 assert.equal((await list()).find(p=>p.id===hot).duration,123)
 assert.deepEqual(source.calls,[hot])
})

test('getPlaylists serves expired charts while refreshing and keeps the last good snapshot on failure',async t=>{
 let now=Date.now()
 t.mock.method(Date,'now',()=>now)
 const {source,list,panel}=fixture(t)
 await panel.refreshCharts()
 now+=31*60*1000
 source.hold=Promise.withResolvers()
 t.after(()=>source.hold.resolve())
 source.offline=true
 const stale=await Promise.race([list(),nextTurn()])
 assert.ok(stale,'getPlaylists waited for an expired chart')
 assert.equal(stale.find(p=>p.id===hot).duration,123)
 await nextTurn()
 assert.equal(source.calls.length,2)
 source.hold.resolve()
 await nextTurn()
 assert.equal((await list()).find(p=>p.id===hot).duration,123)
 await nextTurn()
 assert.equal(source.calls.length,2,'failed chart retried immediately')
 source.offline=false
 source.duration=321
 await panel.refreshCharts()
 assert.equal((await list()).find(p=>p.id===hot).duration,321)
 assert.equal(source.calls.length,3)
})

test('cold playlist requests bound concurrent loads, retry missing charts after cooldown and respect display settings',async t=>{
 let now=Date.now()
 t.mock.method(Date,'now',()=>now)
 const ids=[hot,'chart-kw-soar','chart-kw-new','chart-kw-classic','chart-kw-western']
 const {source,list,panel}=fixture(t,ids)
 panel.display.includeChartsInPlaylists=false
 await list()
 await nextTurn()
 assert.deepEqual(source.calls,[])
 panel.display.includeChartsInPlaylists=true
 source.hold=Promise.withResolvers()
 t.after(()=>source.hold.resolve())
 source.offline=true
 const burst=Promise.all([list(),list(),list()])
 await nextTurn()
 assert.ok(source.calls.length>0&&source.calls.length<=3,'too many simultaneous chart requests')
 source.hold.resolve()
 await burst
 await nextTurn()
 assert.deepEqual(source.calls,ids)
 source.offline=false
 await list()
 await nextTurn()
 assert.deepEqual(source.calls,ids)
 now+=61000
 await list()
 await nextTurn()
 assert.deepEqual((await list()).slice(1).map(p=>p.id),ids)
 assert.equal(source.calls.length,ids.length*2)
})

test('a slow background batch never requeues its own failures without a new playlist request',async t=>{
 let now=Date.now()
 t.mock.method(Date,'now',()=>now)
 const ids=[hot,'chart-kw-soar','chart-kw-new','chart-kw-classic']
 const {source,list}=fixture(t,ids)
 source.offline=true
 const first=source.hold=Promise.withResolvers()
 await list()
 await nextTurn()
 source.hold=Promise.withResolvers()
 first.resolve()
 await nextTurn()
 now+=61000
 source.hold.resolve()
 await nextTurn()
 assert.deepEqual(source.calls,ids)
})
