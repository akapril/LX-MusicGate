import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {loadWorker} from '../scripts/load-worker.mjs'
import {findTrack,rememberTracks,saveTrackIfNeeded,clearTrackCache,trackCacheSize} from '../src/cloud/track-store.js'
import {fetchCoverUrl,clearCoverCache} from '../src/cloud/extras.js'

const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
function database(t){
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const DB={
  prepare(query){
   const stmt=sql.prepare(query)
   function bound(...args){
    return {bind:bound,first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>stmt.run(...args)}
   }
   return bound()
  },
  batch:statements=>Promise.all(statements.map(s=>s.run()))
 }
 const env={DB,MUSIC_PASS:'demo',USERS_JSON:JSON.stringify({guest:'demo'})}
 const request=(u,action,params={})=>worker.fetch(new Request('https://example.org/rest/'+action+'?'+new URLSearchParams({u,p:'demo',f:'json',...params})),env)
 const api=async(...args)=>(await (await request(...args)).json())['subsonic-response']
 const save=(user,id,rid,title)=>sql.prepare("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,refs,coverUrl,added) VALUES(?,?,'kw',?,?,'测试组',?,?,'')").run(user,id,rid,title,JSON.stringify({rid}),'https://example.org/'+rid)
 t.mock.method(globalThis,'fetch',async raw=>{
  const url=new URL(raw)
  if(url.hostname==='example.org')return new Response(url.pathname)
  if(url.hostname==='www.kuwo.cn')return Response.json({data:{lrclist:[{time:0,lineLyric:url.searchParams.get('musicId')}]}})
  return Response.json({})
 })
 return {sql,DB,request,api,save}
}

test('a private track warmed by its owner is absent from other users’ queries and library writes',async t=>{
 const {api,save,sql}=database(t)
 const id='lx-private'
 save('lx',id,'11','私有条目')
 assert.equal((await api('lx','getLyrics',{id})).lyrics.value,'[00:00.00]11')
 assert.equal((await api('guest','getSong',{id})).error?.code,70)
 assert.deepEqual((await api('guest','getLyrics',{id})).lyrics,{})
 assert.deepEqual((await api('guest','getLyrics',{title:'私有条目',artist:'测试组'})).lyrics,{})
 assert.equal((await api('guest','getCoverArt',{id})).error.code,70)
 await api('guest','star',{id})
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM user_tracks WHERE username='guest'").get().n,0)
 assert.equal((await api('lx','getLyrics',{title:'私有条目',artist:'测试组'})).lyrics.value,'[00:00.00]11')
})

test('private copies take precedence over cached shared metadata and stay separate for equal IDs',async t=>{
 const {api,save,request,sql}=database(t)
 const id='lx-copies'
 sql.prepare("INSERT INTO meta_tracks(id,source,sourceId,title,artist,updatedAt) VALUES(?,'kw','30','公共条目','测试组',1)").run(id)
 save('lx',id,'31','甲条目')
 const lyrics=async user=>(await api(user,'getLyrics',{id})).lyrics.value
 assert.equal(await lyrics('guest'),'[00:00.00]30')
 assert.equal(await lyrics('lx'),'[00:00.00]31')
 assert.equal(await lyrics('guest'),'[00:00.00]30')
 const shared='lx-equal'
 save('lx',shared,'41','同名条目')
 save('guest',shared,'42','同名条目')
 for(const [user,rid] of [['lx','41'],['guest','42'],['lx','41']]){
  const response=await request(user,'getCoverArt',{id:shared})
  assert.equal(await response.text(),'/'+rid)
  assert.match(response.headers.get('cache-control'),/private/)
  assert.equal((await api(user,'getLyrics',{title:'同名条目',artist:'测试组'})).lyrics.value,'[00:00.00]'+rid)
 }
})

test('a derived cover URL is cached only within the owner of a saved track',async t=>{
 clearCoverCache()
 t.after(clearCoverCache)
 t.mock.method(globalThis,'fetch',async raw=>Response.json({data:[{album:{mid:new URL(raw).searchParams.get('songmid')}}]}))
 const lookup=(username,mid)=>fetchCoverUrl({username,source:'tx',sourceId:'1',refs:{mid}})
 assert.match(await lookup('lx','first'),/first\.jpg$/)
 assert.match(await lookup('guest','second'),/second\.jpg$/)
})

test('replacing a cloud playlist is restricted to the existing owner',async t=>{
 const {api}=database(t)
 const {playlist:{id:playlistId}}=await api('lx','createPlaylist',{name:'原歌单'})
 const replace=(user,name)=>api(user,'createPlaylist',{playlistId,name})
 assert.equal((await replace('guest','跨账号')).error?.code,70)
 assert.equal((await api('lx','getPlaylist',{id:playlistId})).playlist.name,'原歌单')
 assert.equal((await replace('lx','新歌单')).playlist.name,'新歌单')
})

test('warm shared hits reuse the current public row until a personal copy is saved',async t=>{
 const {DB,save}=database(t)
 clearTrackCache()
 t.after(clearTrackCache)
 const track={id:'lx-public',source:'kw',sourceId:'10',title:'公共条目',artist:'测试组'}
 save('lx',track.id,'10','个人条目')
 await rememberTracks([track])
 const lookup=user=>findTrack(DB,user,track.id)
 const reads=t.mock.method(DB,'prepare').mock
 assert.equal((await lookup('guest')).title,track.title)
 const cold=reads.callCount()
 await rememberTracks([{...track,title:'公共条目更新'}])
 const next=await lookup('guest')
 assert.equal(next.title,'公共条目更新')
 assert.equal(reads.callCount(),cold)
 assert.equal((await lookup('lx')).title,'个人条目')
 await saveTrackIfNeeded(DB,'guest',next)
 await rememberTracks([{...track,title:'再次更新'}])
 assert.equal((await lookup('guest')).title,next.title)
})

test('saving a public song for one account preserves only matching alternate versions',async t=>{
 const {DB}=database(t)
 clearTrackCache()
 t.after(clearTrackCache)
 const base={id:'lx-alt',source:'kw',sourceId:'10',title:'测试曲目',artist:'甲组',refs:{rid:'10'}}
 const same={source:'tx',sourceId:'11',title:base.title,artist:base.artist}
 const wrong={...same,sourceId:'12',title:'测试曲目 (Live)'}
 await saveTrackIfNeeded(DB,'guest',{...base,alts:[wrong,same]})
 const saved=await findTrack(DB,'guest',base.id)
 assert.deepEqual(saved.alts,[same])
 assert.deepEqual(saved.refs,base.refs)
})

test('the track cache remains bounded when loading saved tracks from multiple accounts',async t=>{
 const {DB,save}=database(t)
 clearTrackCache()
 t.after(clearTrackCache)
 for(let i=0;i<1002;i++){
  const user=i%2?'lx':'guest',id='lx-'+i
  save(user,id,String(i),'条目')
  await findTrack(DB,user,id)
 }
 assert.ok(trackCacheSize()<=1000)
 assert.equal((await findTrack(DB,'guest','lx-0')).sourceId,'0')
})
