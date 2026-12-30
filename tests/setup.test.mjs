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
