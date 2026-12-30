import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {loadWorker} from '../scripts/load-worker.mjs'
import {createPanel} from '../src/settings/panel.mjs'

export async function adminHarness(t,cloud){
 const dir=mkdtempSync(join(tmpdir(),'lx-admin-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const worker=cloud&&(await loadWorker('src/cloud/cloud-music-worker.js')).default
 const env={MUSIC_PASS:'admin-secret',USERS_JSON:JSON.stringify({guest:'guest-pass'})}
 let dispatch,panel
 function restart(){
  if(cloud){
   env.DB={prepare(query){
    const stmt=sql.prepare(query)
    const bind=(...args)=>({bind,first:async()=>stmt.get(...args),run:async()=>stmt.run(...args),all:async()=>({results:stmt.all(...args)})})
    return bind()
   },batch:items=>Promise.all(items.map(item=>item.run()))}
   dispatch=request=>worker.fetch(request,env)
  }else{
   panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass:env.MUSIC_PASS})
   panel.users.guest='guest-pass'
   dispatch=request=>panel.handle(request)
  }
 }
 restart()
 const send=async(action,params={},guest=false)=>{
  const r=await dispatch(new Request('https://admin.test/api/sources',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({u:guest?'guest':'lx',p:guest?'guest-pass':env.MUSIC_PASS,action,...params})}))
  return {code:r.status,...await r.json()}
 }
 return {send,restart,sql,dir,env,worker,get panel(){return panel}}
}
