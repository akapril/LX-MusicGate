import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {build} from 'esbuild'
import {collection} from './collection.mjs'
import cloudEntry from './cloud-entry.js'
import {access} from './panel-auth.mjs'

const out=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))

const sha=s=>createHash('sha256').update(s).digest('hex')
const md5=s=>createHash('md5').update(s).digest('hex')

test('worker authenticates multiple users with isolated playlists, stars and history',async t=>{
 const passA=randomBytes(12).toString('hex')
 const passB=randomBytes(12).toString('hex')
 const dbA=collection(':memory:',{username:'lx'})
 const dbB=collection(':memory:',{username:'guest'})
 t.after(()=>{dbA.close();dbB.close()})
 const env={
  users:{lx:passA,guest:passB},
  collections:dbA,
  collectionsFor:u=>u==='guest'?dbB:dbA
 }
 const api=async(u,auth,action,params={})=>{
  const r=await worker.fetch(new Request('http://localhost/rest/'+action+'.view?'+new URLSearchParams({u,f:'json',...auth,...params})),env)
  return (await r.json())['subsonic-response']
 }

 // Auth checks: correct, wrong cross-user, MD5 token salt
 assert.equal((await api('lx',{p:passA},'ping')).status,'ok')
 assert.equal((await api('guest',{p:passB},'ping')).status,'ok')
 assert.equal((await api('guest',{p:passA},'ping')).error.code,40)
 const salt='s123'
 assert.equal((await api('guest',{t:md5(passB+salt),s:salt},'ping')).status,'ok')

 // getUser respects current user and blocks peeking at another user
 assert.equal((await api('guest',{p:passB},'getUser')).user.username,'guest')
 assert.equal((await api('guest',{p:passB},'getUser',{username:'lx'})).error.code,50)

 // Isolated playlists, stars and play history
 const created=await api('guest',{p:passB},'createPlaylist',{name:'Guest Only',songId:'s1'})
 assert.equal(created.playlist.owner,'guest')
 assert.equal((await api('guest',{p:passB},'getPlaylists')).playlists.playlist.length,1)
 assert.equal((await api('lx',{p:passA},'getPlaylists')).playlists.playlist.length,0)

 await api('guest',{p:passB},'star',{id:'s1'})
 assert.equal((await api('guest',{p:passB},'getStarred2')).starred2.song.length,1)
 assert.equal((await api('lx',{p:passA},'getStarred2')).starred2.song.length,0)

 await api('guest',{p:passB},'savePlayQueue',{id:'s1',current:'s1',position:'100'})
 assert.equal((await api('guest',{p:passB},'getPlayQueue')).playQueue.username,'guest')
 assert.equal((await api('lx',{p:passA},'getPlayQueue')).playQueue.entry.length,0)
})

test('cloud-entry supports both AUTH_HASH (lx) and AUTH_HASHES (extra users)',()=>{
 const env={
  AUTH_HASH:sha('lx:secretA'),
  AUTH_HASHES:sha('guest:secretB'),
  PANEL_KEY:'a'.repeat(64),
  PRIVATE_ORIGIN:'https://demo.example.ts.net:10443'
 }
 const req=auth=>new Request('https://settings.example.workers.dev/settings',{headers:auth?{Authorization:'Basic '+Buffer.from(auth).toString('base64')}:{}})
 const rLx=cloudEntry.fetch(req('lx:secretA'),env)
 assert.equal(rLx.status,200)
 const rGuest=cloudEntry.fetch(req('guest:secretB'),env)
 assert.equal(rGuest.status,200)
 const rBad=cloudEntry.fetch(req('guest:secretA'),env)
 assert.equal(rBad.status,401)
 const rNone=cloudEntry.fetch(req(),env)
 assert.equal(rNone.status,401)
})

test('panel-auth accepts any configured password on private origin',()=>{
 const {check}=access(new Request('https://demo.example.ts.net:10443/api/sources'),{
  privateOrigin:'https://demo.example.ts.net:10443',cloudOrigin:'',key:'b'.repeat(64),pass:'p1',passes:['p1','p2']
 })
 assert.equal(check('p1'),true)
 assert.equal(check('p2'),true)
 assert.equal(check('wrong'),false)
})
