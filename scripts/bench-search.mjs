// Offline search benchmark. All three providers respond with synthetic metadata.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {createProviderSearch} from '../src/providers/provider-search.mjs'
import {searchAll} from '../src/cloud/search.js'

const burst=8
const title='样本歌曲'
const metadata={
 'search.kuwo.cn':{abslist:[{MUSICRID:'MUSIC_71',SONGNAME:title+' (Live)',ARTIST:'甲',DURATION:'183'}]},
 'c.y.qq.com':{data:{song:{list:[{songmid:'A765',songname:title,singer:[{name:'甲'}],interval:174}]}}},
 'songsearch.kugou.com':{data:{lists:[{Audioid:82,FileHash:'ab'.repeat(16),SongName:title,SingerName:'甲',Duration:174}]}}
}
const original=globalThis.fetch
let requests=0,stall=false
globalThis.fetch=async (raw,{signal})=>{
 const host=new URL(raw).hostname
 requests++
 await delay(stall&&host==='search.kuwo.cn'?5000:15,undefined,{signal})
 return Response.json(metadata[host])
}
try{
 for(const [name,search] of [['Node',createProviderSearch()],['Cloud',searchAll]]){
  requests=0
  stall=false
  const results=await Promise.all(Array.from({length:burst},()=>search(title)))
  for(const rows of results){
   assert.equal(rows.length,2)
   assert.equal(rows.find(r=>r.title===title)?.alts?.length,1)
  }
  const coldRequests=requests
  await search(title)
  const warmRequests=requests-coldRequests
  stall=true
  const start=performance.now()
  const hits=await search(title+' 甲')
  assert.equal(hits[0].title,title)
  console.log(name,{burst,coldRequests,warmRequests,firstMatch:results[0][0].title===title,stalledMs:Math.round(performance.now()-start)})
 }
}finally{globalThis.fetch=original}
