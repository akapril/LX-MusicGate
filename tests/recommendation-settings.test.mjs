import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {loadWorker} from '../scripts/load-worker.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {collection} from '../src/library/collection.mjs'
import {daily} from '../src/shared/recommendations.js'

const {default:node}=await loadWorker()
const {default:cloud}=await loadWorker('src/cloud/cloud-music-worker.js')
const origin='https://server.example.org'
const id='auto-daily',day='2026-12-28T16:00:00.000Z'
const defaults={enabled:true,limit:30,personal:10,includePool:true,includeCharts:true}
const rows=[1,2,3].map(n=>({id:'lx-'+n,source:'kw',sourceId:String(n),title:'Song '+n,
 artist:'Artist',duration:100,album:'Album',refs:{rid:String(n)},coverUrl:'https://cdn.example.org/lx-'+n}))
const chart={id:'chart-kw-new',name:'Chart',tracks:[rows[0]],updated:day}

function fixture(t,platform){
 t.mock.method(Date,'now',()=>Date.parse('2026-12-29T01:01:02Z'))
 t.mock.method(globalThis,'fetch',async url=>new Response(new URL(url).pathname.slice(1),{headers:{'content-type':'image/png'}}))
 let reopen,fetcher,nextBatch
 const calls=[]
 if(platform==='Node'){
  const dir=mkdtempSync(join(tmpdir(),'lx-daily-settings-'))
  const dbs={}
  const close=()=>Object.values(dbs).forEach(db=>db.close())
  t.after(()=>{close();rmSync(dir,{recursive:true,force:true})})
  writeFileSync(join(dir,'users.json'),JSON.stringify({guest:'fixture'}))
  reopen=()=>{
   close()
   for(const username of ['lx','guest'])dbs[username]=collection(join(dir,username+'.db'),{username,recommendations:true})
   const collectionsFor=u=>dbs[u]
   const panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass:'fixture',collectionsFor})
   const media=Object.create(panel,{lxStreamEnabled:{value:true}})
   Object.assign(media,{
    binding:()=>track=>({onlinePlayable:true,coverArt:track.id,pending:true}),
    lxCharts:()=>[chart],lxCachedCharts:()=>[chart],lxCover:track=>new Response(track.id),
    discoveryPool:()=>({tracks:rows.slice(1)})
   })
   const env={panel:media,collectionsFor,users:panel.users,hideDemoTracks:true}
   fetcher=req=>req.url.startsWith(origin+'/api/')?panel.handle(req):node.fetch(req,env)
  }
 }else{
  const db=new DatabaseSync(':memory:')
  db.exec(readFileSync('cloud-schema.sql','utf8'))
  db.exec('DROP TABLE IF EXISTS user_daily')
  t.after(()=>db.close())
  db.prepare("INSERT INTO lx_scripts(id,script,profile,updatedAt) VALUES('active','test',?,'today')")
   .run(JSON.stringify({sources:{kw:['128k']}}))
  db.prepare("INSERT INTO charts(id,name,comment,source,updated,tracks,refreshedAt) VALUES(?,?,'','kw',?,?,'')")
   .run(chart.id,chart.name,chart.updated,JSON.stringify(chart.tracks))
  db.prepare("INSERT INTO lx_scripts(id,script,profile,updatedAt) VALUES('pool_meta','{}',?,'')").run(JSON.stringify({updatedAt:day}))
  for(const r of rows.slice(1))db.prepare("INSERT INTO meta_tracks(id,source,sourceId,title,artist,album,duration,refs,coverUrl,updatedAt) VALUES(?,'kw',?,?,?,?,?,?,?,1)")
   .run(r.id,r.sourceId,r.title,r.artist,r.album,r.duration,JSON.stringify({...r.refs,_pool:day}),r.coverUrl)
  reopen=()=>{
   const DB={async batch(queries){
    if(nextBatch&&queries.some(q=>q.query.includes('INSERT INTO user_daily'))){
     const pause=nextBatch
     nextBatch=null
     await pause()
    }
    return Promise.all(queries.map(q=>q.run()))
   },prepare(query){
    calls.push(query)
    const stmt=db.prepare(query)
    function bind(...args){
     return {query,bind,first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>stmt.run(...args)}
    }
    return bind()
   }}
   const env={DB,MUSIC_PASS:'fixture',USERS_JSON:'{"guest":"fixture"}'}
   fetcher=req=>cloud.fetch(req,env)
  }
 }
 reopen()
 async function send(action,fields={},u='lx'){
  const res=await fetcher(new Request(origin+'/api/sources',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({action,u,p:'fixture',...fields})}))
  return {...await res.json(),status:res.status}
 }
 const get=u=>send('getRecommendationSettings',{},u)
 const set=(settings,u)=>send('setRecommendationSettings',{settings},u)
 const play=(action,u='lx',target=id)=>fetcher(new Request(origin+'/rest/'+action+'?'+new URLSearchParams({
  u,p:'fixture',f:'json',...(action==='getPlaylists'?{}:{id:target})
 })))
 const api=async(...args)=>(await (await play(...args)).json())['subsonic-response']
 const detail=async u=>(await api('getPlaylist',u)).playlist
 const summary=async u=>(await api('getPlaylists',u)).playlists.playlist.find(p=>p.id===id)
 return {send,get,set,api,detail,summary,cover:async u=>(await play('getCoverArt',u)).text(),reopen,calls,onBatch:hook=>nextBatch=hook}
}

for(const platform of ['Node','Cloud']){
 test(platform+' limits daily preferences to admins, persists valid changes separately, rejects partial or invalid input',async t=>{
  const {get,set,send,reopen}=fixture(t,platform)
  assert.deepEqual(await get(),{status:200,ok:true,settings:defaults})
  assert.equal((await get('guest')).status,403)
  assert.equal((await set(defaults,'guest')).status,403)
  const settings={...defaults,limit:50,personal:50,includePool:false}
  assert.deepEqual(await set(settings),{status:200,ok:true,settings})
  for(const bad of [null,[],{enabled:true},{...defaults,extra:1},...[
   {limit:0},{limit:'20'},{limit:1.5},{limit:51},{personal:-1},{personal:31},{personal:1.2},
   {enabled:1},{includeCharts:'true'},{includePool:null}
  ].map(change=>({...defaults,...change}))]){
   assert.equal((await set(bad)).status,400)
  }
  const display={titleSuffix:false,includeChartsInPlaylists:false,enabledCharts:['chart-kw-new']}
  assert.equal((await send('setDisplaySettings',{display})).status,200)
  reopen()
  assert.deepEqual((await get()).settings,settings)
  assert.deepEqual((await send('read')).display,display)
 })

 test(platform+' regenerates daily detail, listing and artwork on the same day without changing chart visibility',async t=>{
  const {get,set,api,detail,summary,cover,reopen,calls}=fixture(t,platform)
  assert.equal((await summary()).songCount,3)
  assert.equal((await detail('guest')).entry.length,3)
  const chartOnly={...defaults,includePool:false}
  assert.equal((await set(chartOnly)).status,200)
  assert.equal(await cover(),'lx-1')
  assert.equal((await summary()).songCount,1)
  assert.deepEqual((await detail('guest')).entry.map(t=>t.id),['lx-1'])
  const poolOnly={...defaults,includeCharts:false}
  assert.equal((await set(poolOnly)).status,200)
  assert.deepEqual((await detail()).entry.map(t=>t.id).sort(),['lx-2','lx-3'])
  assert.equal((await summary('guest')).songCount,2)
  assert.equal((await set({...poolOnly,limit:1,personal:0})).status,200)
  const selected=await detail()
  assert.equal(selected.entry.length,1)
  assert.equal(selected.created,day)
  assert.match(selected.comment,/最多 1 首/)
  reopen()
  assert.deepEqual(await detail(),selected)
  assert.equal(await cover(),selected.coverArt)
  assert.equal((await set({...defaults,enabled:false})).status,200)
  assert.equal(await summary(),undefined)
  assert.equal((await api('getPlaylist','guest')).error.code,70)
  assert.equal((await api('getCoverArt')).error.code,70)
  assert.deepEqual((await api('getPlaylists')).playlists.playlist.map(x=>x.id),[chart.id])
  assert.equal((await set(defaults)).status,200)
  assert.equal((await detail()).entry.length,3)
  assert.deepEqual((await get()).settings,defaults)
  calls.length=0
  await api('stream')
  assert.ok(!calls.some(sql=>sql.includes('recommendations')))
 })

 test(platform+' excludes public sources without hiding private favorites or leaking them to another account',async t=>{
  const {api,detail,summary,set}=fixture(t,platform)
  const picked=(await detail()).entry[0].id
  const {status}=await api('star','lx',picked)
  assert.equal(status,'ok')
  assert.equal((await set({...defaults,includePool:false,includeCharts:false})).status,200)
  assert.deepEqual((await detail()).entry.map(t=>t.id),[picked])
  assert.equal(await summary('guest'),undefined)
 })
}

test('a custom reserve controls how many personal candidates get guaranteed slots',()=>{
 const songs=Array.from({length:120},(_,i)=>({id:'s'+i,title:'Song '+i,artist:'A',duration:1}))
 const stars=new Map([['s40',day],['s41',day],['s42',day]])
 const pick=personal=>daily(songs,stars,'lx',day,{...defaults,limit:3,personal}).map(t=>t.id)
 assert.deepEqual(pick(3).sort(),['s40','s41','s42'])
 assert.equal(pick(0).length,3)
 assert.ok(pick(0).some(id=>!stars.has(id)))
})

test('Cloud ignores a slow snapshot writer after an admin changes the policy in another request',async t=>{
 const {set,detail,calls,onBatch}=fixture(t,'Cloud')
 const started=Promise.withResolvers(),release=Promise.withResolvers()
 onBatch(()=>{started.resolve();return release.promise})
 const original=detail()
 await started.promise
 try{
  assert.equal((await set({...defaults,includePool:false})).status,200)
  assert.deepEqual((await detail()).entry.map(t=>t.id),['lx-1'])
 }finally{release.resolve()}
 await original
 calls.length=0
 assert.deepEqual((await detail()).entry.map(t=>t.id),['lx-1'])
 assert.equal(calls.filter(q=>/FROM user_daily|id='recommendations'/.test(q)).length,1,
  'the winning snapshot and current preferences must be read together without regeneration')
})

for(const platform of ['Node','Cloud']){
 test(platform+' roaming uses shared sources and limit but ignores the daily personal reserve',async t=>{
  const {api,set}=fixture(t,platform)
  const roam=()=>api('getPlaylist','lx','auto-roaming')
  const settings={...defaults,limit:1,personal:0}
  await set(settings)
  const first=(await roam()).playlist
  assert.equal(first.songCount,1)
  await set({...settings,personal:1})
  assert.deepEqual((await roam()).playlist,first)
  await set({...defaults,includeCharts:false})
  assert.deepEqual((await roam()).playlist.entry.map(s=>s.id).sort(),['lx-2','lx-3'])
  await set({...defaults,enabled:false})
  assert.equal((await roam()).error.code,70)
 })
}
