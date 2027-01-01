import test from 'node:test'
import assert from 'node:assert/strict'
import {loadWorker} from '../scripts/load-worker.mjs'
const {default:worker}=await loadWorker()

test('cover, lyrics and extension probes skip catalog construction after authentication',async()=>{
 const row={id:'lx-hit',title:'saved'}
 const calls=[]
 const store={
  handle(action){calls.push(action);return null},
  identify:id=>id===row.id?row:null,
  resolve:()=>null
 }
 const panel={lxStreamEnabled:true,binding:()=>{calls.push('binding')},
  lxCover:(t,u)=>new Response(t.title+u),
  lxLyrics:(a,t,u)=>a==='getLyrics'?{lyrics:{value:u}}:{lyricsList:{structuredLyrics:[{title:t.title}]}}
 }
 const get=(a,p='fixture')=>worker.fetch(new Request('https://test/rest/'+a+'?u=guest&p='+p+'&id=lx-hit&f=json'),
  {panel,users:{guest:'fixture'},collectionsFor:u=>u==='guest'?store:null})
 const api=async a=>(await (await get(a)).json())['subsonic-response']
 assert.equal((await (await get('getCoverArt','wrong')).json())['subsonic-response'].error.code,40)
 assert.equal(await (await get('getCoverArt')).text(),'savedguest')
 assert.equal((await api('getLyrics')).lyrics.value,'guest')
 assert.equal((await api('getLyricsBySongId')).lyricsList.structuredLyrics[0].title,'saved')
 assert.ok((await api('getOpenSubsonicExtensions')).openSubsonicExtensions)
 assert.deepEqual(calls,[])
})
