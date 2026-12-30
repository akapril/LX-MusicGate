import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync,readdirSync,statSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve,dirname} from 'node:path'
import {randomUUID} from 'node:crypto'

const pass='test+not-a-worker-secret'
const fg={LX_FG_URN:'urn:fss:cn-east-3:'+'1'.repeat(32)+':function:default:lx-music-123456789abc:latest',
 LX_FG_KEY:'a'.repeat(64),LX_FG_AK:'B'.repeat(20),LX_FG_SK:'c'.repeat(40)}

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'lx-standalone-edge-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const dir=join(root,'.release','setup','standalone')
 mkdirSync(dir,{recursive:true,mode:0o700})
 for(const file of ['wrangler.jsonc','wrangler.cloud.jsonc'])writeFileSync(join(root,file),'protected')
 const s={dir,root,published:[],secretFiles:[],probes:[],live:null}
 const run=async(bin,args,{cwd,env})=>{
  assert.equal(cwd,root)
  assert.equal(bin,join(root,'node_modules/.bin/wrangler'))
  const get=flag=>{assert(args.includes(flag));return args[args.indexOf(flag)+1]}
  const path=get('-c')
  assert.equal(dirname(dirname(path)),dir)
  const raw=readFileSync(path,'utf8')
  for(const secret of [pass,...Object.values(fg)])assert(!JSON.stringify([raw,args,env]).includes(secret))
  const config=JSON.parse(raw)
  const {name}=config
  assert.match(name,/^lx-fg-[a-f0-9]{12}$/)
  assert.equal(resolve(dirname(path),config.main),join(root,'src/functiongraph/standalone-edge.js'))
  assert.equal(config.workers_dev,true)
  assert.equal(config.preview_urls,false)
  assert.equal(config.observability.enabled,false)
  assert.deepEqual(config.compatibility_flags,['nodejs_compat'])
  for(const key of ['vars','routes','route','d1_databases','triggers','assets'])assert.equal(config[key],undefined)
  if(args[0]==='deployments'){
   assert.equal(args[1],'status')
   assert(args.includes('--json'))
   if(!s.live)throw Error('not found')
   return JSON.stringify({versions:[{version_id:s.live,percentage:100}]})
  }
  assert.equal(args[0],'deploy')
  if(args.includes('--dry-run'))return ''
  assert(args.includes('--no-autoconfig'))
  const file=get('--secrets-file')
  s.secretFiles.push(file)
  assert.equal(statSync(file).mode&0o777,0o600)
  assert.deepEqual(JSON.parse(readFileSync(file)),fg)
  if(s.fail==='upload')throw Error('upload failed')
  s.published.push(name)
  s.live=randomUUID()
  s.url='https://'+name+'.a-team.workers.dev'
  const targets=[s.fail==='target'?s.url+'.invalid':s.url]
  writeFileSync(env.WRANGLER_OUTPUT_FILE_PATH,JSON.stringify({type:'info'})+'\n'+JSON.stringify({
   type:'deploy',worker_name:name,version_id:s.live,targets
  })+'\n')
  return 'https://unrelated.example.org'
 }
 const probe=async(...args)=>{
  s.probes.push(args)
  assert.ok(s.secretFiles.every(f=>!existsSync(f)))
  if(s.fail==='probe')throw Error('cannot reach the API')
 }
 s.install=async(extra={})=>(await import('../scripts/setup/standalone-edge.mjs')).deployEdge({root,dir,run,pass,fg,probe,...extra})
 return s
}

test('isolated edge publishes only the invocation credentials and keeps the same URL on update',async t=>{
 const s=fixture(t)
 const result=await s.install({fg:{...fg,MUSIC_PASS:pass,EXTRA:'skip'}})
 assert.deepEqual(result,{url:s.url})
 assert.deepEqual(await s.install(),result)
 assert.deepEqual(s.probes,[[s.url,pass,false],[s.url,pass,false]])
 assert.equal(s.published.length,2)
 assert.equal(s.published[1],s.published[0])
 for(const file of ['wrangler.jsonc','wrangler.cloud.jsonc'])assert.equal(readFileSync(join(s.root,file),'utf8'),'protected')
 for(const file of readdirSync(s.dir)){
  const text=readFileSync(join(s.dir,file),'utf8')
  for(const value of [pass,fg.LX_FG_KEY,fg.LX_FG_SK])assert(!text.includes(value))
 }
})

test('edge rejects unrelated live versions and switched function IDs before updating any secrets',async t=>{
 const s=fixture(t)
 await s.install()
 await assert.rejects(s.install({fg:{...fg,LX_FG_URN:fg.LX_FG_URN.replace('123456789abc','fedcba987654')}}))
 s.live=randomUUID()
 await assert.rejects(s.install())
 assert.equal(s.published.length,1)
})

test('edge refuses malicious URLs, cleans up on failure and can repeat a failed login probe',async t=>{
 const s=fixture(t)
 for(const fail of ['upload','target','probe']){
  s.fail=fail
  await assert.rejects(s.install())
  assert.ok(s.secretFiles.every(f=>!existsSync(f)))
 }
 assert.equal(s.probes.length,1)
 const name=s.published.at(-1)
 s.fail=null
 await s.install()
 assert.equal(s.published.at(-1),name)
})

test('edge does not attempt a deploy without valid direct invocation credentials',async t=>{
 const s=fixture(t)
 for(const invalid of [{...fg,LX_FG_KEY:''},{...fg,LX_FG_SK:''},{...fg,LX_FG_URL:'https://wrong.invalid'}]){
  await assert.rejects(s.install({fg:invalid}))
 }
 assert.equal(s.secretFiles.length,0)
})
