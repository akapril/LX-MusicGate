import test from 'node:test'
import assert from 'node:assert/strict'
import {canMergeTracks,mergeSearchRows} from '../src/providers/merge-tracks.js'
import {collection} from '../src/library/collection.mjs'

test('saved recordings keep only compatible fallback candidates for playback',t=>{
 const db=collection(':memory:')
 t.after(()=>db.close())
 const base={source:'kw',sourceId:'1',title:'测试曲目',artist:'甲组',duration:180,refs:{rid:'1'}}
 const same={...base,source:'tx',sourceId:'2',refs:{mid:'2'}}
 const wrong={...same,sourceId:'3',title:'测试曲目 (Live)'}
 db.importLists([{name:'Test',favorite:true,tracks:[{...base,alts:[wrong,same]}]}])
 const [visible]=db.handle('getStarred2',new URLSearchParams(),[],'GET').starred2.song
 assert.equal(visible.alts,undefined)
 const saved=db.identify(visible.id)
 assert.deepEqual(saved.alts,[same])
 assert.deepEqual(saved.refs,base.refs)
})

test('mergeSearchRows merges identical tracks across kw/tx/kg preferring kw and keeping alts',()=>{
 const rows=[
  {id:'tx1',source:'tx',sourceId:'mid1',title:'十年',artist:'陈奕迅',album:'黑白灰',duration:206,refs:{mid:'mid1'},coverUrl:'https://y.gtimg.cn/cover.jpg'},
  {id:'kw1',source:'kw',sourceId:'rid1',title:'十年 (《明年今日》国语版)',artist:'陈奕迅',album:'',duration:205,refs:{rid:'rid1'},coverUrl:null},
  {id:'kg1',source:'kg',sourceId:'sid1',title:'十年',artist:'陈奕迅',album:'黑白灰',duration:207,refs:{hash:'A'.repeat(32)},coverUrl:null},
  {id:'kw2',source:'kw',sourceId:'rid2',title:'十年 (Live)',artist:'陈奕迅',album:'DUO',duration:210,refs:{rid:'rid2'},coverUrl:null},
  {id:'kw3',source:'kw',sourceId:'rid3',title:'十年 (DJ版)',artist:'陈奕迅',album:'DJ',duration:206,refs:{rid:'rid3'},coverUrl:null}
 ]
 const merged=mergeSearchRows(rows)
 assert.equal(merged.length,3)
 assert.equal(merged[0].source,'kw')
 assert.equal(merged[0].id,'kw1')
 assert.equal(merged[0].coverUrl,'https://y.gtimg.cn/cover.jpg')
 assert.equal(merged[0].album,'黑白灰')
 assert.equal(merged[0].alts.length,2)
 assert.deepEqual(merged[0].alts.map(x=>x.source),['tx','kg'])
 assert.equal(merged[1].title,'十年 (Live)')
 assert.equal(merged[2].title,'十年 (DJ版)')
})

test('canMergeTracks rejects version mismatches, artist mismatches and duration diffs while deduping same-source clones',()=>{
 const base={source:'kw',title:'稻香',artist:'周杰伦',duration:223}
 assert.equal(canMergeTracks(base,{...base,source:'kw'}),true)
 assert.equal(canMergeTracks(base,{...base,source:'tx',title:'稻香 (3D环绕版)'}),false)
 assert.equal(canMergeTracks(base,{...base,source:'tx',title:'稻香 (伴奏)'}),false)
 assert.equal(canMergeTracks(base,{...base,source:'tx',artist:'林俊杰'}),false)
 assert.equal(canMergeTracks(base,{...base,source:'tx',duration:240}),false)
 assert.equal(canMergeTracks(base,{...base,source:'tx',duration:225}),true)
})

test('a collaboration or an intermediate duration cannot bridge different recordings',()=>{
 const base={source:'kw',sourceId:'1',title:'测试',artist:'甲组',duration:180}
 for(const [middle,last] of [[{artist:'甲组、乙组'},{artist:'乙组'}],[{duration:184},{duration:188}]]){
  const merged=mergeSearchRows([base,{...base,source:'tx',...middle},{...base,source:'kg',...last}])
  assert.equal(merged.length,2)
  assert.deepEqual(merged[0].alts.map(a=>a.source),['tx'])
  assert.equal(merged[1].source,'kg')
 }
})

test('NetEase and Migu rank ahead of custom sources and reserved keys are discarded',()=>{
 const rows=['custom_src','mg','wy','constructor'].map(source=>({source,sourceId:'1',title:'歌',artist:'甲'}))
 const [primary]=mergeSearchRows(rows)
 assert.equal(primary.source,'wy')
 assert.deepEqual(primary.alts.map(a=>a.source),['mg','custom_src'])
 assert.deepEqual(mergeSearchRows(rows.slice(-1)),[])
})
