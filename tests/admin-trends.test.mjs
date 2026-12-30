import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {collection} from '../src/library/collection.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'

const day=86400000
const start=Date.parse('2026-12-29T16:00:00Z')
const users=['lx','guest','other','inactive']
async function fixture(t,cloud){
 const root=mkdtempSync(join(tmpdir(),'lx-trends-'))
 const credentials='fixture-pass',song={id:'lx-1',title:'Private title',artist:'Private artist',duration:210}
 const files=new Map(),lib=new Map()
 let api,report,disable,restart
 t.after(()=>{
  for(const c of lib.values())c.close()
  for(const db of files.values())db.close()
  rmSync(root,{recursive:true,force:true})
 })
 const request=(path,body)=>new Request('https://test.example/'+path,{method:'POST',body,
  headers:{'content-type':typeof body==='string'?'application/json':'application/x-www-form-urlencoded'}})
 // Simulate an upgrade in the middle of a day. The old server still has
 // today's first two reports, but cannot reconstruct older complete days.
 for(const name of cloud?['lx']:users){
  const db=new DatabaseSync(join(root,name+'.db'))
  files.set(name,db)
  if(cloud)db.exec(readFileSync('cloud-schema.sql','utf8')+';DROP TABLE IF EXISTS admin_play_days;')
  db.exec('CREATE TABLE IF NOT EXISTS admin_plays(username TEXT,hour INTEGER,day INTEGER,hits INTEGER,PRIMARY KEY(username,hour))')
  if(name==='lx')db.prepare('INSERT INTO admin_plays VALUES(?,?,?,?)').run('lx',0,Math.floor(start/day)+1,2)
 }
 if(cloud){
  const db=files.get('lx')
  for(const user of users)db.prepare('INSERT INTO user_tracks(username,id,source,sourceId,title,artist,added) VALUES(?,?,?,?,?,?,?)')
   .run(user,song.id,'kw','1',song.title,song.artist,'2026')
  const env={MUSIC_PASS:credentials,USERS_JSON:JSON.stringify(Object.fromEntries(users.slice(1).map(u=>[u,credentials])))}
  restart=async()=>{
   const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
   env.DB={prepare(sql){
    const stmt=db.prepare(sql)
    function bind(...args){return {bind,first:async()=>stmt.get(...args),run:async()=>stmt.run(...args),all:async()=>({results:stmt.all(...args)})}}
    return bind()
   },batch:async statements=>Promise.all(statements.map(s=>s.run()))}
   api=req=>worker.fetch(req,env)
  }
  disable=()=>{env.USERS_JSON=JSON.stringify({guest:credentials,other:credentials})}
  report=async(u,submission='true')=>{
   const res=await api(request('rest/scrobble.view',new URLSearchParams({id:song.id,u,p:credentials,submission,f:'json'})))
   assert.equal((await res.json())['subsonic-response'].status,'ok')
  }
 }else{
  restart=async()=>{
   for(const c of lib.values())c.close()
   for(const username of users)lib.set(username,collection(join(root,username+'.db'),{username}))
   const panel=createPanel({testing:true,pass:credentials,dataDir:pathToFileURL(root+'/'),collections:lib.get('lx'),collectionsFor:u=>lib.get(u)})
   for(const name of users)panel.users[name]=credentials
   api=req=>panel.handle(req)
   disable=()=>{delete panel.users.inactive}
  }
  report=async(u,submission='true')=>{
   const result=lib.get(u).handle('scrobble',new URLSearchParams({id:song.id,submission}),[song],'POST')
   assert.deepEqual(result,{})
  }
 }
 await restart()
 const dashboard=async()=>{
  const res=await api(request('api/sources',JSON.stringify({u:'lx',p:credentials,action:'dashboard'})))
  assert.equal(res.status,200)
  return (await res.json()).dashboard
 }
 return {report,restart,disable:()=>disable(),dashboard,db:files.get('lx')}
}

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' keeps a bounded 90-day trend and counts each active account once per period',async t=>{
 let now=start
 t.mock.method(Date,'now',()=>now)
 const {dashboard,report,restart,disable,db}=await fixture(t,cloud)
 const first=await dashboard()
 assert.equal(first.plays,2)
 assert.deepEqual(first.trend?.days.at(-1),{date:'2026-12-30',plays:2,active:1})
 await report('lx')
 await report('guest','false')
 await report('inactive')
 now=start+60*day
 await report('other')
 now=start+83*day
 await report('guest')
 now=start+89*day-1
 await report('guest')
 now++
 await report('guest')
 await report('guest')
 await report('inactive')
 await restart()
 const all=await dashboard()
 assert.deepEqual(all.trend.days.at(-1),{date:'2027-03-29',plays:3,active:2})
 assert.deepEqual(all.trend.active,{7:2,30:3,90:4})
 disable()
 const {trend,hourly,plays}=await dashboard()
 assert.equal(plays,2)
 assert.equal(hourly[0],2)
 assert.equal(trend.days.length,90)
 assert.deepEqual(trend.days[0],{date:'2026-12-30',plays:3,active:1})
 assert.deepEqual(trend.days[1],{date:'2026-12-31',plays:0,active:0})
 assert.deepEqual(trend.days[2],{date:'2027-01-01',plays:0,active:0})
 assert.deepEqual(trend.days.slice(-2),[{date:'2027-03-28',plays:1,active:1},{date:'2027-03-29',plays:2,active:1}])
 assert.deepEqual(trend.active,{7:1,30:2,90:3})
 assert.doesNotMatch(JSON.stringify(trend),/lx|guest|other|inactive|Private|fixture/)
 now+=day
 const next=(await dashboard()).trend
 assert.equal(next.days[0].date,'2026-12-31')
 assert.equal(next.days.reduce((total,d)=>total+d.plays,0),5)
 assert.deepEqual(next.active,{7:1,30:1,90:2})
 for(let i=0;i<95;i++){
  now+=day
  await report('lx')
 }
 const final=(await dashboard()).trend
 assert.equal(final.days.reduce((total,d)=>total+d.plays,0),90)
 assert.deepEqual(final.active,{7:1,30:1,90:1})
 assert.equal(db.prepare("SELECT COUNT(*) n FROM admin_play_days WHERE username='lx'").get().n,90)
})

test('the first Cloud scrobble upgrades old counters before saving once, without requiring an admin visit',async t=>{
 t.mock.method(Date,'now',()=>start)
 const {report,dashboard}=await fixture(t,true)
 await report('lx')
 const {trend,plays}=await dashboard()
 assert.equal(plays,3)
 assert.deepEqual(trend.days.at(-1),{date:'2026-12-30',plays:3,active:1})
})
