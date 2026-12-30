import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {loadWorker} from '../scripts/load-worker.mjs'
import {checkHealth,verifyHealth} from '../scripts/release/health.mjs'
import settings from '../src/cloud/cloud-entry.js'
import {createPanel} from '../src/settings/panel.mjs'
import {collection} from '../src/library/collection.mjs'

const config={nodeUrl:'http://127.0.0.1:18726',cloudUrl:'https://music.example.org',
 settingsUrl:'https://settings.test.workers.dev',password:'测试:&+1',cloudPassword:'另一个口令'}
const {default:local}=await loadWorker()
const {default:remote}=await loadWorker('src/cloud/cloud-music-worker.js')

// Route the actual three request handlers to temporary databases, without opening a port.
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'lx-release-health-'))
 const sql=new DatabaseSync(':memory:'),collections=collection(':memory:')
 t.after(()=>{sql.close();collections.close();rmSync(dir,{recursive:true,force:true})})
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const DB={prepare(query){
  const stmt=sql.prepare(query)
  function bind(...args){return {bind,first:async()=>stmt.get(...args),run:async()=>stmt.run(...args),all:async()=>({results:stmt.all(...args)})}}
  return bind()
 },batch:statements=>Promise.all(statements.map(s=>s.run()))}
 const env={AUTH_HASH:createHash('sha256').update('lx:'+config.password).digest('hex'),
  PRIVATE_ORIGIN:'https://demo.example.ts.net:10443',PANEL_KEY:'bc'.repeat(32)}
 writeFileSync(join(dir,'panel-key'),env.PANEL_KEY)
 writeFileSync(join(dir,'panel-origin'),config.settingsUrl)
 const panel=createPanel({testing:true,dataDir:pathToFileURL(dir+'/'),pass:config.password,collections})
 const calls=[]
 async function send(url,options){
  const request=new Request(url,options)
  const {origin,pathname,search}=new URL(request.url)
  const action=pathname==='/api/sources'?(await request.clone().json()).action:pathname
  calls.push({origin,action,search,redirect:request.redirect,signal:options.signal})
  if(origin===config.settingsUrl)return settings.fetch(request,env)
  if(origin===config.cloudUrl)return remote.fetch(request,{DB,MUSIC_PASS:config.cloudPassword})
  if(origin!==config.nodeUrl)throw Error('unexpected host')
  return pathname.startsWith('/rest/')?local.fetch(request,{users:panel.users}):panel.handle(request)
 }
 return {calls,env,send}
}

test('a failed function probe blocks verification only on configured services after deployment',async t=>{
 const {calls,send}=fixture(t)
 await checkHealth({...config,nodeFunction:true},{node:true,legacy:true},send)
 assert.ok(!calls.some(x=>x.action==='probeFunctionGraph'))
 await assert.rejects(checkHealth({...config,nodeFunction:true},{node:true},send),/probeFunctionGraph/)
 await assert.rejects(checkHealth({...config,cloudFunction:true},{cloud:true},send),/probeFunctionGraph/)
})

test('release checks authenticate both services and the paired grant, using only read actions and no credentials in URLs',async t=>{
 const {calls,send}=fixture(t)
 await checkHealth(config,{node:true,cloud:true},send)
 const actions=origin=>calls.filter(c=>c.origin===origin).map(c=>c.action).sort()
 const direct=['/settings','/rest/ping.view','read','dashboard','listUsers','listScripts','listTasks','listSubscriptions','listAudit','getRecommendationSettings','getMaintenanceSettings']
 assert.deepEqual(actions(config.cloudUrl),direct.sort())
 assert.deepEqual(actions(config.nodeUrl),[...direct,'read'].sort())
 assert.deepEqual(actions(config.settingsUrl),['/settings'])
 assert.ok(calls.every(c=>!c.search&&c.redirect==='error'&&c.signal instanceof AbortSignal))
})

test('cloud-only deployment fails when the paired page issues a token rejected by Node',async t=>{
 const {send,env}=fixture(t)
 env.PANEL_KEY='ca'.repeat(32)
 await assert.rejects(checkHealth(config,{cloud:true},send),/配对.*401/)
})

test('legacy checks accept an older settings page but current checks require the new UI',async t=>{
 const {calls,send}=fixture(t)
 const old=async(url,options)=>String(url).endsWith('/settings')?
  new Response((await (await send(url,options)).text()).replace('id="dashboard"','id="old"')):send(url,options)
 await checkHealth(config,{node:true,legacy:true},old)
 assert.ok(calls.every(c=>c.origin===config.nodeUrl&&!['dashboard','listTasks'].includes(c.action)))
 await assert.rejects(checkHealth(config,{node:true},old),/Node.*settings/)
})

test('an HTTP 200 with failed authentication or malformed management data cannot pass a release',async t=>{
 const {send}=fixture(t)
 await assert.rejects(checkHealth({...config,password:'bad'},{node:true},send),/Node.*ping/)
 await assert.rejects(checkHealth(config,{node:true},(url,opts)=>
  String(opts.body).includes('listTasks')?Response.json({ok:true,tasks:null}):send(url,opts)),/Node.*listTasks/)
})

test('health checks reject public HTTP before sending credentials and never print untrusted errors',async()=>{
 let count=0
 const fail=()=>{count++;throw Error(config.password)}
 await assert.rejects(checkHealth({...config,nodeUrl:'http://localhost.example.org'},{node:true},fail),/HTTPS/)
 assert.equal(count,0)
 await assert.rejects(checkHealth(config,{node:true},fail),error=>!error.message.includes(config.password))
})

test('the edge can still serve an old action after the dashboard switches, require a full fresh pass',async t=>{
 const {send,calls}=fixture(t)
 const waits=[]
 let stale=3
 await verifyHealth(config,{cloud:true},async(url,opts)=>{
  if(String(opts.body).includes('listTasks')&&stale-->0)return Response.json({message:'Unknown action'},{status:400})
  return send(url,opts)
 },async ms=>waits.push(ms))
 assert.equal(waits.length,3)
 assert.equal(calls.filter(x=>x.action==='dashboard').length,4)
 assert.equal(calls.at(-1).origin,config.nodeUrl)
})

test('a persistent edge failure must still stop the release after bounded retries',async()=>{
 let elapsed=0
 await assert.rejects(verifyHealth(config,{cloud:true},async()=>new Response('offline',{status:503}),
  async ms=>{elapsed+=ms;if(elapsed>90000)throw Error('unbounded')}),/Cloud.*503/)
 assert.ok(elapsed>=45000&&elapsed<=90000)
})

test('release requires a working trend and admin settings for each service',async t=>{
 const {send}=fixture(t)
 for(const action of ['dashboard','listAudit','getRecommendationSettings','getMaintenanceSettings']){
  await assert.rejects(checkHealth(config,{node:true},(url,options)=>
   String(options.body).includes(action)?Response.json({ok:true,dashboard:{hourly:Array(24).fill(0)},settings:{},entries:null}):send(url,options)),
   error=>error.message.includes(action))
 }
})
