import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setupDocker,setupNode,stopDocker,stopNode} from '../scripts/setup/local.mjs'

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'lx setup local-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 mkdirSync(join(root,'dist'))
 writeFileSync(join(root,'dist/private.mjs'),'untouched')
 writeFileSync(join(root,'.env'),'KEEP=1')
 return {root,pass:'test-'+crypto.randomUUID(),fg:{LX_FG_KEY:'7f'.repeat(32),LX_FG_URL:'https://example.com/fg'}}
}

async function listen(){
 const server=createServer((req,res)=>res.end('existing'))
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 return server
}

// The small HTTP fixture isolates the deployment lifecycle from production
// startup jobs, local files and real provider requests.
async function build(bin,args){
 assert.equal(bin,'npm')
 assert.deepEqual(args.slice(0,3),['run','build','--'])
 const dir=args.at(-1).split('=')[1]
 writeFileSync(join(dir,'lx-runtime.mjs'),'export const test=1')
 writeFileSync(join(dir,'private.mjs'),`
  import {createServer} from 'node:http'
  import {once} from 'node:events'
  import {test} from './lx-runtime.mjs'
  const server=createServer((req,res)=>{
   const {MUSIC_PASS,LX_FG_KEY,LX_TAILSCALE_SERVE}=process.env
   res.end(req.headers.authorization===MUSIC_PASS&&LX_FG_KEY==='7f'.repeat(32)&&LX_TAILSCALE_SERVE==='0'&&test?'ok':'failed')
  })
  server.listen(Number(process.env.PORT),process.env.LX_HOST)
  await once(server,'listening')
 `)
}

test('standalone Node installs, restarts, preserves files, and stops its own server',async t=>{
 const opts=fixture(t),server=await listen()
 const port=server.address().port,url='http://127.0.0.1:'+port
 server.close()
 t.after(()=>stopNode(opts))
 let probes=0
 async function probe(address,pass,enabled){
  assert.deepEqual([address,pass,enabled],[url,opts.pass,true])
  const result=await fetch(address,{headers:{authorization:pass}})
  assert.equal(await result.text(),'ok')
  probes++
 }
 const start=()=>setupNode({...opts,port,run:build,probe})
 assert.deepEqual(await start(),{url})
 opts.pass='changed-'+crypto.randomUUID()
 assert.deepEqual(await start(),{url})
 assert.equal(probes,2)
 assert.equal(readFileSync(join(opts.root,'.env'),'utf8'),'KEEP=1')
 assert.equal(readFileSync(join(opts.root,'dist/private.mjs'),'utf8'),'untouched')
 await stopNode(opts)
 await stopNode(opts)
 await assert.rejects(fetch(url,{signal:AbortSignal.timeout(1000)}))
})

test('standalone Node never sends login data to an occupied port or stops an unrelated listener',async t=>{
 const opts=fixture(t),server=await listen(),port=server.address().port
 t.after(()=>server.close())
 let probes=0
 await assert.rejects(setupNode({...opts,port,run:build,probe:()=>{probes++}}),/端口/)
 await stopNode(opts)
 assert.equal(probes,0)
 assert.equal(await (await fetch('http://127.0.0.1:'+port)).text(),'existing')
})

test('standalone Node cleans up its own server when verification fails',async t=>{
 const opts=fixture(t),server=await listen(),port=server.address().port
 server.close()
 t.after(()=>stopNode(opts))
 await assert.rejects(setupNode({...opts,port,run:build,probe:()=>{throw Error('login failure')}}),/login failure/)
 await assert.rejects(fetch('http://127.0.0.1:'+port,{signal:AbortSignal.timeout(1000)}))
})

test('existing launchd setup does not get a second local server',async t=>{
 const opts=fixture(t)
 writeFileSync(join(opts.root,'release.local.json'),'{}')
 for(const install of [setupNode,setupDocker]){
  await assert.rejects(install({...opts,run:assert.fail,probe:assert.fail}),/deploy:node/)
 }
})

test('Docker updates and stops only its own Compose project without credentials on argv',async t=>{
 const opts=fixture(t),calls=[]
 let owner,probes=0
 const run=async(bin,args,{env}={})=>{
  assert.equal(bin,'docker')
  assert(!JSON.stringify(args).includes(opts.pass))
  assert(!JSON.stringify(args).includes(opts.fg.LX_FG_KEY))
  if(args[0]==='ps')return owner?'lx-music-gate|'+owner:''
  assert.equal(args[0],'compose')
  const project=args[args.indexOf('-p')+1]
  assert.match(project,/^lxmg-[a-f0-9-]+$/)
  if(owner)assert.equal(project,owner)
  owner=project
  if(args.includes('up')){
   calls.push('up')
   assert(args.includes('-d')&&args.includes('--build'))
   assert.equal(env.MUSIC_PASS,opts.pass)
   assert.equal(env.LX_FG_KEY,opts.fg.LX_FG_KEY)
  }else{
   assert(args.includes('stop'))
   calls.push('stop')
  }
  return ''
 }
 const url='http://127.0.0.1:18726'
 async function probe(...args){assert.deepEqual(args,[url,opts.pass,true]);probes++}
 for(let n=0;n<2;n++)assert.deepEqual(await setupDocker({...opts,run,probe}),{url})
 await stopDocker({...opts,run})
 assert.equal(probes,2)
 assert.deepEqual(calls,['up','up','stop'])
 assert.equal(readFileSync(join(opts.root,'.env'),'utf8'),'KEEP=1')
 owner='another-installation'
 await assert.rejects(setupDocker({...opts,run,probe}),/容器/)
 await assert.rejects(stopDocker({...opts,run}),/容器/)
 assert.deepEqual(calls,['up','up','stop'])
})

test('Docker uses the requested host port for both Compose and authenticated checks',async t=>{
 const opts=fixture(t)
 let published,checked
 const run=async(bin,args,{env}={})=>{
  if(args[0]==='compose')published=env.LX_DOCKER_PORT
  return ''
 }
 const probe=async url=>{checked=url}
 await setupDocker({...opts,run,probe,port:28964})
 assert.equal(published,'28964')
 assert.equal(checked,'http://127.0.0.1:28964')
 await assert.rejects(setupDocker({...opts,run,probe,port:0}),/端口/)
})
