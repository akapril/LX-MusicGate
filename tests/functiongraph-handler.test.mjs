import test from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {Readable} from 'node:stream'
import {createHandler} from '../src/functiongraph/handler.mjs'

const key='a8'.repeat(32)
const context={getUserData:name=>name==='LX_FG_KEY'?key:null}
function event(input,{time=Date.now(),encoded=true}={}){
 const body=JSON.stringify({v:1,...input})
 const mac=createHmac('sha256',key).update(time+'\n'+body).digest('hex')
 return {httpMethod:'POST',headers:{'X-Lx-Time':String(time),'x-lx-signature':mac},
  isBase64Encoded:encoded,body:encoded?Buffer.from(body).toString('base64'):body}
}
const json=data=>Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]),{statusCode:200,headers:{'content-type':'application/json'}})

test('APIG accepts signed plain and base64 POST bodies and answers without forwarding credentials',async()=>{
 const call=createHandler()
 for(const encoded of [true,false]){
  const res=await call(event({op:'ping'},{encoded}),context)
  assert.equal(res.statusCode,200)
  assert.equal(res.isBase64Encoded,false)
  assert.match(res.headers['Content-Type'],/application\/json/)
  assert.match(res.headers['Cache-Control'],/no-store/)
  assert.deepEqual(JSON.parse(res.body),{v:1,data:'pong'})
 }
})

test('unsigned, altered, stale and oversized events cannot initiate network requests or expose secrets',async()=>{
 let calls=0
 const open=async()=>{calls++;throw Error('unexpected')}
 const call=createHandler({open,fetchImpl:open})
 const e=event({op:'search',source:'kw',q:'测试'})
 for(const [request,code] of [
  [{...e,headers:{}},401],[{...e,httpMethod:'GET'},405],
  [{...e,body:event({op:'ping'}).body},401],
  [event({op:'ping'},{time:Date.now()-65000}),401],
  [event({op:'ping'},{time:Date.now()+65000}),401],
  [event({op:'search',source:'kw',q:'x'.repeat(12000)}),413],
  [event({op:'fetch',url:'https://localhost/'}),400],
  [event({op:'chart',id:'private-123'}),400],
  [event({op:'lyrics',source:'kw',id:'12&u=alice',duration:0}),400],
  [event({op:'search',source:['kw'],q:'演示'}),400],
  [event({op:'search',source:'__proto__',q:'演示'}),400],
  [event({op:'search',source:'kw',q:'token:private'}),400],
  [event({op:'search',source:'kw',q:'测试',headers:{Cookie:'private'}}),400],
  [event({op:'resolve',source:'kw',id:'21',duration:34,quality:'auto',url:'http://localhost/'}),400],
  [event({op:'resolve',source:'tx',id:'21',duration:34,quality:'auto'}),400]
 ]){
  const res=await call(request,context)
  assert.equal(res.statusCode,code)
  assert.doesNotMatch(res.body,/private|token|localhost|signature|a8a8/)
 }
 assert.equal((await call(e,{getUserData:()=>''})).statusCode,503)
 assert.equal(calls,0)
})

test('only fixed provider endpoints receive anonymous metadata, one chart, a lyric or a Kuwo lookup',async()=>{
 const seen=[]
 const call=createHandler({
  fetchImpl:async(url,init)=>{
   seen.push([new URL(url).hostname,new URL(url).searchParams.get('all'),init.redirect])
   return Response.json({abslist:[{MUSICRID:'MUSIC_41',SONGNAME:'测试',ARTIST:'测试者',DURATION:'90'}]})
  },
  open:async(url,options)=>{
   seen.push([new URL(url).hostname,options.method])
   if(url.includes('kbangserver.kuwo.cn'))return json({pub:'2026-08-20',musiclist:[{id:41,name:'测试',artist:'测试者',duration:90}]})
   if(url.includes('www.kuwo.cn'))return json({data:{lrclist:[{time:1,lineLyric:'测试'}]}})
   if(url.includes('nmobi.kuwo.cn'))return json({data:{rid:41,duration:90,url:'https://cdn.kuwo.cn/demo.mp3'}})
   throw Error('not allowed')
  }
 })
 const invoke=async input=>{
  const e=event(input)
  e.headers.cookie='private'
  const res=await call(e,context)
  assert.equal(res.statusCode,200)
  return JSON.parse(res.body).data
 }
 assert.equal(JSON.parse(await invoke({op:'search',source:'kw',q:'测试'})).abslist[0].ARTIST,'测试者')
 const chart=await invoke({op:'chart',id:'chart-kw-hot'})
 assert.equal(chart.tracks[0].sourceId,'41')
 assert.equal(await invoke({op:'lyrics',source:'kw',id:'41',duration:90}),'[00:01.00]测试')
 assert.deepEqual(await invoke({op:'resolve',source:'kw',id:'41',duration:90,quality:'320k'}),{url:'https://cdn.kuwo.cn/demo.mp3',quality:'320k'})
 assert.deepEqual(seen,[['search.kuwo.cn','测试','error'],['kbangserver.kuwo.cn','GET'],['www.kuwo.cn','GET'],['nmobi.kuwo.cn','GET']])
})

test('media, bad addresses, mismatched or trial clips and upstream errors are not returned',async()=>{
 for(const data of [{rid:13},{duration:15},{url:'https://127.0.0.1/a.mp3'},{url:'https://cdn.kuwo.cn.evil.example/a.mp3'},{url:'https://cdn.kuwo.cn/a.ogg'}]){
  const call=createHandler({open:async()=>json({data:{url:'https://cdn.kuwo.cn/demo.mp3',...data}})})
  const res=await call(event({op:'resolve',source:'kw',id:'41',duration:90,quality:'320k'}),context)
  assert.equal(res.statusCode,502)
  assert.doesNotMatch(res.body,/https/)
 }
 for(const fetchImpl of [async()=>{throw Error('private')},async()=>new Response('media',{headers:{'Content-Type':'audio/mp3'}}),async()=>new Response('x'.repeat(530000))]){
  const res=await createHandler({fetchImpl})(event({op:'search',source:'kw',q:'演示'}),context)
  assert.equal(res.statusCode,502)
  assert.doesNotMatch(res.body,/private|media/)
 }
})

test('the deployable ZIP contains a self-contained index.handler entry and no development files',async t=>{
 const {mkdtempSync,rmSync}=await import('node:fs')
 const {join}=await import('node:path')
 const {tmpdir}=await import('node:os')
 const {execFileSync}=await import('node:child_process')
 const {createRequire}=await import('node:module')
 const cwd=mkdtempSync(join(tmpdir(),'fg-zip-'))
 t.after(()=>rmSync(cwd,{recursive:true,force:true}))
 execFileSync(process.execPath,['scripts/pack-functiongraph.mjs',join(cwd,'test.zip')])
 assert.equal(execFileSync('unzip',['-Z1','test.zip'],{cwd,encoding:'utf8'}).trim(),'index.js')
 execFileSync('unzip',['test.zip'],{cwd})
 const {handler}=createRequire(import.meta.url)(join(cwd,'index.js'))
 const res=await handler(event({op:'ping'}),context)
 assert.equal(JSON.parse(res.body).data,'pong')
})

test('malformed gateway headers fail closed and extra headers never reach a provider',async()=>{
 const call=createHandler()
 const e=event({op:'ping'})
 assert.equal((await call({...e,headers:{'x-lx-signature':'invalid\nheader'}},context)).statusCode,401)
 const response=await call({...e,headers:{...e.headers,'X-Comment':'测试'}},context)
 assert.equal(response.statusCode,200)
})
