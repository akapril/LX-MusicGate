import test from 'node:test'
import assert from 'node:assert/strict'
import {adminHarness} from './admin-harness.mjs'

async function fixture(t){
 const harness=await adminHarness(t,true)
 const {sql,env,worker}=harness
 const source={name:'小明喜欢的音乐',ids:[1,2]}
 t.mock.method(globalThis,'fetch',async raw=>{
  const url=new URL(raw)
  if(url.hostname==='music.163.com'){
   const tracks=source.ids.map(id=>({id,name:'样本'+id,ar:[{name:'测试组'}],dt:180000}))
   return Response.json({code:200,playlist:{id:url.searchParams.get('id'),name:source.name,
    trackCount:tracks.length,tracks,trackIds:source.ids.map(id=>({id}))}})
  }
  if(url.hostname==='search.kuwo.cn'){
   const n=url.searchParams.get('all').match(/样本(\d+)/)?.[1]
   return Response.json({abslist:[{MUSICRID:'MUSIC_'+n,SONGNAME:'样本'+n,ARTIST:'测试组',DURATION:180}]})
  }
  return Response.json({})
 })
 const call=async(action,args={},u='guest')=>{
  const params=new URLSearchParams({u,p:u==='guest'?'guest-pass':env.MUSIC_PASS,f:'json',...args})
  const response=await worker.fetch(new Request('https://music.test/rest/'+action+'?'+params),env)
  const result=(await response.json())['subsonic-response']
  assert.equal(result.status,'ok',JSON.stringify(result.error))
  return result
 }
 const stars=(username='guest')=>sql.prepare('SELECT id,at FROM user_stars WHERE username=? ORDER BY id').all(username)
 const titles=async u=>(await call('getStarred2',{},u)).starred2.song.map(t=>t.title).sort()
 return {...harness,source,call,stars,titles}
}

test('Cloud backfills existing NetEase likes once per account and preserves manual timestamps',async t=>{
 const {sql,stars,titles,call,send}=await fixture(t)
 for(const id of ['a','b','c','d','e']){
  sql.prepare("INSERT INTO user_tracks(username,id,source,sourceId,title,artist,added) VALUES('guest',?,'kw',?,?,'测试组','')").run(id,id,id)
 }
 sql.exec(`INSERT INTO user_playlists(id,username,name,created,changed,entries,importKey) VALUES
  ('1','guest','我喜欢的音乐','','','["a","b","b"]','wy:11:old'),
  ('2','guest','喜欢的歌','','','["c"]','plsearch:wy:12'),
  ('3','guest','我喜欢的音乐','','','["d"]',NULL),
  ('4','guest','我喜欢的音乐','','','["d"]','plsearch:tx:13'),
  ('5','guest','普通歌单','','','["e"]','wy:14:old'),
  ('6','lx','我喜欢的音乐','','','["e"]','wy:15:old');
  INSERT INTO user_stars VALUES('guest','a','2022-01-01T00:00:00.000Z')`)
 assert.deepEqual(await titles(),['a','b','c'])
 assert.equal(stars()[0].at,'2022-01-01T00:00:00.000Z')
 assert.deepEqual(stars('lx'),[])
 assert.ok((await call('getPlaylist',{id:'1'})).playlist.entry.every(song=>song.starred))
 sql.exec(`UPDATE user_playlists SET entries='["d"]' WHERE id='1'`)
 assert.deepEqual(await titles(),['a','b','c'])
 assert.deepEqual(await send('readLikedSync',{},true),{code:200,ok:true,enabled:true})
})

test('Cloud settings are per-user, boolean and persistent, enabling backfills disabled imports',async t=>{
 const {send,restart,stars,titles}=await fixture(t)
 assert.equal((await send('saveLikedSync',{enabled:'false'},true)).code,400)
 assert.deepEqual(await send('saveLikedSync',{enabled:false},true),{code:200,ok:true,enabled:false})
 restart()
 assert.equal((await send('readLikedSync',{},true)).enabled,false)
 assert.equal((await send('readLikedSync')).enabled,true)
 assert.equal((await send('importNetease',{input:'121'},true)).matched,2)
 assert.deepEqual(stars(),[])
 assert.deepEqual(await titles(),[])
 assert.deepEqual(await send('saveLikedSync',{enabled:true},true),{code:200,ok:true,enabled:true})
 assert.deepEqual(await titles(),['样本1','样本2'])
 await send('saveLikedSync',{enabled:false},true)
 assert.deepEqual(await titles(),['样本1','样本2'])
 assert.deepEqual(stars('lx'),[])
})

test('Cloud settings and Subsonic imports star matching NetEase playlists at save time',async t=>{
 const {source,send,stars,call,titles}=await fixture(t)
 source.name='普通歌单'
 assert.equal((await send('importNetease',{input:'123'},true)).matched,2)
 assert.deepEqual(stars(),[])
 source.name='我喜欢的音乐'
 assert.equal((await send('importNetease',{input:'124'},true)).matched,2)
 assert.equal(stars().length,2)
 source.ids=[3]
 await call('star',{albumId:'plsearch-wy-125'})
 assert.equal(stars().length,3)
 assert.deepEqual(await titles(),['样本1','样本2','样本3'])
})
