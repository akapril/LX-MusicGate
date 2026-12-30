import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync,statSync,copyFileSync} from 'node:fs'
import {setupCloud} from '../scripts/setup/cloud.mjs'

const uuid='7c427e02-4170-48bd-a1ae-7f29c9abf380'
const pass='a@b.-$'.repeat(3)
const fg={LX_FG_URL:'https://helper.example.org/fg',LX_FG_KEY:'aa'.repeat(32)}

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'lx-setup-cloud-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 for(const src of ['wrangler.cloud.example.jsonc','cloud-schema.sql'])copyFileSync(src,join(root,src))
 const config=join(root,'wrangler.cloud.jsonc')
 const read=path=>JSON.parse(readFileSync(path,'utf8'))
 const state={dbs:[],calls:[],secrets:[],probes:[],written:[],config,root}
 async function run(bin,args,{env}={}){
  assert.equal(bin,join(root,'node_modules/.bin/wrangler'))
  assert.ok(!JSON.stringify([args,env]).includes(pass))
  assert.ok(!JSON.stringify([args,env]).includes(fg.LX_FG_KEY))
  const [cmd,sub]=args
  const value=flag=>{assert.ok(args.includes(flag));return args[args.indexOf(flag)+1]}
  const operation=cmd==='d1'?sub:args.includes('--dry-run')?'check':cmd
  state.calls.push(operation)
  if(operation==='list'){
   assert.ok(args.includes('--json'))
   return JSON.stringify(state.dbs)
  }
  if(operation==='create'){
   assert.ok(args.includes('--no-update-config'))
   assert.notEqual(args[2],'lx-subsonic-db')
   state.dbs.push({name:args[2],uuid})
   if(state.fail==='create')throw Error('connection lost')
   return 'D1 created'
  }
  if(operation==='check')return 'Dry run'
  const cfg=read(value('-c'))
  assert.equal(cfg.d1_databases.length,1)
  assert.deepEqual(cfg.d1_databases[0],{binding:'DB',database_name:state.dbs[0].name,database_id:uuid})
  assert.equal(cfg.main,'cloud-music-worker.js')
  assert.equal(cfg.workers_dev,true)
  assert.equal(cfg.routes,undefined)
  assert.equal(cfg.preview_urls,false)
  if(operation==='execute'){
   assert.ok(args.includes('--remote')&&args.includes('--yes'))
   assert.equal(value('--file'),join(root,'cloud-schema.sql'))
   assert.ok(['DB',state.dbs[0].name].includes(args[2]))
   return 'SQL executed'
  }
  assert.equal(operation,'deploy')
  const file=value('--secrets-file')
  state.written.push(file)
  assert.equal(statSync(file).mode&0o777,0o600)
  state.secrets.push(read(file))
  assert.ok(!readFileSync(config,'utf8').includes(pass))
  if(state.fail==='deploy')throw Error('upload failed')
  state.url='https://'+cfg.name+'.sub-domain.workers.dev'
  const target=state.fail==='url'?state.url+'.attacker.example':state.url
  writeFileSync(env.WRANGLER_OUTPUT_FILE_PATH,JSON.stringify({
   type:'deploy',worker_name:cfg.name,targets:[target,'schedule: */2 * * * *']
  })+'\n')
  return 'https://unrelated.sub-domain.workers.dev'
 }
 state.install=(params={})=>setupCloud({root,pass,run,probe:async(...args)=>{state.probes.push(args)},...params})
 return state
}

test('first cloud setup installs a dedicated database and deploys the login secret with the first version',async t=>{
 const s=fixture(t)
 const result=await s.install({fg:{...fg,UNRELATED:'local-only'}})
 assert.deepEqual(result,{url:s.url})
 assert.ok(s.calls.indexOf('check')<s.calls.indexOf('create'))
 assert.ok(s.calls.includes('execute')&&s.calls.indexOf('execute')<s.calls.indexOf('deploy'))
 const original=readFileSync(s.config,'utf8')
 assert.deepEqual(s.secrets,[{MUSIC_PASS:pass,...fg}])
 assert.deepEqual(s.probes,[[s.url,pass,true]])
 await s.install()
 assert.equal(readFileSync(s.config,'utf8'),original)
 assert.equal(s.calls.filter(v=>v==='create').length,1)
 assert.equal(s.calls.filter(v=>v==='deploy').length,2)
 assert.equal(s.secrets[1].MUSIC_PASS,pass)
 assert.ok(s.written.every(file=>!existsSync(file)))
})

test('setup recovers an interrupted create and never replaces a missing or mismatched database',async t=>{
 const s=fixture(t)
 s.fail='create'
 await assert.rejects(s.install())
 assert.equal(s.dbs.length,1)
 s.fail=''
 await s.install()
 assert.equal(s.dbs.length,1)
 assert.deepEqual(s.probes,[[s.url,pass,false]])
 s.dbs[0].uuid='d6a22d52-93ea-4fed-8be0-0ec256908f99'
 await assert.rejects(s.install(),/D1/)
 s.dbs=[]
 await assert.rejects(s.install(),/D1/)
 assert.equal(s.calls.filter(v=>v==='create').length,1)
 assert.equal(s.calls.filter(v=>v==='execute').length,1)
})

test('cloud setup refuses an existing manual config before calling Wrangler',async t=>{
 const s=fixture(t)
 writeFileSync(s.config,'custom settings')
 await assert.rejects(s.install(),/deploy:cloud/)
 assert.deepEqual(s.calls,[])
 assert.equal(readFileSync(s.config,'utf8'),'custom settings')
})

test('cloud setup cleans secret files on errors and never sends credentials to an unrelated hostname',async t=>{
 const s=fixture(t)
 for(const fail of ['deploy','url']){
  s.fail=fail
  await assert.rejects(s.install({fg}))
 }
 assert.equal(s.written.length,2)
 assert.ok(s.written.every(file=>!existsSync(file)))
 assert.deepEqual(s.probes,[])
 const changed=JSON.parse(readFileSync(s.config,'utf8'))
 changed.name='other-worker'
 writeFileSync(s.config,JSON.stringify(changed))
 await assert.rejects(s.install(),/wrangler.cloud.jsonc/)
 assert.equal(s.written.length,2)
})
