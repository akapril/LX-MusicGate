import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import http from 'node:http'
import dns from 'node:dns/promises'
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'

const load=()=>import('../src/functiongraph/standalone-fetch.mjs')
function upstream(t,replies){
 const calls=[]
 t.mock.method(dns,'lookup',async host=>[{address:host==='private.example.org'?'10.0.0.1':'8.8.8.8',family:4}])
 t.mock.method(http,'request',(url,options,respond)=>{
  const client=new EventEmitter()
  client.end=body=>{
   options.lookup(url.hostname,{},(err,address)=>{
    assert.ifError(err)
    calls.push({url:url.href,address,headers:options.headers,body:body?.toString(),method:options.method})
    const {status=200,headers={},data=''}=replies.shift()
    respond(Object.assign(Readable.from([Buffer.from(data)]),{statusCode:status,headers}))
   })
  }
  return client
 })
 return calls
}

test('FunctionGraph fetch pins every redirect and strips private request headers',async t=>{
 const {publicFetch}=await load()
 const calls=upstream(t,[{status:303,headers:{location:'/m'}},{status:206,headers:{'content-type':'audio/mpeg'},data:'ID3audio'}])
 const result=await publicFetch('http://source.example.org/q',{method:'POST',headers:{Cookie:'cookie',Authorization:'hidden',Host:'secret',Range:'bytes=0-7'},body:'test'})
 assert.equal(result.status,206)
 assert.equal(result.redirected,true)
 assert.equal(result.url,'http://source.example.org/m')
 assert.equal(result.headers.get('content-type'),'audio/mpeg')
 assert.equal(await result.text(),'ID3audio')
 assert.deepEqual(calls.map(x=>[x.address,x.method,x.body]),[['8.8.8.8','POST','test'],['8.8.8.8','GET',undefined]])
 for(const {headers} of calls){
  assert.equal(headers.range,'bytes=0-7')
  for(const key of ['cookie','host','authorization'])assert.ok(!Object.hasOwn(headers,key))
 }
})

test('FunctionGraph fetch blocks local DNS, metadata and private redirects, supporting manual and error modes',async t=>{
 const {publicFetch}=await load()
 const calls=upstream(t,Array.from({length:3},()=>({status:302,headers:{location:'http://private.example.org/path'}})))
 for(const url of ['http://169.254.169.254','http://[::1]','http://127.1','http://private.example.org/']){
  await assert.rejects(publicFetch(url))
 }
 assert.equal(calls.length,0)
 const safe='http://source.example.org/'
 await assert.rejects(publicFetch(safe))
 await assert.rejects(publicFetch(safe,{redirect:'error'}))
 const manual=await publicFetch(safe,{redirect:'manual'})
 assert.equal(manual.status,302)
 assert.equal(manual.redirected,false)
 await manual.body.cancel()
 await assert.rejects(publicFetch(safe,{signal:AbortSignal.abort()}))
 assert.equal(calls.length,3)
})

test('single-file FunctionGraph package runs the actual worker, embedded schema and QuickJS in CommonJS',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-fg-standalone-'))
 t.after(()=>rmSync(dir,{force:true,recursive:true}))
 mkdirSync(join(dir,'src/functiongraph'),{recursive:true})
 for(const name of ['src/cloud','src/functiongraph/standalone-fetch.mjs','cloud-schema.sql'])symlinkSync(resolve(name),join(dir,name))
 writeFileSync(join(dir,'src/functiongraph/standalone.mjs'),`
 import schema from '../../cloud-schema.sql'
 import worker from '../cloud/cloud-music-worker.js'
 import {describeWasmLX} from '../cloud/cloud-lx-wasm.js'
 export async function handler(){
  const html=await (await worker.fetch(new Request('https://example.org/settings'),{})).text()
  const profile=await describeWasmLX("lx.on('request',()=>{});lx.send('inited',{sources:{kw:{actions:['musicUrl'],qualitys:['128k']}}})")
  const denied=[]
  for(const fn of [fetch,globalThis.fetch]){
   try{await fn('http://127.1/')}catch{denied.push(true)}
  }
  return {html,schema,profile,denied}
 }
 `)
 const archive=join(dir,'output','function.zip')
 execFileSync(process.execPath,[resolve('scripts/pack-standalone.mjs'),archive],{cwd:dir,stdio:'pipe'})
 assert.equal(execFileSync('unzip',['-Z1',archive],{encoding:'utf8'}),'index.js\n')
 execFileSync('unzip',['-q',archive],{cwd:dir})
 const original=t.mock.method(globalThis,'fetch',async()=>new Response(null))
 const {handler}=createRequire(import.meta.url)(join(dir,'index.js'))
 const {html,schema,profile,denied}=await handler()
 assert.match(html,/id="scriptList"/)
 assert.match(schema,/CREATE TABLE IF NOT EXISTS user_playlists/)
 assert.deepEqual(profile.sources,{kw:['128k']})
 assert.deepEqual(denied,[true,true])
 assert.equal(original.mock.callCount(),0)
 assert.equal(globalThis.fetch,original)
})
