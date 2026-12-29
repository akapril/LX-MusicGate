import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {createPanel} from '../src/settings/panel.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'
import {createSourceHealth} from '../src/shared/source-health.js'

const script=(version='1.0',name='Test')=>'/*\n @name '+name+'\n @version '+version+'\n */\n'+
 'lx.on("request",({info})=>info.type==="320k"?"https://example.org/demo.mp3?token=private":"");'+
 'lx.send("inited",{status:true,sources:{kw:{actions:["musicUrl"],qualitys:["128k","320k"]}}})'
const url='https://example.org/source.js?token=private'

async function fixture(t,cloud){
 const dir=mkdtempSync(join(tmpdir(),'lx-script-management-'))
 const source={current:script(),requests:0}
 const get=async value=>{
  assert.equal(value,url)
  source.requests++
  return source.fetch?source.fetch():source.current
 }
 const search=q=>q==='demo'?[{source:'kw',sourceId:'7',title:'demo',artist:'test',duration:150,refs:{rid:'7'}}]:[]
 let dispatch,restart,refresh,sql
 t.after(()=>{sql?.close();rmSync(dir,{force:true,recursive:true})})
 if(!cloud){
  restart=()=>{
   const panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass:'demo',fallbackSearch:search,importer:get})
   panel.users.guest='demo'
   dispatch=req=>panel.handle(req)
   refresh=()=>panel.refreshScripts()
  }
 }else{
  sql=new DatabaseSync(':memory:')
  sql.exec(readFileSync('cloud-schema.sql','utf8'))
  const DB={prepare(q){
   const stmt=sql.prepare(q)
   function bind(...args){return {bind,first:async()=>stmt.get(...args),run:async()=>stmt.run(...args),all:async()=>({results:stmt.all(...args)})}}
   return bind()
  },async batch(queries){
   sql.exec('BEGIN')
   try{const result=await Promise.all(queries.map(s=>s.run()));sql.exec('COMMIT');return result}
   catch(e){sql.exec('ROLLBACK');throw e}
  }}
  const env={MUSIC_PASS:'demo',USERS_JSON:'{"guest":"demo"}',DB}
  t.mock.method(globalThis,'fetch',async raw=>{
   const u=new URL(raw)
   if(u.hostname==='search.kuwo.cn')return Response.json({abslist:search(u.searchParams.get('all')).map(r=>({
    MUSICRID:'MUSIC_'+r.sourceId,SONGNAME:r.title,ARTIST:r.artist,DURATION:r.duration
   }))})
   return new Response(await get(u.href))
  })
  restart=async()=>{
   const api=await loadWorker('src/cloud/settings-api.js')
   dispatch=req=>api.handleApi(req,env)
   refresh=()=>api.refreshCloudScripts(DB)
  }
 }
 await restart()
 async function send(action,fields={},u='lx'){
  const r=await dispatch(new Request('https://example.org/api/sources',{method:'POST',
   headers:{'content-type':'application/json'},body:JSON.stringify({u,p:'demo',action,...fields})}))
  return {status:r.status,...await r.json()}
 }
 return {send,source,restart,refresh:()=>refresh()}
}

test('per-script stats use the latest 100 resolution attempts, protect request details and reset on version change',()=>{
 const health=createSourceHealth()
 const entry={id:'main',updatedAt:'v1'}
 for(let i=0;i<100;i++)health.record('kw',entry,true,{ms:i})
 health.record('kw',entry,false,{ms:100,reason:'timeout'})
 assert.deepEqual(health.summary(entry),{total:100,successes:99,avgMs:51,lastFailure:'timeout'})
 health.record('kw',entry,false,{ms:123,reason:'private?token'})
 assert.equal(health.summary(entry).lastFailure,'unavailable')
 assert.equal(health.summary({...entry,updatedAt:'v2'}),null)
})

for(const cloud of [false,true]){
 const side=cloud?'Cloud':'Node'
 test(side+' targeted checks resolve only declared platform/quality without exposing or caching a URL',async t=>{
  const {send}=await fixture(t,cloud)
  const {scripts}=await send('addScript',{script:script()})
  const [{id}]=scripts
  assert.deepEqual(scripts[0].qualities,{kw:['128k','320k']})
  const fields={id,source:'kw',query:'demo',probeQuality:'320k'}
  const probe=changes=>send('probeScript',{...fields,...changes})
  assert.equal((await send('probeScript',fields,'guest')).status,403)
  const ok=await probe()
  assert.equal(ok.ok,true)
  assert.equal(ok.result.ok,true)
  assert.ok(ok.result.ms>=0)
  assert.doesNotMatch(JSON.stringify(ok),/https:|private|token|lx\.send/)
  assert.equal((await probe({probeQuality:'128k'})).result.reason,'unavailable')
  assert.equal((await probe({query:'missing'})).result.reason,'no-match')
  assert.equal((await probe({source:'tx'})).status,400)
  assert.equal((await probe({probeQuality:'flac'})).status,400)
  assert.equal((await probe({id:'other'})).status,400)
  assert.equal((await send('listScripts')).scripts[0].stats,null)
 })
 test(side+' moves a script to the requested priority and rejects invalid positions',async t=>{
  const {send}=await fixture(t,cloud)
  for(let i=1;i<=3;i++)await send('addScript',{script:script('v'+i)})
  const {scripts}=await send('listScripts')
  const id=scripts[2].id
  assert.equal((await send('moveScript',{id,position:3})).ok,false)
  const changed=await send('moveScript',{id,position:0})
  assert.deepEqual(changed.scripts.map(s=>s.version),['v3','v1','v2'])
  assert.deepEqual((await send('listScripts')).scripts.map(s=>s.priority),[0,1,2])
 })
}
