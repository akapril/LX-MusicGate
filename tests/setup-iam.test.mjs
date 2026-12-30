import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const project='1'.repeat(32),domain='2'.repeat(32)
const config={LX_FG_URN:'urn:fss:cn-east-3:'+project+':function:default:lx-node22:latest',LX_FG_KEY:'5'.repeat(64)}
const setup=async opts=>(await import('../scripts/setup/iam.mjs')).setupCaller(opts)

function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'lx-iam-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const calls=[],users=[],keys=[]
 const stub={dir,config,target:'node',calls,users,keys}
 stub.run=async (bin,args)=>{
  assert.equal(bin,'hcloud')
  const [svc,op]=args
  assert.equal(svc,'IAM')
  calls.push(op)
  const param=k=>args.find(x=>x.startsWith('--'+k+'='))?.split('=').slice(1).join('=')
  const policy={policy_id:'pid1',default_version_id:'v1'}
  if(op==='KeystoneShowProject')return JSON.stringify({project:{id:project,domain_id:domain}})
  if(op==='CreatePolicyV5'){
   stub.doc=JSON.parse(param('policy_document'))
   return JSON.stringify({policy})
  }
  if(op==='GetPolicyV5')return JSON.stringify({policy})
  if(op==='GetPolicyVersionV5')return JSON.stringify({policy_version:{document:JSON.stringify(stub.doc),is_default:true}})
  if(op==='CreateUserV5'){
   assert.equal(param('enabled'),'true')
   const user={user_id:'u'+(users.length+1),user_name:param('name')}
   users.push(user)
   return JSON.stringify({user})
  }
  if(op==='AttachUserPolicyV5'){
   assert.equal(param('policy_id'),'pid1')
   assert.equal(param('user_id'),users.at(-1).user_id)
   return ''
  }
  if(op==='CreateAccessKeyV5'){
   const id=param('user_id')
   keys.push(id)
   return JSON.stringify({access_key:{user_id:id,access_key_id:id.padEnd(20,'a'),secret_access_key:id.padEnd(40,'x')}})
  }
  assert.fail(op)
 }
 return stub
}
test('one scoped IAM policy, separate non-console identities, private files and repeatable setup',async t=>{
 const ctx=fixture(t)
 const node=await setup(ctx)
 assert.deepEqual(ctx.doc,{Version:'5.0',Statement:[{Effect:'Allow',Action:['functiongraph:function:invokeSync'],Resource:['functiongraph:cn-east-3:'+domain+':function:default/lx-node22']}]})
 assert.deepEqual(await setup(ctx),node)
 const cloud=await setup({...ctx,target:'cloud'})
 assert.notEqual(cloud.LX_FG_AK,node.LX_FG_AK)
 assert.equal(ctx.calls.filter(x=>x==='CreatePolicyV5').length,1)
 assert.equal(ctx.users.length,2)
 assert.deepEqual(ctx.keys,['u1','u2'])
 for(const target of ['node','cloud']){
  const file=join(ctx.dir,target+'.fg.json')
  assert.equal(statSync(file).mode&511,384)
  assert.deepEqual(JSON.parse(readFileSync(file)),target==='cloud'?cloud:node)
 }
})
test('reject unscoped URNs and changed policy documents before granting any credentials',async t=>{
 const ctx=fixture(t)
 await assert.rejects(setup({...ctx,config:{...config,LX_FG_URN:config.LX_FG_URN.replace('lx-node22','*')}}))
 assert.equal(ctx.calls.length,0)
 const runner=ctx.run
 ctx.run=async(...a)=>{
  if(a[1][1]==='GetPolicyVersionV5')ctx.doc.Statement[0].Resource=['*']
  return runner(...a)
 }
 await assert.rejects(setup(ctx),/策略/)
 assert.equal(ctx.keys.length+ctx.users.length,0)
})
test('refuse to attach credentials for a different function during a rerun',async t=>{
 const ctx=fixture(t)
 await setup(ctx)
 await assert.rejects(setup({...ctx,config:{...config,LX_FG_URN:config.LX_FG_URN.replace('lx-node22','lx')}}))
 assert.deepEqual(ctx.keys,['u1'])
})
