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

async function fixture(t,cloud){
 const dir=mkdtempSync(join(tmpdir(),'lx-dash-'))
 const name='Private song',password='test-secret'
 const env={MUSIC_PASS:password,USERS_JSON:JSON.stringify({guest:password})}
 const request=(path,data)=>new Request('https://test.example/'+path,{method:'POST',body:data,
  headers:{'content-type':typeof data==='string'?'application/json':'application/x-www-form-urlencoded'}})
 let settings,report,restart,db,collections={}
 t.after(()=>{db?.close();for(const s of Object.values(collections))s.close();rmSync(dir,{recursive:true,force:true})})
 if(cloud){
  db=new DatabaseSync(':memory:')
  db.exec(readFileSync('cloud-schema.sql','utf8'))
  db.exec('DROP TABLE IF EXISTS admin_plays')
  for(const user of ['lx','guest','old']){
   db.prepare('INSERT INTO user_tracks(username,id,source,sourceId,title,artist,added) VALUES(?,?,?,?,?,?,?)').run(user,'lx-1','kw','1',name,'Secret artist','2026')
   db.prepare("INSERT INTO user_playlists(id,username,name,created,changed,entries) VALUES(?,?,?,'2026','2026','[]')").run('pl-'+user,user,name)
  }
  const DB={prepare(sql){
   const s=db.prepare(sql)
   function bind(...args){return {bind,first:async()=>s.get(...args),run:async()=>s.run(...args),all:async()=>({results:s.all(...args)})}}
   return bind()
  },batch:stmts=>Promise.all(stmts.map(s=>s.run()))}
  restart=async()=>{
   const {default:worker}=await loadWorker('src/cloud/cloud-music-worker.js')
   env.DB={...DB}
   settings=req=>worker.fetch(req,env)
   report=async(user,fields={})=>{
    const r=await settings(request('rest/scrobble.view',new URLSearchParams({u:user,p:password,f:'json',id:'lx-1',...fields})))
    assert.equal((await r.json())['subsonic-response'].status,'ok')
   }
  }
 }else{
  restart=async()=>{
   for(const s of Object.values(collections))s.close()
   for(const username of ['lx','guest']){
    const lib=collection(join(dir,username+'.db'),{username})
    collections[username]=lib
    lib.importLists([{name,tracks:[{title:name,artist:'Secret artist',source:'kw',sourceId:'1'}]}])
   }
   const panel=createPanel({testing:true,monitorFactory:({cache})=>({snapshot:()=>({samples:[],entries:cache()})}),accessInfo:async()=>({tailscale:"online",links:[]}),dataDir:pathToFileURL(dir+'/'),pass:password,collections:collections.lx,collectionsFor:u=>collections[u]})
   panel.users.guest=password
   settings=req=>panel.handle(req)
   report=async(user,fields={})=>collections[user].handle('scrobble',new URLSearchParams({id:'local-1',...fields}),[{title:name,id:'local-1',duration:200,artist:'Test'}],'POST')
  }
 }
 await restart()
 const summary=async(u='lx',p=password)=>{
  const res=await settings(request('api/sources',JSON.stringify({action:'dashboard',u,p})))
  return {status:res.status,...await res.json()}
 }
 return {summary,report,restart}
}

for(const cloud of [false,true])test((cloud?'Cloud':'Node')+' dashboard is admin-only, aggregates enabled libraries and counts submissions once per reported play',async t=>{
 let time=Date.parse('2026-12-29T14:00Z')
 t.mock.method(Date,'now',()=>time)
 const {summary,report,restart}=await fixture(t,cloud)
 assert.equal((await summary('guest')).status,403)
 assert.equal((await summary('lx','invalid')).status,401)
 await report('guest',{submission:'false'})
 await report('guest')
 await report('guest')
 time+=3600000
 await report('lx')
 await restart()
 const result=await summary()
 assert.equal(result.status,200)
 assert.equal(result.ok,true)
 const {dashboard:d}=result
 assert.equal(d.access?.tailscale,cloud?undefined:'online')
 assert.deepEqual(d.performance,cloud?undefined:{samples:[],entries:0})
 assert.equal(d.users,2)
 assert.equal(d.playlists,2)
 assert.equal(d.tracks,2)
 assert.equal(d.subscriptions,0)
 assert.equal(d.taskErrors,0)
 assert.equal(d.plays,3)
 assert.equal(d.hourly.length,24)
 assert.deepEqual(d.hourly.slice(22),[2,1])
 assert.equal(d.scripts.total,0)
 assert.equal(d.playback.total,0)
 assert.doesNotMatch(JSON.stringify(d),/Private song|guest|Secret artist|test-secret/)
 time+=3600000
 assert.equal((await summary()).dashboard.plays,0)
 await report('guest')
 const next=(await summary()).dashboard
 assert.equal(next.hourly[0],1)
 assert.equal(next.plays,1)
})
