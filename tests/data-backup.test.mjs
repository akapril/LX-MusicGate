import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {collection} from '../src/library/collection.mjs'
import {seal,unseal} from '../src/shared/accounts.js'

const tool=fileURLToPath(new URL('../scripts/data-backup.mjs',import.meta.url))
const password='fixture-'+randomBytes(24).toString('hex')
function database(file,label){
 const db=new DatabaseSync(file)
 db.exec('PRAGMA journal_mode=WAL; CREATE TABLE playlists(name TEXT NOT NULL)')
 db.prepare('INSERT INTO playlists VALUES (?)').run(label)
 return db
}
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'lx archive-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const src=join(root,'data'),dst=join(root,'extracted'),archive=join(root,'private.lxbackup')
 mkdirSync(join(src,'users'),{recursive:true})
 const db=database(join(src,'music.db'),'主账号收藏')
 t.after(()=>db.close())
 const run=(args,input=password)=>{
  const {status,stdout,stderr}=spawnSync(process.execPath,[tool,...args],{cwd:root,input:input+'\n',encoding:'utf8',timeout:20000,env:{...process.env,MUSIC_PASS:'not-my-backup-key'}})
  const log=stdout+stderr
  assert.equal(log.includes(password),false)
  assert.equal(log.includes('not-my-backup-key'),false)
  return {status,log}
 }
 function ok(args){const r=run(args);assert.equal(r.status,0,r.log)}
 function fail(args,pattern,pass){
  const r=run(args,pass)
  assert.notEqual(r.status,0,r.log)
  assert.match(r.log,pattern)
 }
 return {src,dst,archive,ok,fail,root}
}

test('encrypted archive round-trips LX settings, account credentials and every SQLite playlist including WAL',t=>{
 const {src,dst,archive,ok,root}=fixture(t)
 const key=randomBytes(32)
 writeFileSync(join(src,'users.key'),key)
 writeFileSync(join(src,'users.json'),JSON.stringify({alice:{enabled:true,credential:seal(key,'alice','test-credential')},disabled:null}))
 writeFileSync(join(src,'source-settings.json'),JSON.stringify({scripts:[{script:'private-script-source',prior:'prior-version'}]}))
 writeFileSync(join(src,'display-settings.json'),'{"foo":"bar"}')
 writeFileSync(join(src,'panel-key'),'pairing-test')
 for(const name of ['.env','secret.json','other.lxbackup'])writeFileSync(join(src,name),'outside-scope')
 writeFileSync(join(root,'secret.json'),'outside-scope')
 const alice=database(join(src,'users','alice.db'),'Alice favourites')
 t.after(()=>alice.close())
 assert.ok(statSync(join(src,'users','alice.db-wal')).size>0)
 ok(['create',archive])
 const encrypted=readFileSync(archive)
 for(const value of [key,password,'SQLite format','source-settings','private-script-source','Alice favourites','outside-scope'])assert.equal(encrypted.includes(value),false)
 ok(['restore',archive,dst])
 assert.deepEqual(readdirSync(dst).sort(),['display-settings.json','music.db','panel-key','source-settings.json','users','users.json','users.key'])
 for(const name of ['users.key','panel-key','display-settings.json','source-settings.json','users.json'])assert.deepEqual(readFileSync(join(dst,name)),readFileSync(join(src,name)))
 const saved=JSON.parse(readFileSync(join(dst,'users.json')))
 assert.equal(unseal(readFileSync(join(dst,'users.key')),'alice',saved.alice.credential),'test-credential')
 assert.equal(saved.disabled,null)
 for(const [file,name] of [['music.db','主账号收藏'],['users/alice.db','Alice favourites']]){
  const db=new DatabaseSync(join(dst,file),{readOnly:true})
  try{assert.equal(db.prepare('SELECT name FROM playlists').get().name,name)}finally{db.close()}
 }
 if(process.platform!=='win32'){
  for(const file of [archive,dst,join(dst,'users'),join(dst,'users.key')])assert.equal(statSync(file).mode&0o077,0)
 }
})

test('bad passwords and damaged archives leave no extracted files or staging data',t=>{
 const {dst,archive,ok,fail,root}=fixture(t)
 fail(['create',archive],/口令/,'')
 assert.ok(!existsSync(archive))
 ok(['create',archive])
 const data=readFileSync(archive)
 fail(['restore',archive,dst],/口令|校验/,password+'-wrong')
 assert.equal(existsSync(dst),false)
 mkdirSync(dst)
 writeFileSync(archive,data.subarray(0,-10))
 fail(['restore',archive,dst],/校验|损坏|口令/)
 data[Math.floor(data.length/2)]^=1
 writeFileSync(archive,data)
 fail(['restore',archive,dst],/校验|损坏|口令/)
 assert.deepEqual(readdirSync(dst),[])
 assert.deepEqual(readdirSync(root).sort(),['data','extracted','private.lxbackup'])
})

test('create never overwrites, restore accepts an empty volume and refuses existing data',t=>{
 const {src,dst,archive,ok,fail}=fixture(t)
 ok(['create',archive,src])
 const before=readFileSync(archive)
 fail(['create',archive],/已存在|覆盖/)
 assert.deepEqual(readFileSync(archive),before)
 mkdirSync(dst)
 ok(['restore',archive,dst])
 writeFileSync(join(dst,'sentinel'),'keep')
 fail(['restore',archive,dst],/空目录|覆盖/)
 assert.equal(readFileSync(join(dst,'sentinel'),'utf8'),'keep')
 fail(['restore',archive,src],/空目录|覆盖/)
})

test('backup rejects links, corrupted SQLite, missing keys and recursion into the source',t=>{
 const {src,dst,archive,root,fail}=fixture(t)
 fail(['create',join(src,'out.lxbackup')],/目录/)
 writeFileSync(join(src,'users.json'),'{"alice":{"credential":"unreadable"}}')
 fail(['create',archive],/密钥/)
 rmSync(join(src,'users.json'))
 if(process.platform!=='win32'){
  symlinkSync(root,join(src,'display-settings.json'))
  fail(['create',archive],/链接|常规文件/)
  rmSync(join(src,'display-settings.json'))
  symlinkSync(src,dst)
  fail(['create',archive,dst],/链接|目录/)
 }
 writeFileSync(join(src,'users','bob.db'),'not a sqlite database')
 fail(['create',archive],/数据库/)
 assert.equal(existsSync(archive),false)
})


test('restoring a production-schema library preserves independent playlists and account scope',t=>{
 const {root,dst,archive,ok}=fixture(t)
 const source=join(root,'volume')
 mkdirSync(join(source,'users'),{recursive:true})
 const accounts=[['lx','music.db'],['guest','users/guest.db']]
 for(const [username,file] of accounts){
  const db=collection(join(source,file),{username,recommendations:true})
  try{db.handle('createPlaylist',new URLSearchParams({name:'Private '+username}),[],'POST')}
  finally{db.close()}
 }
 ok(['create',archive,source])
 ok(['restore',archive,dst])
 for(const [username,file] of accounts){
  const db=collection(join(dst,file),{username})
  try{
   const data=db.handle('getPlaylists',new URLSearchParams(),[],'GET')
   assert.deepEqual(data.playlists.playlist.map(row=>row.name),['Private '+username])
  }finally{db.close()}
 }
})
