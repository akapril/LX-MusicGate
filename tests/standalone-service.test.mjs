import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHmac,randomBytes} from 'node:crypto'
import {loadWorker} from '../scripts/load-worker.mjs'

const origin='https://fg.example.org'
const fg={LX_FG_URN:'urn:fss:cn-east-3:'+'1'.repeat(32)+':function:default:lx-music-demo:latest',
 LX_FG_KEY:'b'.repeat(64),LX_FG_AK:'K'.repeat(20),LX_FG_SK:'S'.repeat(40)}
const pass=randomBytes(18).toString('hex')
const schema=readFileSync('cloud-schema.sql','utf8')
async function fixture(t){
 const {createService}=await import('../src/functiongraph/standalone-service.mjs')
 const {serve}=await import('../src/functiongraph/standalone-edge.js')
 const {default:app}=await loadWorker('src/cloud/cloud-music-worker.js')
 const dir=mkdtempSync(join(tmpdir(),'lx-standalone-service-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'music.db')
 const context={getUserData:k=>({MUSIC_PASS:pass,LX_FG_KEY:fg.LX_FG_KEY})[k]}
 const state={calls:[],handler:createService({app,schema,file}),context}
 state.restart=()=>{state.handler=createService({app,schema,file})}
 async function invoke(url,opts){
  assert.ok(url.startsWith('https://functiongraph.cn-east-3.myhuaweicloud.com/'))
  assert.ok(opts.headers.authorization.startsWith('SDK-HMAC-SHA256'))
  assert.equal(opts.redirect,'manual')
  state.calls.push(JSON.parse(opts.body))
  const result=await state.handler(state.calls.at(-1),context)
  return Response.json({result:JSON.stringify(result),status:200})
 }
 state.call=(path,opts={},transport=invoke)=>serve(new Request(origin+path,opts),fg,transport)
 state.api=(action,extra={})=>state.call('/api/sources',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({u:'lx',p:pass,action,...extra})})
 state.rest=async(action,extra={})=>{
  const res=await state.call('/rest/'+action+'.view',{method:'POST',body:new URLSearchParams({u:'lx',p:pass,f:'json',...extra})})
  assert.equal(res.status,200)
  return (await res.json())['subsonic-response']
 }
 return state
}
test('standalone edge transports real settings, API and Subsonic XML/JSON without persisting the admin login in the edge',async t=>{
 const f=await fixture(t)
 const page=await f.call('/settings')
 assert.equal(page.status,200)
 assert.match(page.headers.get('content-type'),/html/)
 assert.match(await page.text(),/FunctionGraph.*临时/)
 assert.equal((await f.api('read',{p:'wrong'})).status,401)
 assert.equal((await (await f.api('read')).json()).admin,true)
 assert.equal((await f.rest('ping')).status,'ok')
 assert.equal((await f.rest('ping',{p:'wrong'})).error.code,40)
 const xml=await f.call('/rest/ping?u=lx&p='+pass)
 assert.match(await xml.text(),/status="ok"/)
 assert.equal(xml.headers.get('x-lx-runtime'),'FunctionGraph')
 assert.equal((await f.call('/rest/ping.view?u=lx&p='+pass,{method:'HEAD'})).body,null)
 assert.equal((await (await f.api('dashboard')).json()).dashboard.hourly.length,24)
 const {playlist}=await f.rest('createPlaylist',{name:'东北 & 西南'})
 f.restart()
 assert.equal((await f.rest('getPlaylist',{id:playlist.id})).playlist.name,'东北 & 西南')
})
test('invalid signatures, stale messages, cross-origin writes and oversized requests are rejected before dispatch',async t=>{
 const f=await fixture(t)
 for(const req of [['/hidden'],['/api/sources',{method:'POST',headers:{origin:'https://other.example.org'}}],['/rest/ping',{method:'PUT'}],['/api/sources',{method:'POST',body:'x'.repeat(4194305)}]]){
  const res=await f.call(...req)
  assert.ok(res.status>=400&&res.status<500)
 }
 assert.equal(f.calls.length,0)
 await f.rest('ping')
 const event=f.calls[0]
 assert.equal((await f.handler({...event,body:event.body+' '},f.context)).statusCode,401)
 const body=JSON.stringify({op:'ping',v:1})
 for(const delta of [-90000,0]){
  const time=String(Date.now()+delta)
  const mac=createHmac('sha256',fg.LX_FG_KEY).update(time+'\n'+body).digest('hex')
  const ping=await f.handler({httpMethod:'POST',headers:{'X-LX-Signature':mac,'X-LX-Time':time},body},f.context)
  assert.equal(ping.statusCode,delta?401:200)
  if(!delta)assert.equal(JSON.parse(ping.body).data,'pong')
 }
 const err=await f.call('/rest/ping',{},async()=>Response.json({error_msg:pass},{status:403}))
 assert.equal(err.status,502)
 assert.ok(!(await err.text()).includes(pass))
})
test('audio is handed to the edge only by the authenticated function, bounded by safe redirects and Range',async t=>{
 const f=await fixture(t)
 const urls=[]
 let endpoint='https://audio.example.org/song'
 const transport=async(url,opts)=>{
  if(url.includes('myhuaweicloud.com'))return Response.json({statusCode:200,isBase64Encoded:false,body:JSON.stringify({v:1,data:{audio:endpoint}})})
  urls.push(url)
  assert.equal(opts.headers.get('range'),'bytes=1-3')
  assert.equal(opts.redirect,'manual')
  assert.equal(opts.headers.has('authorization'),false)
  if(url.endsWith('private'))return Response.redirect('http://127.0.0.1/test')
  return new Response(new Uint8Array([1,2,3]),{status:206,headers:{'content-type':'audio/x-flac','content-range':'bytes 1-3/6','set-cookie':'hidden'}})
 }
 const request=()=>f.call('/rest/stream.view?id=1',{headers:{range:'bytes=1-3',authorization:'do not forward'}},transport)
 const res=await request()
 assert.equal(res.status,206)
 assert.equal(res.headers.get('content-type'),'audio/flac')
 assert.equal(res.headers.get('content-range'),'bytes 1-3/6')
 assert.equal(res.headers.get('set-cookie'),null)
 assert.deepEqual([...new Uint8Array(await res.arrayBuffer())],[1,2,3])
 endpoint='https://audio.example.org/private'
 assert.equal((await request()).status,502)
 endpoint='http://169.254.169.254/path'
 assert.equal((await request()).status,502)
 assert.equal(urls.length,2)
})

test('retry only pre-execution IAM propagation and throttling, never replay an uncertain playlist write',async t=>{
 const f=await fixture(t)
 let count=0
 const post=transport=>f.call('/rest/createPlaylist.view',{method:'POST',body:new URLSearchParams({name:'new'})},transport)
 const status=await post(async()=>{
  count++
  if(count===1)return Response.json({error_code:'FSS.0403',error_msg:'user not permitted'},{status:403})
  if(count===2)return Response.json({error_code:'FSS.1429'},{status:429})
  return Response.json({statusCode:200,isBase64Encoded:false,body:JSON.stringify({v:1,data:{status:200,headers:{},payload:''}})})
 })
 assert.equal(count,3)
 assert.equal(status.status,200)
 count=0
 assert.equal((await post(async()=>{count++;throw Error('network')})).status,502)
 assert.equal(count,1)
 count=0
 assert.equal((await post(async()=>{count++;return Response.json({message:'forbidden'},{status:403})})).status,502)
 assert.equal(count,1)
})
