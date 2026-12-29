// Reproduce the final image without letting workers resolve files from the source tree.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

const dir=mkdtempSync(join(tmpdir(),'lx-build-'))
const pass=randomBytes(16).toString('hex')
let server
try{
 mkdirSync(join(dir,'dist'))
 symlinkSync(resolve('node_modules'),join(dir,'node_modules'),'dir')
 for(const name of ['private.mjs','lx-runtime.mjs']){
  copyFileSync('dist/'+name,join(dir,'dist',name))
 }
 server=spawn(process.execPath,['dist/private.mjs','--test'],{
  cwd:dir,env:{HOME:dir,MUSIC_PASS:pass,PORT:'0',LX_CATALOG_SEARCH:'0'},
  stdio:['ignore','pipe','inherit']
 })
 const [line]=await once(server.stdout,'data',{signal:AbortSignal.timeout(10000)})
 const origin=String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
 assert.ok(origin,'Server did not report a loopback address')
 const res=await fetch(origin+'/api/sources',{
  method:'POST',headers:{origin,'content-type':'application/json'},
  body:JSON.stringify({action:'inspect',u:'lx',p:pass,
   script:"lx.on('request',()=>{});lx.send('inited',{status:true,sources:{wy:{actions:['musicUrl']}}})"}),
  signal:AbortSignal.timeout(10000)
 })
 const result=await res.json()
 assert.equal(res.status,200,result.message)
 assert.deepEqual(Object.keys(result.profile.sources),['wy'])
 console.log('Server and isolated LX worker passed the bundle check')
}finally{
 if(server?.pid&&server.exitCode===null&&server.signalCode===null){
  const exit=once(server,'exit')
  server.kill()
  await exit
 }
 rmSync(dir,{recursive:true,force:true})
}
