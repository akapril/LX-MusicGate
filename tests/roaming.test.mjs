import test from 'node:test'
import assert from 'node:assert/strict'
import * as mixes from '../src/shared/recommendations.js'

const stamp='2026-12-29T14:00:00.000Z'
const track=i=>({id:'s'+i,title:'Track '+i,artist:'Artist '+i,duration:120})
const many=Array.from({length:200},(_,i)=>track(i))
const pick=(songs,stars=new Map(),previous=[],user='lx')=>mixes.roaming(songs,stars,user,stamp,mixes.defaultRecommendations,{previous})

test('roaming prioritizes unheard similar tracks, varies artists and leaves room for discovery',()=>{
 const recent={...track(0),playCount:2,played:'2026-12-29T10:00:00.000Z'}
 for(const signal of [{}, {userRating:5}, {playCount:12}, {genre:'Rock',userRating:4}]){
  const seed={...track(1),...signal}
  const stars=Object.keys(signal).length?new Map():new Map([[seed.id,stamp]])
  const songs=[recent,seed,...many.slice(2),{...track(200),artist:recent.artist},
   ...many.slice(0,60).map((_,i)=>({...track(201+i),...(signal.genre?{genre:'rock'}:{artist:seed.artist})}))]
  const mixed=pick(songs,stars)
  assert.equal(mixed.length,30)
  assert.ok(mixed.some(s=>s.id==='s200'))
  assert.ok(mixed.some(s=>Number(s.id.slice(1))>200))
  assert.ok(mixed.some(s=>many.includes(s)))
  assert.ok(!mixed.some(s=>s.played))
  assert.ok(mixed.every((s,i)=>!i||mixed[i-1].artist!==s.artist))
  assert.deepEqual(pick([...songs].reverse(),stars),mixed)
 }
})

test('roaming changes on two-hour boundaries and avoids the previous set when possible',()=>{
 const time=Date.parse('2026-12-29T15:59:59.999Z')
 assert.equal(mixes.roamingStamp(time),stamp)
 assert.equal(mixes.roamingStamp(time+1),'2026-12-29T16:00:00.000Z')
 const first=pick(many)
 assert.notDeepEqual(pick(many,new Map(),[],'guest'),first)
 const previous=first.map(s=>s.id)
 assert.equal(pick(many,new Map(),previous).filter(s=>previous.includes(s.id)).length,0)
})

test('small roaming catalogs fall back to previous then recently played songs, excluding unavailable and duplicate versions',()=>{
 const songs=[{...track(1),played:stamp},track(2),track(3),{...track(3),id:'duplicate'},
  {...track(4),playable:false},{...track(5),fileId:'s3'}]
 assert.deepEqual(pick(songs,new Map(),['s2']).map(s=>s.id),['s3','s2','s1'])
})

test('cold-start roaming has its own shuffle even at the daily boundary',()=>{
 const midnight='2026-12-29T16:00:00.000Z'
 const first=mixes.daily(many,new Map(),'lx',midnight)
 assert.notDeepEqual(mixes.roaming(many,new Map(),'lx',midnight,mixes.defaultRecommendations),first)
})
