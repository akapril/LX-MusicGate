import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {cpSync,realpathSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'

// Real git push into a temporary bare repo. No global credentials, real launch agents or Workers.
function fixture(t){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'lx-publish-')))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const cwd=join(dir,'repo'),file=name=>join(cwd,name)
 const write=(name,text)=>writeFileSync(file(name),text,{mode:0o700})
 const read=name=>readFileSync(file(name),'utf8').trim()
 const env={PATH:join(cwd,'node_modules/.bin')+':'+process.env.PATH,HOME:dir,GIT_CONFIG_NOSYSTEM:'1',FIXTURE:cwd}
 const git=(...args)=>execFileSync('git',args,{env,cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 for(const sub of ['scripts/release','dist','data','node_modules/.bin'])mkdirSync(file(sub),{recursive:true})
 cpSync('scripts/release.mjs',file('scripts/release.mjs'))
 cpSync('scripts/release',file('scripts/release'),{recursive:true})
 write('scripts/release/health.mjs',`
  import {appendFileSync,writeFileSync} from 'node:fs'
  export async function verifyHealth(config,{node,cloud,legacy}){
   appendFileSync('data/checks',JSON.stringify({node,cloud,legacy})+'\\n')
   if(!legacy && process.env.FAIL==='health')throw Error('unhealthy')
   if(!legacy && process.env.FAIL==='race')writeFileSync('data/cloud',JSON.stringify({
    id:'another-release',versions:[{percentage:100,version_id:'new-owner'}]
   }))
  }`)
 write('.gitignore',readFileSync('.gitignore','utf8'))
 write('release.local.json',JSON.stringify({launchAgent:'test.agent',nodeUrl:'http://127.0.0.1:1',cloudUrl:'https://cloud.invalid',settingsUrl:'https://settings.invalid'}))
 write('secret.json',JSON.stringify({MUSIC_PASS:'private-fixture-value'}))
 write('dist/private.mjs','old server')
 write('dist/lx-runtime.mjs','old runtime')
 write('dist/other','leave me')
 write('data/recommendations.json','{}')
 write('data/admin-audit.json','[]')
 const db=new DatabaseSync(file('data/music.db'))
 db.exec("create table songs (name text); insert into songs values ('song')")
 db.close()
 write('node_modules/.bin/npm',`#!/bin/sh
set -eu
if [ "$2" = test:core ]; then [ "$FAIL" != test ]; exit; fi
[ "$2" = check:build ] && mkdir dist && echo new-server > dist/private.mjs && echo new-runtime > dist/lx-runtime.mjs`)
 write('node_modules/.bin/launchctl',`#!/bin/sh
if [ "$1" = print ]; then echo "$FIXTURE/dist/private.mjs"; else echo "$2" >> "$FIXTURE/data/restarts"; fi`)
 for(const name of ['cloud','settings']){
  write('wrangler.'+name+'.jsonc',JSON.stringify({name,main:'entry.js'}))
  write('data/'+name,JSON.stringify({id:'old-'+name,versions:[{percentage:100,version_id:name+'-v1'}]}))
 }
 write('node_modules/.bin/wrangler',`#!/usr/bin/env node
const fs=require('fs'),args=process.argv.slice(2),arg=k=>args[args.indexOf(k)+1]
const file=arg('-c')||arg('--config')
const {name}=JSON.parse(fs.readFileSync(file)),state=process.env.FIXTURE+'/data/'+name
const status=JSON.parse(fs.readFileSync(state))
if(args.includes('--dry-run'))process.exit(0)
if(args.includes('--secrets-file')){
 if(name!=='cloud')process.exit(14)
 const secrets=JSON.parse(fs.readFileSync(arg('--secrets-file')))
 if(Object.keys(secrets).length!==4||!secrets.LX_FG_KEY)process.exit(15)
 fs.writeFileSync(process.env.FIXTURE+'/data/attached','yes')
}
if(args[0]==='deployments')console.log(JSON.stringify(status))
else {
 const rollback=args[0]==='rollback'
 fs.writeFileSync(state,JSON.stringify({id:'deployment-'+name,annotations:{'workers/message':arg('--message')},versions:[{percentage:100,version_id:rollback?args[1]:name+'-v2'}]}))
 if(!rollback&&name===process.env.FAIL)process.exit(1)
}`)
 git('init','-b','main')
 git('init','--bare','-b','main',join(dir,'origin.git'))
 git('remote','add','origin',join(dir,'origin.git'))
 git('add','.')
 const commit=()=>git('-c','user.email=test@example.org','-c','user.name=test','commit','-am','test')
 commit()
 git('push','origin','main')
 const before=git('rev-parse','HEAD')
 write('scripts/release/health.mjs',read('scripts/release/health.mjs')+'\n// next')
 commit()
 const remote=()=>git('ls-remote','origin','refs/heads/main').split(/\s/)[0]
 const run=(mode,FAIL='',ok=true)=>{
  const r=spawnSync(process.execPath,['scripts/release.mjs',mode],{cwd,env:{...env,FAIL},encoding:'utf8',timeout:35000})
  const output=r.stdout+r.stderr
  assert.doesNotMatch(output,/private-fixture-value/)
  assert.equal(r.status,ok?0:1,output)
  return output
 }
 const version=name=>JSON.parse(read('data/'+name)).versions[0].version_id
 return {file,read,write,run,git,remote,before,version}
}

test('deploy updates both services without pushing and attaches secrets to the music Worker only',t=>{
 const {file,read,write,run,remote,before,version}=fixture(t)
 mkdirSync(file('.release/setup'),{recursive:true})
 const env={LX_FG_URN:'urn:fss:cn-east-3:'+'0'.repeat(32)+':function:default:demo:latest',
  LX_FG_KEY:'5'.repeat(64),LX_FG_AK:'Z'.repeat(20),LX_FG_SK:'y'.repeat(40)}
 write('.release/setup/cloud.fg.json',JSON.stringify(env))
 run('deploy')
 assert.equal(remote(),before)
 assert.equal(version('cloud'),'cloud-v2')
 assert.equal(read('data/attached'),'yes')
 assert.equal(read('dist/private.mjs'),'new-server')
 assert.ok(!read('.release/latest.log').includes(env.LX_FG_SK))
})

test('publish pushes exactly the tested revision, restores both services without reverting Git or live data',t=>{
 const {file,read,write,run,git,remote,version}=fixture(t)
 run('release')
 assert.equal(remote(),git('rev-parse','HEAD'))
 const {backup}=JSON.parse(read('.release/last.json'))
 assert.equal(read(backup+'/data/recommendations.json'),'{}')
 assert.equal(read(backup+'/data/admin-audit.json'),'[]')
 assert.equal(read('dist/private.mjs'),'new-server')
 assert.equal(read('dist/lx-runtime.mjs'),'new-runtime')
 assert.equal(version('cloud'),'cloud-v2')
 assert.equal(version('settings'),'settings-v2')
 const db=new DatabaseSync(file('data/music.db'))
 db.exec("insert into songs values ('added later')")
 write('data/users.json','changed after deployment')
 run('rollback')
 assert.equal(db.prepare('select count(*) n from songs').get().n,2)
 db.close()
 assert.equal(read('data/users.json'),'changed after deployment')
 assert.equal(read('dist/private.mjs'),'old server')
 assert.equal(read('dist/lx-runtime.mjs'),'old runtime')
 assert.equal(read('dist/other'),'leave me')
 assert.equal(read('data/restarts').split('\n').length,2)
 assert.equal(version('cloud'),'cloud-v1')
 assert.equal(version('settings'),'settings-v1')
 assert.equal(remote(),git('rev-parse','HEAD'))
 assert.equal(git('status','--porcelain'),'')
 run('rollback','',false)
})

test('a Worker can become live before the CLI reports failure, so undo both workers and Node',t=>{
 const {run,version,read}=fixture(t)
 run('release','settings',false)
 assert.equal(version('settings'),'settings-v1')
 assert.equal(version('cloud'),'cloud-v1')
 assert.equal(read('dist/private.mjs'),'old server')
 assert.equal(read('data/restarts').split('\n').length,2)
})

test('uncommitted files, tests and a remote divergence all stop publication before replacing production',t=>{
 const {file,run,read,write,git,remote,before}=fixture(t)
 write('dirty','uncommitted')
 run('release','',false)
 assert.equal(remote(),before)
 git('add','dirty')
 git('-c','user.email=test@example.org','-c','user.name=test','commit','-m','local')
 run('release','test',false)
 assert.equal(remote(),before)
 git('push','origin','main')
 const newer=remote()
 git('checkout','-B','main',before)
 run('release','',false)
 assert.equal(remote(),newer)
 assert.equal(read('dist/private.mjs'),'old server')
 assert.ok(!existsSync(file('data/restarts')))
})

test('node-only deploy skips push and workers, failed health restores the running files',t=>{
 const {run,version,read,remote,before}=fixture(t)
 run('node','health',false)
 assert.equal(remote(),before)
 assert.equal(version('cloud'),'cloud-v1')
 assert.equal(read('dist/private.mjs'),'old server')
 assert.equal(read('data/restarts').split('\n').length,2)
})

test('cloud-only deployment leaves Node alone and refuses to roll back another deployment',t=>{
 const {run,version,read,write,remote,before}=fixture(t)
 run('cloud')
 assert.equal(remote(),before)
 assert.equal(read('dist/private.mjs'),'old server')
 write('data/cloud',JSON.stringify({id:'someone-else',versions:[{percentage:100,version_id:'unrelated'}]}))
 run('rollback','',false)
 assert.equal(version('cloud'),'unrelated')
 assert.equal(version('settings'),'settings-v2')
})

test('preflight checks both deployments without pushing, restarting or switching traffic',t=>{
 const {run,remote,before,version,read,file}=fixture(t)
 run('check')
 assert.equal(remote(),before)
 assert.equal(version('cloud'),'cloud-v1')
 assert.equal(version('settings'),'settings-v1')
 assert.equal(read('dist/private.mjs'),'old server')
 assert.ok(!existsSync(file('data/restarts')))
 assert.ok(!existsSync(file('.release/last.json')))
})

test('a concurrent publish during health checks fails safely without reverting its version',t=>{
 const {run,version,file}=fixture(t)
 run('cloud','race',false)
 assert.equal(version('cloud'),'new-owner')
 assert.equal(version('settings'),'settings-v1')
 assert.ok(existsSync(file('.release/pending.json')))
 assert.ok(!existsSync(file('.release/last.json')))
})
