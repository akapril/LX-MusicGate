import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {collection} from '../src/library/collection.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'

function fixture(t,cloud){
 const source={total:205,ids:Array.from({length:203},(_,i)=>i+1),miss:new Set([2]),queries:[],metadata:[]}
 const song=id=>({id,name:'测试'+id,ar:[{name:'歌手'}],dt:180000})
 function detail(url){
  if(url.pathname.endsWith('/playlist/detail'))return {code:200,playlist:{
   name:'批量导入',trackCount:source.total,
   tracks:source.ids.slice(0,source.noIds?Number(url.searchParams.get('n')):2).map(song),
   trackIds:source.noIds?undefined:source.ids.map(id=>({id}))}}
  assert.ok(url.pathname.endsWith('/song/detail'))
  const ids=JSON.parse(url.searchParams.get('c')).map(x=>x.id)
  source.metadata.push(...ids)
  return {songs:ids.reverse().map(song)}
 }
 function search(q){
  const id=Number(q.match(/测试(\d+)/)[1])
  source.queries.push(id)
  return source.miss.has(id)?[]:[{source:'kw',title:'测试'+id,sourceId:String(id),artist:'歌手',duration:180,refs:{rid:String(id)}}]
 }
 const req=(u,fields)=>new Request('https://example.org/api/sources',{method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({u,p:'demo',input:'1738',action:cloud?'importNetease':'importNeteasePlaylist',...fields})})
 if(!cloud){
  const users={lx:collection(':memory:'),guest:collection(':memory:',{username:'guest'})}
  t.after(()=>Object.values(users).forEach(x=>x.close()))
  const panel=createPanel({testing:true,pass:'demo',dataDir:new URL('./test-fixture/',import.meta.url),collections:users.lx,
   collectionsFor:u=>users[u],open:async url=>Object.assign(Readable.from([JSON.stringify(detail(new URL(url)))]),{statusCode:200}),
   fallbackSearch:async q=>search(q)})
  panel.users.guest='demo'
  const call=(u,action,p={})=>users[u].handle(action,new URLSearchParams(p),[],'GET')
  return {source,send:async(fields,u='guest')=>(await panel.handle(req(u,fields))).json(),
   lists:u=>call(u,'getPlaylists').playlists.playlist,
   titles:(u,id)=>call(u,'getPlaylist',{id}).playlist.entry.map(x=>x.title),
   remove:(u,id)=>call(u,'updatePlaylist',{playlistId:id,songIndexToRemove:'1'})}
 }
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const DB={prepare(query){
  const stmt=sql.prepare(query)
  function bind(...args){return {bind,first:async()=>stmt.get(...args),run:async()=>stmt.run(...args),all:async()=>({results:stmt.all(...args)})}}
  return bind()
 },batch:ss=>Promise.all(ss.map(s=>s.run()))}
 const env={DB,MUSIC_PASS:'demo',USERS_JSON:'{"guest":"demo"}'}
 t.mock.method(globalThis,'fetch',async raw=>{
  const url=new URL(raw)
  if(url.hostname==='music.163.com')return Response.json(detail(url))
  if(url.hostname==='search.kuwo.cn'){
   const rows=search(url.searchParams.get('all'))
   if(!rows.length)return new Response('temporary outage',{status:503})
   return Response.json({abslist:rows.map(x=>({MUSICRID:'MUSIC_'+x.sourceId,SONGNAME:x.title,ARTIST:x.artist,DURATION:x.duration}))})
  }
  return Response.json({})
 })
 const worker=loadWorker('src/cloud/cloud-music-worker.js')
 return {source,send:async(fields,u='guest')=>(await (await worker).default.fetch(req(u,fields),env)).json(),
  lists:u=>sql.prepare('SELECT * FROM user_playlists WHERE username=?').all(u),
  titles:(u,id)=>JSON.parse(sql.prepare('SELECT entries FROM user_playlists WHERE username=? AND id=?').get(u,id).entries)
   .map(tid=>sql.prepare('SELECT title FROM user_tracks WHERE username=? AND id=?').get(u,tid).title),
  remove:(u,id)=>sql.prepare("UPDATE user_playlists SET entries=json_remove(entries,'$[1]') WHERE username=? AND id=?").run(u,id)}
}

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' imports past 200, reports inaccessible songs, retries misses and keeps manual edits',async t=>{
 const {source,send,lists,titles,remove}=fixture(t,cloud)
 let batch=await send({})
 assert.equal(batch.total,205)
 assert.deepEqual([batch.matched,batch.unmatched,batch.unprocessed],[8,1,196])
 assert.ok(batch.next)
 assert.ok(source.metadata.length<=9)
 assert.ok(source.queries.length<=9)
 const original=lists('guest')[0].id
 assert.equal(lists('lx').length,0)
 const first=batch.next
 for(let i=0;batch.next&&i<25;i++)batch=await send({next:batch.next})
 assert.deepEqual([batch.matched,batch.unmatched,batch.unprocessed,batch.next],[202,1,2,null])
 assert.equal(lists('guest').length,1)
 assert.equal(titles('guest',original).at(-1),'测试203')
 source.queries.length=0
 source.miss.clear()
 batch=await send({})
 assert.deepEqual([batch.matched,batch.unmatched,batch.unprocessed],[203,0,2])
 assert.deepEqual(source.queries,[2])
 assert.deepEqual(titles('guest',original),source.ids.map(n=>'测试'+n))
 assert.equal((await send({next:first})).matched,203)
 assert.equal((await send({})).matched,203)
 assert.equal(lists('guest').length,1)
 assert.equal((await send({},'lx')).matched,9)
 assert.notEqual(lists('lx')[0].id,original)
 source.ids.push(204,205)
 assert.equal((await send({})).matched,205)
 source.ids.reverse()
 assert.equal((await send({})).ok,false)
 source.ids.reverse()
 remove('guest',original)
 assert.equal((await send({})).ok,false)
 assert.equal(titles('guest',original).length,204)
 assert.equal(lists('guest').length,1)
})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' keeps the first occurrence of a track across import batches and retries',async t=>{
 const {source,send,lists,titles}=fixture(t,cloud)
 source.ids=[21,4,5,6,7,8,9,10,11,4,21,13]
 source.total=source.ids.length
 const first=await send({})
 assert.ok(first.next)
 const completed=await send({next:first.next})
 assert.equal(completed.next,null)
 assert.equal(completed.ok,true)
 assert.equal(completed.stats.entries,1)
 const id=lists('guest')[0].id
 const expected=[21,4,5,6,7,8,9,10,11,13].map(n=>'测试'+n)
 assert.deepEqual(titles('guest',id),expected)
 source.queries.length=0
 const retry=await send({})
 assert.equal(retry.ok,true)
 assert.equal(retry.stats.entries,0)
 assert.deepEqual(source.queries,[])
 assert.deepEqual(titles('guest',id),expected)
})

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' preserves detail-only lists and handles duplicate requests without creating copies',async t=>{
 const {source,send,lists,titles}=fixture(t,cloud)
 source.noIds=true
 source.ids=[511,512,513,514,515,516,517,518,519,520,521,522]
 source.total=source.ids.length
 const first=await Promise.all([send({}),send({})])
 assert.equal(lists('guest').length,1)
 const winner=first.find(r=>r.ok)
 assert.ok(winner.next)
 const result=await send({next:winner.next})
 assert.equal(result.matched,12)
 assert.equal(lists('guest').length,1)
 assert.deepEqual(titles('guest',lists('guest')[0].id),source.ids.map(n=>'测试'+n))
})
