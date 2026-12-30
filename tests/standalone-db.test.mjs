import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readdirSync,readFileSync,rmSync,copyFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {loadWorker} from '../scripts/load-worker.mjs'

const schema=readFileSync('cloud-schema.sql','utf8')
const open=async(file=':memory:')=>(await import('../src/functiongraph/standalone-db.mjs')).openDatabase(file,schema)

test('standalone statements keep distinct bindings, write counts and rows inside a batch',async t=>{
 const {db,close}=await open()
 t.after(close)
 const add=db.prepare('INSERT OR IGNORE INTO user_stars VALUES(?,?,?)')
 const read=db.prepare('SELECT id FROM user_stars WHERE username=? ORDER BY id')
 const result=await db.batch([
  add.bind('a','one','now'),add.bind('a','one','later'),add.bind('a','two','now'),
  read.bind('a'),read.bind('b')
 ])
 assert.deepEqual(result.map(r=>r.meta.changes),[1,0,1,0,0])
 assert.deepEqual(result[3].results.map(row=>row.id),['one','two'])
 assert.deepEqual(result[4].results,[])
 assert.equal(await read.bind('b').first(),null)
 assert.equal((await read.bind('a').all()).results.length,2)
 assert.equal((await db.prepare('UPDATE user_stars SET at=? WHERE id=? RETURNING at').bind('next','one').first()).at,'next')
 assert.equal((await db.prepare('DELETE FROM user_stars WHERE username=?').bind('a').run()).meta.changes,2)
})

test('standalone rolls back a failed batch and enforces cascading subscription deletes',async t=>{
 const {db,close}=await open()
 t.after(close)
 const insert=db.prepare('INSERT INTO playlist_subscriptions(username,sourceId,revision,summary) VALUES(?,?,?,?)')
 const one=insert.bind('a','s','v','{}')
 await assert.rejects(db.batch([one,one]),/unique/i)
 assert.equal(await db.prepare('SELECT * FROM playlist_subscriptions').first(),null)
 const pending=db.prepare('INSERT INTO playlist_sync_pending VALUES(?,?,?,?)').bind('a','s','song','{}')
 await assert.rejects(pending.run(),/foreign key/i)
 await db.batch([one,pending])
 await db.prepare('DELETE FROM playlist_subscriptions').run()
 assert.equal(await db.prepare('SELECT * FROM playlist_sync_pending').first(),null)
})

test('standalone login and private playlists survive reopening only the main SQLite file',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-standalone-'))
 let handle
 t.after(()=>{handle?.close();rmSync(dir,{recursive:true,force:true})})
 const first=join(dir,'first.db'),second=join(dir,'second.db')
 const {default:app}=await loadWorker('src/cloud/cloud-music-worker.js')
 const origin='https://music.example.org'
 const main=randomBytes(16).toString('hex'),guest=randomBytes(16).toString('hex')
 async function send(path,body){
  const pending=[]
  const req=new Request(origin+path,{method:'POST',headers:{origin},body})
  const res=await app.fetch(req,{MUSIC_PASS:main,DB:handle.db},{waitUntil:job=>pending.push(job)})
  await Promise.all(pending)
  return res.json()
 }
 const api=data=>send('/api/sources',new Blob([JSON.stringify({u:'lx',p:main,...data})],{type:'application/json'}))
 async function rest(action,u,p,options={}){
  const json=await send('/rest/'+action+'.view',new URLSearchParams({u,p,f:'json',...options}))
  return json['subsonic-response']
 }
 handle=await open(first)
 assert.equal((await api({action:'addUser',username:'guest',newPassword:guest})).ok,true)
 const {playlist}=await rest('createPlaylist','guest',guest,{name:'Private'})
 assert.ok(playlist?.id)
 handle.close()
 handle=null
 assert.deepEqual(readdirSync(dir),['first.db'])
 copyFileSync(first,second)
 handle=await open(second)
 assert.equal((await rest('ping','guest','wrong')).status,'failed')
 handle.close()
 handle=null
 assert.deepEqual(readFileSync(second),readFileSync(first),'opening a snapshot must not rewrite it')
 handle=await open(second)
 assert.equal((await rest('ping','guest',guest)).status,'ok')
 assert.equal((await api({action:'read',u:'guest',p:guest})).admin,false)
 assert.equal((await rest('getPlaylist','guest',guest,{id:playlist.id})).playlist.name,'Private')
 assert.equal((await rest('getPlaylist','lx',main,{id:playlist.id})).error.code,70)
 assert.equal((await api({action:'setUserEnabled',username:'guest',enabled:false})).ok,true)
 assert.equal((await rest('ping','guest',guest)).status,'failed')
})
