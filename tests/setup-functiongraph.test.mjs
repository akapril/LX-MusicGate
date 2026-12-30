import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {handler} from '../src/functiongraph/handler.mjs'
import {setupFunctionGraph} from '../scripts/setup/functiongraph.mjs'

const project='a'.repeat(32)
const urn='urn:fss:cn-east-3:'+project+':function:default:lx-node22:latest'
const digest=bytes=>createHash('sha512').update(bytes).digest('hex')

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'lx-fg-test-'))
 t.after(()=>rmSync(root,{force:true,recursive:true}))
 for(const folder of ['src','scripts'])symlinkSync(resolve(folder),join(root,folder),'dir')
 const file=join(root,'private','fg.env')
 const archive=join(root,'dist','functiongraph.zip')
 mkdirSync(join(root,'dist'))
 const state={creates:[],requests:[],calls:[]}
 async function run(bin,args,{cwd=root}={}){
  if(bin!=='hcloud'){
   assert.ok([process.execPath,'unzip'].includes(bin))
   return execFileSync(bin,args,{cwd,encoding:'utf8'})
  }
  const [,action]=args
  state.calls.push(args)
  const input=args.find(arg=>arg.startsWith('--cli-jsonInput='))?.slice('--cli-jsonInput='.length)
  let payload
  if(input){
   state.requests.push(input)
   assert.equal(statSync(input).mode&0o777,0o600)
   payload=JSON.parse(readFileSync(input))
  }
  if(action==='KeystoneListProjects')return JSON.stringify({projects:[{id:project,name:'cn-east-3',enabled:true}]})
  if(action==='ListFunctions'){
   const functions=[{func_name:'lx-node22-other'}]
   if(state.config)functions.push({func_name:'lx-node22',func_urn:urn.slice(0,-7)})
   return 'KooCLI notice\n'+JSON.stringify({functions})+(state.footer?'\nKooCLI notice':'')
  }
  if(action==='CreateFunction'){
   state.creates.push(payload)
   const body=payload.body
   state.key=JSON.parse(body.encrypted_user_data).LX_FG_KEY
   assert.ok(readFileSync(file,'utf8').includes(state.key),'must save key before issuing create')
   state.config={...body,func_urn:urn,digest:digest(Buffer.from(body.func_code.file,'base64')),
    encrypted_user_data:'{"LX_FG_KEY":"****"}',version:'latest'}
   if(state.timeout)throw Error('timeout')
   return JSON.stringify(state.config)
  }
  if(action==='ShowFunctionConfig')return JSON.stringify(state.config)
  if(action==='InvokeFunction'){
   assert.equal(payload.path.function_urn,urn)
   assert.equal(payload.header['X-CFF-Request-Version'],'v1')
   assert.deepEqual(JSON.parse(payload.body.body),{v:1,op:'ping'})
   const result=await handler(payload.body,{getUserData:()=>state.key})
   return JSON.stringify({status:200,result:JSON.stringify(result)})
  }
  throw Error('unexpected API call '+action)
 }
 return {root,file,archive,state,setup:opts=>setupFunctionGraph({root,file,run,...opts})}
}

test('first setup uploads only a signed event handler, keeps credentials private and reuses them on rerun',async t=>{
 const {setup,file,archive,state}=fixture(t)
 const env=await setup()
 assert.match(env.LX_FG_KEY,/^[0-9a-f]{64}$/)
 assert.deepEqual(env,{LX_FG_KEY:state.key,LX_FG_URN:urn})
 assert.equal(statSync(file).mode&0o777,0o600)
 assert.equal(readFileSync(file,'utf8'),'LX_FG_URN='+urn+'\nLX_FG_KEY='+state.key+'\n')
 const {path,body}=state.creates[0]
 assert.equal(path.project_id,project)
 assert.equal(body.runtime,'Node.js22.18')
 assert.equal(body.func_name,'lx-node22')
 assert.equal(body.package,'default')
 assert.equal(body.type,'v2')
 assert.equal(body.timeout,10)
 assert.equal(body.memory_size,128)
 assert.equal(body.handler,'index.handler')
 assert.equal(body.code_type,'zip')
 assert.equal(body.network_controller.disable_public_network,false)
 assert.equal(body.user_data,undefined)
 assert.equal(body.xrole,undefined)
 assert.equal(existsSync(archive),false)
 assert.deepEqual(await setup(),env)
 assert.equal(state.creates.length,1)
 assert.equal(state.calls.filter(([,op])=>op==='InvokeFunction').length,2)
 assert.ok(!JSON.stringify(state.calls).includes(state.key))
 assert.ok(!state.requests.some(existsSync))
})

test('a dropped create response leaves an authenticated retry without a second creation',async t=>{
 const {state,setup}=fixture(t)
 state.timeout=true
 await assert.rejects(setup())
 assert.equal(state.creates.length,1)
 assert.ok(!state.requests.some(existsSync))
 state.footer=true
 assert.equal((await setup()).LX_FG_KEY,state.key)
 assert.equal(state.creates.length,1)
})

test('a same-name function needs a matching private file, matching code and a valid ping',async t=>{
 const {root,file,setup,state,archive}=fixture(t)
 state.config={func_urn:urn}
 await assert.rejects(setup(),/同名/)
 assert.ok(!existsSync(file))
 assert.equal(state.creates.length,0)
 delete state.config
 await setup()
 // A bundle from a previous manual deployment can differ only in ZIP metadata.
 const original=join(root,'uploaded.zip')
 writeFileSync(original,Buffer.from(state.creates[0].body.func_code.file,'base64'))
 execFileSync('unzip',['-q',original],{cwd:root})
 execFileSync('zip',['-q0X',archive,'index.js'],{cwd:root})
 state.config.digest=digest(readFileSync(archive))
 assert.equal((await setup()).LX_FG_KEY,state.key)
 state.key='0'.repeat(64)
 await assert.rejects(setup(),/签名|验证/)
 state.config.digest='0'.repeat(128)
 await assert.rejects(setup(),/ZIP|代码/)
 assert.equal(state.creates.length,1)
 assert.ok(!state.requests.some(existsSync))
})

test('unsafe paths, mismatched regions and unreadable cloud state cannot trigger writes',async t=>{
 const {file,root,setup,state}=fixture(t)
 mkdirSync(join(root,'elsewhere'))
 symlinkSync(join(root,'elsewhere'),join(root,'private'),'dir')
 await assert.rejects(setup(),/目录/)
 rmSync(join(root,'private'))
 mkdirSync(join(root,'private'))
 symlinkSync(join(root,'missing'),file)
 await assert.rejects(setup())
 rmSync(file)
 writeFileSync(file,'LX_FG_URN='+urn+'\nLX_FG_KEY='+'f'.repeat(64)+'\n',{mode:0o600})
 await assert.rejects(setup({region:'cn-north-4'}))
 assert.equal(state.creates.length,0)
 rmSync(file)
 await assert.rejects(setup({run:async()=>'{invalid-sensitive-response'}),error=>!error.message.includes('sensitive-response'))
 assert.equal(existsSync(file),false)
})

test('never trust a plaintext key or a similarly named field in encrypted metadata',async t=>{
 const {state,setup}=fixture(t)
 await setup()
 state.config.encrypted_user_data='{"other":"LX_FG_KEY"}'
 state.config.user_data=JSON.stringify({LX_FG_KEY:state.key})
 await assert.rejects(setup(),/配置/)
 assert.equal(state.calls.filter(([,op])=>op==='InvokeFunction').length,1)
 assert.equal(state.creates.length,1)
})
