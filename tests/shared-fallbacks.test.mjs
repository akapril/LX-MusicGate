import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import * as sharing from '../src/library/shared-fallbacks.mjs'

const id='lx-'+'1'.repeat(32),second='lx-'+'2'.repeat(32)
function library(path=':memory:'){
 const db=new DatabaseSync(path)
 db.exec(`CREATE TABLE lx_tracks(id TEXT PRIMARY KEY,source,sourceId,title,artist,album,duration);
 CREATE TABLE lx_identifiers(id TEXT PRIMARY KEY,extra TEXT);
 INSERT INTO lx_tracks VALUES('${id}','wy','1','song','artist','album',180),('${second}','kw','2','song','artist','album',180)`)
 db.prepare('INSERT INTO lx_identifiers VALUES(?,?)').run(id,JSON.stringify({_alts:[{source:'kw',sourceId:'3'}]}))
 return db
}
test('indexed peer reader handles pre-upgrade databases and selects only requested rows with alternatives',t=>{
 const db=library()
 t.after(()=>db.close())
 const read=sharing.fallbackReader(db)
 assert.deepEqual(read([second]),[])
 assert.deepEqual(read([id]).map(r=>[r.id,r.source,r.learned]),[[id,'wy',null]])
 db.exec(`CREATE TABLE lx_fallbacks(id TEXT PRIMARY KEY,alts TEXT);
 INSERT INTO lx_fallbacks VALUES('${second}','[{"source":"tx","sourceId":"4"}]')`)
 const current=sharing.fallbackReader(db)
 assert.deepEqual(current([second,id]).map(r=>r.id),[second,id])
 db.exec('DELETE FROM lx_fallbacks')
 assert.deepEqual(current([second]),[])
})
test('only active accounts with import access can lend or receive IDs, and stale queries never bypass revocation',t=>{
 const names=['lx','guest','private','bad'],denied=new Set(['private'])
 const db=library()
 t.after(()=>db.close())
 const seen=[]
 const pool=sharing.sharedFallbackPool({accounts:()=>names,allowed:u=>!denied.has(u),
  opened:user=>({readFallbacks:ids=>{
   seen.push(user)
   if(user==='bad')throw Error('unavailable')
   return sharing.fallbackReader(db)(ids)
  }})})
 t.after(()=>pool.close())
 const query=pool.forUser('guest')
 assert.equal(query([id,id]).get(id).length,1)
 assert.deepEqual(seen,['lx','bad'])
 denied.add('lx')
 assert.equal(query([id]).size,0)
 denied.clear()
 names.splice(0,1)
 assert.equal(query([id]).get(id).length,1)
 denied.add('guest')
 assert.equal(query([id]).size,0)
})
test('cold peer lookup does not create accounts or migrate old databases, and yields to the opened collection',t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-ids-'))
 const file=u=>join(dir,u+'.db')
 const names=['lx','guest','missing','../unsafe']
 library(file('guest')).close()
 const open=new Map()
 const pool=sharing.sharedFallbackPool({accounts:()=>names,allowed:()=>true,opened:u=>open.get(u),file})
 t.after(()=>{pool.close();rmSync(dir,{recursive:true,force:true})})
 const query=pool.forUser('lx')
 assert.equal(query([id]).get(id).length,1)
 assert.equal(existsSync(file('missing')),false)
 const check=new DatabaseSync(file('guest'),{readOnly:true})
 assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE name='lx_fallbacks'").get(),undefined)
 check.close()
 open.set('guest',{readFallbacks:()=>[]})
 assert.equal(query([id]).size,0)
})

test('two independent libraries reuse learned and imported IDs, never playlists, credentials or private state',async t=>{
 const {collection}=await import('../src/library/collection.mjs')
 const active=new Map(),names=['lx','guest']
 const pool=sharing.sharedFallbackPool({accounts:()=>names,allowed:u=>names.includes(u),opened:u=>active.get(u)})
 t.after(()=>{pool.close();for(const c of active.values())c.close()})
 const primary={source:'wy',sourceId:'12',title:'共享样本',artist:'测试',album:'合辑',duration:200}
 const alt={...primary,source:'kw',sourceId:'21',refs:{rid:'21'}}
 const other={...primary,sourceId:'13'}
 const setup=(username,tracks)=>{
  const c=collection(':memory:',{username,sharedFallbacks:pool.forUser(username)})
  active.set(username,c)
  c.importLists([{name:username,tracks}])
  return c
 }
 const owner=setup('lx',[primary,other])
 const guest=setup('guest',[primary,{...other,alts:[{...alt,sourceId:'22',refs:{rid:'22'}}]},{...other,sourceId:'14'}])
 const [list]=owner.backup.read().playlists
 const [one,two]=list.entries
 const privateId=guest.backup.read().playlists[0].entries[2]
 const before=owner.backup.read()
 assert.equal(owner.identify(privateId),null)
 assert.equal(owner.identify(two).alts?.[0].sourceId,'22')
 assert.equal(owner.fallbackFill.plan(list.id).covered,1)
 assert.equal(guest.fallbackFill.remember(guest.identify(one),alt),true)
 assert.equal(owner.identify(one).alts[0].sourceId,'21')
 assert.equal(owner.fallbackFill.plan(list.id).covered,2)
 let searches=0
 assert.equal(await owner.fallbackFill.fill(list.id,one,async()=>{searches++;return []},['kw'],()=>true),'skipped')
 assert.equal(searches,0)
 assert.deepEqual(owner.backup.read(),before)
 names.pop()
 assert.equal(owner.identify(one).alts,undefined)
 assert.equal(owner.fallbackFill.plan(list.id).covered,0)
})
