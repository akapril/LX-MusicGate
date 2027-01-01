import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createPanel} from '../src/settings/panel.mjs'

test('fill controls only operate on the authenticated library and stop on permission loss',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-fill-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 writeFileSync(join(dir,'source-settings.json'),JSON.stringify({mode:'lx',providers:['kw','tx'],script:'test'}))
 writeFileSync(join(dir,'lx-stream.json'),'true')
 const hits=[]
 const make=()=>createPanel({dataDir:pathToFileURL(dir+'/'),pass:'fixture',fallbackSearch:async()=>[],
  collectionsFor:user=>({fallbackFill:{
   lists:()=>[{id:user,name:user}],
   plan:id=>id===user?{ids:['x'],total:2,covered:1}:null,
   fill:async()=>{hits.push(user);return 'added'}
  }})})
 let panel=make()
 const api=async(u,action,params={})=>{
  const r=await panel.handle(new Request('https://example.org/api/sources',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({u,p:'fixture',action,...params})}))
  return {code:r.status,...await r.json()}
 }
 assert.equal((await api('lx','addUser',{username:'guest',newPassword:'fixture'})).code,200)
 assert.equal((await api('guest','read')).fallbackFill,true)
 assert.deepEqual((await api('guest','fallbackLists',{username:'lx'})).lists,[{id:'guest',name:'guest'}])
 assert.equal((await api('guest','fallbackStart',{id:'lx'})).code,400)
 assert.equal((await api('guest','fallbackPreview',{id:'guest'})).preview.pending,1)
 assert.equal((await api('guest','fallbackStart',{id:'guest'})).status.list,'guest')
 assert.equal((await api('guest','fallbackPause',{paused:true})).status.paused,true)
 panel=make()
 await panel.runFallback()
 assert.deepEqual(hits,[])
 assert.equal((await api('guest','fallbackPause',{paused:false})).code,200)
 await panel.runFallback()
 assert.deepEqual(hits,['guest'])
 assert.equal((await api('lx','setUserPermissions',{username:'guest',permissions:{import:false,download:true,backup:true,subscriptions:true}})).code,200)
 assert.equal((await api('guest','fallbackLists')).code,403)
 await panel.runFallback()
 assert.deepEqual(hits,['guest'])
})
