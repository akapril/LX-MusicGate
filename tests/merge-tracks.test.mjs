import test from 'node:test'
import assert from 'node:assert/strict'
import {canMergeTracks,mergeSearchRows} from '../src/providers/merge-tracks.js'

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

test('NetEase and Migu rank ahead of custom sources and reserved keys are discarded',()=>{
 const rows=['custom_src','mg','wy','constructor'].map(source=>({source,sourceId:'1',title:'歌',artist:'甲'}))
 const [primary]=mergeSearchRows(rows)
 assert.equal(primary.source,'wy')
 assert.deepEqual(primary.alts.map(a=>a.source),['mg','custom_src'])
 assert.deepEqual(mergeSearchRows(rows.slice(-1)),[])
})
