import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,statSync,symlinkSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'lx-setup-'))
 t.after(()=>rmSync(root,{force:true,recursive:true}))
 const dir=join(root,'.release/setup')
 mkdirSync(dir,{recursive:true})
 return {dir,root}
}
test('first install makes a private reusable login, never silently replaces a different password',async t=>{
 const {setupPassword,writeLogin}=await import('../scripts/setup/common.mjs')
 const {root,dir}=fixture(t)
 const pass=setupPassword(root,{})
 assert.ok(pass.length>=24)
 assert.equal(setupPassword(root,{}),pass)
 assert.equal(statSync(join(root,'secret.json')).mode&511,384)
 assert.throws(()=>setupPassword(root,{MUSIC_PASS:'conflict'}))
 const file=join(dir,'login.txt')
 writeLogin(dir,[{url:'http://127.0.0.1:18726',pass}])
 assert.equal(statSync(file).mode&511,384)
 const text=readFileSync(file,'utf8')
 assert.ok(text.includes(pass)&&text.includes('lx')&&text.includes('/settings'))
})
test('setup honors .env without overwriting it and refuses symlinked private files',async t=>{
 const {setupPassword}=await import('../scripts/setup/common.mjs')
 const {root}=fixture(t)
 writeFileSync(join(root,'.env'),'MUSIC_PASS="test+pass&word"\n')
 assert.equal(setupPassword(root,{}),'test+pass&word')
 assert.ok(!existsSync(join(root,'secret.json')))
 symlinkSync(join(root,'.env'),join(root,'secret.json'))
 assert.throws(()=>setupPassword(root,{}))
})
test('service probe verifies both login and function and never sends a password over remote HTTP',async()=>{
 const {probe}=await import('../scripts/setup/common.mjs')
 const seen=[]
 const send=async(url,opts)=>{
  assert.equal(opts.redirect,'error')
  if(url.endsWith('ping.view')){
   assert.equal(opts.body.get('p'),'p')
   seen.push('ping')
   return Response.json({'subsonic-response':{status:'ok'}})
  }
  const {action}=JSON.parse(opts.body)
  seen.push(action)
  return Response.json({ok:true,admin:true,available:true})
 }
 await assert.rejects(probe('http://example.org','p',true,send))
 await probe('https://music.example.org','p',true,send)
 assert.deepEqual(seen,['ping','read','probeFunctionGraph'])
})
test('setup denies mixed flags and unsafe npm simulation before creating any state',async t=>{
 const {setup}=await import('../scripts/setup.mjs')
 const {root}=fixture(t)
 for(const args of [['cloud','--dry-run'],['bad'],['node','docker'],['all','--other']]){
  await assert.rejects(setup(args,root,{}))
 }
 await assert.rejects(setup(['cloud'],root,{npm_config_dry_run:'true'}))
 assert.ok(!existsSync(join(root,'secret.json')))
})
test('deployment subprocess failures never expose command arguments, input or stderr',async t=>{
 const {makeRunner}=await import('../scripts/setup/common.mjs')
 const {root}=fixture(t)
 const run=makeRunner(root)
 await assert.rejects(run(process.execPath,['-e','console.error("SECRET");process.exit(1)'],{input:'SECRET'}),e=>!String(e).includes('SECRET'))
 assert.equal(await run(process.execPath,['-e','process.stdout.write(process.env.CHILD)'],{env:{CHILD:'ok'}}),'ok')
})

test('standalone mode never reuses the managed pair, login file or D1, even with an existing release',async t=>{
 const {setup}=await import('../scripts/setup.mjs')
 const {dir,root}=fixture(t)
 const pass='p'.repeat(25)
 writeFileSync(join(root,'release.local.json'),'{}')
 writeFileSync(join(root,'wrangler.cloud.jsonc'),'{}')
 writeFileSync(join(dir,'login.txt'),'original')
 mkdirSync(join(root,'node_modules/esbuild'),{recursive:true})
 mkdirSync(join(root,'node_modules/.bin'),{recursive:true})
 writeFileSync(join(root,'node_modules/.bin/wrangler'),'')
 mkdirSync(join(dir,'standalone'))
 writeFileSync(join(dir,'standalone/function.json'),'{}',{mode:0o600})
 await assert.rejects(setup(['functiongraph'],root,{MUSIC_PASS:pass}),/独立函数配置文件无效/)
 assert.equal(readFileSync(join(dir,'login.txt'),'utf8'),'original')
 assert.ok(!existsSync(join(dir,'cloud.json')))
 assert.ok(!existsSync(join(root,'.release/setup.lock')))
})

test('FunctionGraph reuses the configured release proxy for workers.dev and never sends the Huawei credentials through it',async()=>{
 const {standaloneProxy}=await import('../scripts/setup.mjs')
 const config={proxy:'http://127.0.0.1:9080'}
 const options=standaloneProxy(config,{NO_PROXY:'test.local'})
 assert.equal(options.NODE_USE_ENV_PROXY,'1')
 assert.equal(options.HTTPS_PROXY,config.proxy)
 for(const name of ['test.local','localhost','127.0.0.1','.myhuaweicloud.com'])assert.ok(options.NO_PROXY.split(',').includes(name))
 assert.deepEqual(standaloneProxy({},{}),{})
})
