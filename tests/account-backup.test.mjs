import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {collection} from '../src/library/collection.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'

const {default:cloud}=await loadWorker('src/cloud/cloud-music-worker.js')
const id='lx-first',when='2026-01-01T00:00:00.000Z'
const sample={
 format:'lx-music-gate',version:1,username:'lx',createdAt:when,
 tracks:[{id,source:'kw',sourceId:'345',title:'Fixture',artist:'Artist',album:'',duration:60,refs:{rid:'345'},added:when}],
 playlists:[{id:'pl-first',name:'List',entries:[id,id],comment:'',created:when,changed:when,shared:0,importKey:null}],
 stars:[{id,at:when}],stats:[{id,plays:21,lastMs:100,rating:3}],
 marks:[{id,position:200,comment:'remember',created:when,changed:when}],
 queue:{ids:[id,id],idx:1,position:1000,changed:when,changedBy:'fixture'},
 settings:{display:{titleSuffix:true,includeChartsInPlaylists:false,enabledCharts:[]},quality:'flac',streamMode:'proxy'}
}

function service(t,platform){
 const path=mkdtempSync(join(tmpdir(),'lx-user-backup-'))
 const users={guest:'guest-pass'}
 const stores=new Map()
 let dispatch,sql,create,fail
 if(platform==='Node'){
  writeFileSync(join(path,'users.json'),JSON.stringify(users))
  const collectionsFor=username=>{
   if(!stores.has(username))stores.set(username,collection(join(path,username+'.db'),{username}))
   return stores.get(username)
  }
  sql=new DatabaseSync(join(path,'lx.db'))
  create=()=>{
   const panel=createPanel({dataDir:pathToFileURL(path+'/'),pass:'test-login',collections:collectionsFor('lx'),collectionsFor})
   dispatch=req=>panel.handle(req)
  }
  create()
  fail=()=>sql.exec("CREATE TRIGGER broken BEFORE INSERT ON stars BEGIN SELECT RAISE(ABORT, 'mock-error'); END;")
 }else{
  sql=new DatabaseSync(':memory:')
  sql.exec(readFileSync('cloud-schema.sql','utf8'))
  const DB={
   prepare(q){
    const stmt=sql.prepare(q)
    function bind(...args){
     return {bind,first:async()=>stmt.get(...args),all:async()=>({results:stmt.all(...args)}),run:async()=>q.startsWith('SELECT')?{results:stmt.all(...args)}:stmt.run(...args)}
    }
    return bind()
   },
   async batch(statements){
    sql.exec('BEGIN')
    try{const results=await Promise.all(statements.map(s=>s.run()));sql.exec('COMMIT');return results}
    catch(error){sql.exec('ROLLBACK');throw error}
   }
  }
  dispatch=req=>cloud.fetch(req,{DB,MUSIC_PASS:'test-login',USERS_JSON:JSON.stringify(users)})
  fail=()=>sql.exec("CREATE TRIGGER broken BEFORE INSERT ON user_stars BEGIN SELECT RAISE(ABORT, 'mock-error'); END;")
 }
 t.after(()=>{sql.close();for(const store of stores.values())store.close();rmSync(path,{recursive:true,force:true})})
 const send=async(action,fields={},u='lx')=>{
  const res=await dispatch(new Request('https://fixture.test/api/sources',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({action,u,p:users[u]||'test-login',...fields})}))
  return {status:res.status,...await res.json()}
 }
 return {send,fail,sql,reload:()=>create?.()}
}

for(const platform of ['Node','Cloud']){
 test(platform+' previews and merges account data, retains order, restores settings only on request',async t=>{
  const {send,reload}=service(t,platform)
  const preview=await send('previewBackup',{backup:sample})
  assert.equal(preview.status,200)
  assert.equal(preview.counts.playlists,1)
  assert.equal((await send('exportBackup')).backup.playlists.length,0)
  assert.equal((await send('restoreBackup',{backup:sample})).status,400)
  const restore=(backup,settings=false)=>send('restoreBackup',{backup,confirm:true,restoreSettings:settings})
  assert.equal((await restore(sample)).status,200)
  assert.notEqual((await send('exportBackup')).backup.settings.quality,'flac')
  const changed=structuredClone(sample)
  changed.playlists[0].name='Do not replace'
  assert.equal((await restore(changed,true)).status,200)
  reload()
  const {backup}=await send('exportBackup')
  for(const k of ['tracks','playlists','stars','stats','marks','queue','settings'])assert.deepEqual(backup[k],sample[k],k)
  assert.doesNotMatch(JSON.stringify(backup),/test-login|guest-pass|script|cookie|token/i)
  assert.equal((await send('exportBackup',{},'guest')).backup.tracks.length,0)
 })

 test(platform+' rejects an invalid file before writing, protects owner and administrator preferences',async t=>{
  const {send}=service(t,platform)
  const restore=(backup,u='lx')=>send('restoreBackup',{backup,confirm:true},u)
  for(const changes of [{version:2},{playlists:[{...sample.playlists[0],id:'auto-roaming'}]},{queue:{...sample.queue,idx:7}},{stars:[{id,at:when},{id,at:when}]},
   {tracks:[{...sample.tracks[0],refs:{url:'https://invalid.test'}}]},{settings:{...sample.settings,script:'forbidden'}}]){
   assert.equal((await restore({...sample,...changes})).status,400)
  }
  assert.equal((await send('exportBackup')).backup.tracks.length,0)
  assert.equal((await restore(sample,'guest')).status,403)
  assert.equal((await restore({...sample,username:'guest'},'guest')).status,403)
  const guest={...sample,username:'guest',settings:undefined}
  assert.equal((await restore(guest,'guest')).status,200)
  const result=(await send('exportBackup',{},'guest')).backup
  assert.equal(result.stats[0].plays,21)
  assert.equal(result.settings,undefined)
  assert.equal((await send('exportBackup')).backup.stats.length,0)
 })

 test(platform+' rolls back partial writes on a database error',async t=>{
  const {send,fail}=service(t,platform)
  fail()
  const r=await send('restoreBackup',{backup:sample,confirm:true,restoreSettings:true})
  assert.equal(r.status,500)
  const {backup}=await send('exportBackup')
  assert.equal(backup.tracks.length,0)
  assert.equal(backup.playlists.length,0)
  assert.notEqual(backup.settings.quality,'flac')
 })
}

test('a real Node library and its private references round-trip to Cloud and a clean Node account',async t=>{
 const a=service(t,'Node'),b=service(t,'Cloud'),c=service(t,'Node')
 const refs=JSON.stringify({rid:'345',url:'https://private.example/token',cookie:'private',
  _alts:[{source:'tx',sourceId:'abcd',title:'Fixture',artist:'Artist',duration:60,refs:{mid:'abcd',token:'private'}}]})
 const listKey='wy:123:'+'0'.repeat(32)+':'+'1'.repeat(32)+':11'
 a.sql.prepare('INSERT INTO lx_tracks VALUES(?,?,?,?,?,?,?)').run(id,'kw','345','Fixture','Artist','',60)
 a.sql.prepare('INSERT INTO lx_identifiers VALUES(?,?)').run(id,refs)
 a.sql.prepare('INSERT INTO playlists VALUES(?,?,?,?,?,?,?,?)').run('pl-tested','Fixture','',0,when,when,JSON.stringify([id,id]),listKey)
 a.sql.prepare('INSERT INTO stars VALUES(?,?)').run(id,when)
 a.sql.prepare('INSERT INTO discovery_stats VALUES(?,?,?,?)').run(id,42,2345,5)
 const get=async service=>(await service.send('exportBackup')).backup
 const backup=await get(a)
 assert.equal(backup.tracks[0].refs._alts[0].refs.mid,'abcd')
 assert.doesNotMatch(JSON.stringify(backup),/private|cookie|token/)
 for(const target of [b,c]){
  const r=await target.send('restoreBackup',{backup:await get(target===b?a:b),confirm:true})
  assert.equal(r.status,200)
  const result=await get(target)
  for(const key of ['tracks','playlists','stars','stats'])assert.deepEqual(result[key],backup[key])
 }
})

test('backup refuses too-large inputs before a transaction and a guest cannot import global options',async t=>{
 for(const platform of ['Node','Cloud']){
  const {send}=service(t,platform)
  const copy={...sample,playlists:Array.from({length:1024},(_,i)=>({...sample.playlists[0],id:'pl-'+i,comment:'x'.repeat(4000)}))}
  assert.equal((await send('restoreBackup',{backup:copy,confirm:true})).status,413)
  assert.equal((await send('exportBackup')).backup.tracks.length,0)
  assert.equal((await send('restoreBackup',{backup:{...sample,username:'guest',settings:undefined},confirm:true,restoreSettings:true},'guest')).status,403)
 }
})

for(const platform of ['Node','Cloud']){
 test(platform+' imports songs from auto mode backups and validates settings before writing',async t=>{
  const {send,reload}=service(t,platform)
  const backup=structuredClone(sample)
  backup.settings.streamMode='auto'
  assert.equal((await send('previewBackup',{backup})).status,200)
  const restore=restoreSettings=>send('restoreBackup',{backup,confirm:true,restoreSettings})
  if(platform==='Cloud'){
   assert.equal((await restore(true)).status,400)
   assert.equal((await send('exportBackup')).backup.tracks.length,0)
   assert.equal((await restore(false)).status,200)
  }else{
   assert.equal((await restore(true)).status,200)
   reload()
  }
  const result=(await send('exportBackup')).backup
  assert.deepEqual(result.tracks,sample.tracks)
  assert.equal(result.settings.streamMode==='auto',platform==='Node')
 })
}
