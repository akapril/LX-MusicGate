import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {handler} from '../src/functiongraph/handler.mjs'

const digest=data=>createHash('sha512').update(data).digest('hex')
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'lx-provision-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const project='a'.repeat(32),pass=randomBytes(18).toString('hex')
 const file=join(dir,'function.json')
 const s={args:[],inputs:[],code:'version1',ops:[],dir,pass,file}
 async function run(bin,args){
  s.args.push(args)
  if(bin===process.execPath){
   assert.equal(args[0],'scripts/pack-standalone.mjs')
   writeFileSync(args[1],s.code+'-zip-'+s.args.length)
   return ''
  }
  if(bin==='unzip')return args[0]==='-p'?s.code:'index.js\n'
  assert.equal(bin,'hcloud')
  const [,op]=args
  s.ops.push(op)
  const param=k=>args.find(a=>a.startsWith('--'+k+'='))?.slice(k.length+3)
  const path=param('cli-jsonInput')
  let payload
  if(path){
   s.inputs.push(path)
   assert.equal(statSync(path).mode&0o777,0o600)
   payload=JSON.parse(readFileSync(path))
  }
  if(op==='KeystoneListProjects')return JSON.stringify({projects:[{name:'cn-east-3',id:project,enabled:true}]})
  if(op==='ListFunctions'){
   const name=param('func_name')
   const functions=s.cfg||s.collision?[{func_name:name,func_urn:'urn:fss:cn-east-3:'+project+':function:default:'+name}]:[]
   return 'KooCLI notice\n'+JSON.stringify({functions})+'\nKooCLI done'
  }
  if(op==='CreateFunction'){
   assert.equal(payload.path.project_id,project)
   s.created=payload.body
   s.env=JSON.parse(payload.body.encrypted_user_data)
   const urn='urn:fss:cn-east-3:'+project+':function:default:'+s.created.func_name+':latest'
   s.cfg={...s.created,func_urn:urn,strategy_config:{concurrency:-1,concurrent_num:1},
    encrypted_user_data:'{"MUSIC_PASS":"****","LX_FG_KEY":"****"}',digest:digest(Buffer.from(s.created.func_code.file,'base64'))}
   if(s.timeout===op)throw Error('connection lost '+pass)
  }else if(op==='UpdateFunctionMaxInstanceConfig'){
   s.cfg.strategy_config.concurrency=payload?.body.max_instance_num??Number(param('max_instance_num'))
  }else if(op==='UpdateFunctionCode'){
   assert.equal(payload.path.function_urn,s.cfg.func_urn)
   assert.equal(payload.body.code_type,'zip')
   s.cfg.digest=digest(Buffer.from(payload.body.func_code.file,'base64'))
   if(s.timeout===op)throw Error('connection lost '+pass)
  }else if(op==='InvokeFunction'){
   assert.equal(payload.path.function_urn,s.cfg.func_urn)
   assert.equal(payload.header['X-CFF-Request-Version'],'v1')
   const result=await handler(payload.body,{getUserData:k=>s.env[k]})
   if(s.changeDuringProbe)s.cfg.strategy_config.concurrency=2
   return JSON.stringify({status:200,result:JSON.stringify(result)})
  }else if(op!=='ShowFunctionConfig')throw Error('unexpected '+op)
  return JSON.stringify(s.cfg)
 }
 s.deploy=async options=>{
  const {provisionStandalone}=await import('../scripts/setup/standalone-function.mjs')
  return provisionStandalone({root:dir,dir,pass,run,...options})
 }
 return s
}

test('standalone creates a single encrypted event function and reuses it despite new ZIP metadata',async t=>{
 const s=fixture(t)
 const result=await s.deploy()
 assert.match(s.created.func_name,/^lx-music-[0-9a-f]{12}$/)
 assert.equal(s.created.runtime,'Node.js22.18')
 assert.equal(s.created.handler,'index.handler')
 assert.equal(s.created.type,'v2')
 assert.equal(s.created.timeout,45)
 assert.equal(s.created.memory_size,512)
 assert.equal(s.created.user_data,undefined)
 assert.equal(s.created.xrole,undefined)
 assert.equal(s.created.network_controller.disable_public_network,false)
 assert.equal(s.env.MUSIC_PASS,s.pass)
 assert.match(s.env.LX_FG_KEY,/^[0-9a-f]{64}$/)
 assert.deepEqual(result,{LX_FG_URN:s.cfg.func_urn,LX_FG_KEY:s.env.LX_FG_KEY})
 assert.equal(s.cfg.strategy_config.concurrency,1)
 assert.equal(statSync(s.file).mode&0o777,0o600)
 assert.ok(!readFileSync(s.file,'utf8').includes(s.pass))
 assert.deepEqual(await s.deploy(),result)
 assert.deepEqual(s.ops.filter(op=>/^(Create|Update)/.test(op)),['CreateFunction','UpdateFunctionMaxInstanceConfig'])
 assert.ok(!JSON.stringify(s.args).includes(s.pass))
 assert.ok(!JSON.stringify(s.args).includes(s.env.LX_FG_KEY))
 assert.ok(!s.inputs.some(existsSync))
})

test('confirmed code update refuses tampered bundles, changed credentials or replacement owners',async t=>{
 const s=fixture(t)
 s.collision=true
 await assert.rejects(s.deploy(),/同名/)
 assert.ok(!existsSync(s.file))
 s.collision=false
 const env=await s.deploy()
 s.code='version2'
 assert.deepEqual(await s.deploy(),env)
 assert.equal(s.ops.filter(x=>x==='UpdateFunctionCode').length,1)
 s.code='version3'
 await assert.rejects(s.deploy({pass:s.pass+'!'}),/密码/)
 s.env.LX_FG_KEY='0'.repeat(64)
 await assert.rejects(s.deploy(),/签名/)
 s.cfg.digest='1'.repeat(128)
 await assert.rejects(s.deploy(),/代码|ZIP/)
 assert.equal(s.ops.filter(x=>x==='UpdateFunctionCode').length,1)
})

test('lost create and update replies can be recovered without reissuing the writes or exposing secrets',async t=>{
 const s=fixture(t)
 for(const op of ['CreateFunction','UpdateFunctionCode']){
  s.timeout=op
  s.code=op
  await assert.rejects(s.deploy(),e=>!e.message.includes(s.pass)&&e.message.includes(op))
  assert.ok(!s.inputs.some(existsSync))
  assert.equal((await s.deploy()).LX_FG_KEY,s.env.LX_FG_KEY)
  assert.equal(s.ops.filter(x=>x===op).length,1)
 }
})

test('refuses changed capacity, decrypted variables and missing managed functions',async t=>{
 const s=fixture(t)
 await s.deploy()
 s.cfg.strategy_config.concurrency=2
 await assert.rejects(s.deploy(),/实例|配置/)
 s.cfg.strategy_config.concurrency=1
 s.cfg.user_data=JSON.stringify({MUSIC_PASS:s.pass})
 await assert.rejects(s.deploy(),/配置/)
 delete s.cfg
 await assert.rejects(s.deploy(),/不存在|丢失/)
 assert.equal(s.ops.filter(x=>x==='CreateFunction').length,1)
})

test('recheck the remote settings before updating after a successful challenge',async t=>{
 const s=fixture(t)
 await s.deploy()
 s.changeDuringProbe=true
 s.code='updated'
 await assert.rejects(s.deploy(),/配置|实例/)
 assert.equal(s.ops.filter(x=>x==='UpdateFunctionCode').length,0)
})
