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
