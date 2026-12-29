import test from 'node:test'
import assert from 'node:assert/strict'
import {resolveLX,inspectLX,describeLX} from '../src/lx/lx-runtime.mjs'

const original='https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg'
const other='https://upload.wikimedia.org/wikipedia/commons/c/cd/MeekerBallGame.ogg'
const localId='local-1234567890abcdef1234567890ab'
const options={source:'kw',musicInfo:{name:'Auld Lang Syne',localId},allowedIds:[localId]}
const script=body=>'lx.on(lx.EVENT_NAMES.request,async ({source,action,info})=>{'+body+'});lx.send(lx.EVENT_NAMES.inited,{status:true})'
const constant=value=>script('return '+JSON.stringify(value))
const denied=(code,opts=options)=>assert.rejects(resolveLX(code,opts),err=>err instanceof Error&&err.message==='LX_REJECTED')

test('LX receives the musicUrl event, supports promises, and isolates virtual timers',async()=>{
 const code=script(`
   if (source!=='kw'||action!=='musicUrl'||info.type!=='128k'||info.musicInfo.name!=='Auld Lang Syne') throw 1
   let changed=false
   const id=setTimeout(()=>{changed=true},1)
   clearTimeout(id)
   const link=await new Promise(resolve=>setTimeout(resolve,12,`+JSON.stringify(original)+`))
   if(changed)throw 2
   return link
 `)
 assert.deepEqual(await resolveLX(code,options),{id:'live-1910'})
 assert.deepEqual(await resolveLX(constant(other),options),{id:'live'})
})
test('only the calling library can allow a local file ID',async()=>{
 const code=script('return "library://track/"+info.musicInfo.localId')
 assert.deepEqual(await resolveLX(code,options),{id:localId})
 await denied(code,{...options,allowedIds:[]})
 await denied(constant('library://track/local-../outside'),{...options,allowedIds:['local-../outside']})
})
test('only exact primitive strings can select a recording',async()=>{
 for(const value of [original+'?test',original+'\0more','https://example.invalid/path','file:///name',{url:original}])await denied(constant(value))
 await denied(script('return new String('+JSON.stringify(original)+')'))
})
test('untrusted code has no access to host globals, metadata secrets, or a network bridge',async()=>{
 const code=script(`
   if(typeof process!=="undefined"||typeof require!=="undefined"||typeof fetch!=="undefined"||
    typeof WebAssembly!=="undefined"||typeof Deno!=="undefined"||typeof std!=="undefined"||
    typeof os!=="undefined"||typeof XMLHttpRequest!=="undefined"||typeof WebSocket!=="undefined")throw 1
   if(info.musicInfo.path||info.musicInfo.cookie) throw 2
   return `+JSON.stringify(original))
 assert.deepEqual(await resolveLX(code,{...options,musicInfo:{...options.musicInfo,path:'/private',cookie:'private'}}),{id:'live-1910'})
 await denied(script('try{lx.request("https://example.invalid", {}, ()=>{})}catch{};return '+JSON.stringify(original)))
 await denied('import fs from "node:fs";'+constant(original))
})
test('parse errors, refusals, empty handlers and leaked error content become the same error',async()=>{
 for(const code of ['','{','throw Error("private")','lx.send("inited",{status:false})','x'.repeat(256*1024+1),script('throw "secret"')])await denied(code)
})
test('limits interrupt CPU loops, unbounded jobs, unsettled promises and excess memory', {timeout:10000},async()=>{
 for(const code of ['while(true){}',script('for(;;)await Promise.resolve()'),script('return new Promise(()=>{})'),script('new ArrayBuffer(64*1024*1024);return '+JSON.stringify(original))])await denied(code)
 assert.deepEqual(await resolveLX(constant(other),options),{id:'live'})
})
test('delayed registration, cancellable intervals and request denial preserve isolation',async()=>{
 const deferred='setTimeout(()=>{'+script('return new Promise(resolve=>{let n=0;const timer=setInterval(()=>{if(++n===2){clearInterval(timer);resolve('+JSON.stringify(original)+')}},10)})')+'},1)'
 assert.deepEqual(await resolveLX(deferred,options),{id:'live-1910'})
 await denied(script('return new Promise(resolve=>setTimeout(resolve,5000,"wrong"))'))
 await denied('try{lx.send("inited",{status:false})}catch{};'+constant(original))
 await denied(script('await import("node:fs");return '+JSON.stringify(original)))
})

const inited="lx.on('request',()=>{});lx.send(lx.EVENT_NAMES.inited,{status:true,sources:{kw:{actions:['musicUrl']}}})"
const rejectInit=code=>assert.rejects(inspectLX(code),e=>e instanceof Error&&e.message==='LX_REJECTED')
test('inspectLX reports declared supported musicUrl sources in host order without calling the handler',async()=>{
 const code=`
   lx.on(lx.EVENT_NAMES.request,()=>lx.request('https://example.invalid'))
   const a={type:'music',actions:['musicUrl','musicUrl']}
   lx.send('inited',{status:true,sources:{kg:a,mg:a,tx:a,kw:a,wy:a,custom_src:a,['__proto__']:a,constructor:a,prototype:a,'bad.key':a}})
 `
 assert.deepEqual(await inspectLX(code),['kw','tx','kg','wy','mg','custom_src'])
 await denied(code)
 const delayed=`lx.on('request',()=>{});setTimeout(()=>lx.send('inited',{status:true,sources:{
   kw:{actions:['lyric']},tx:{actions:['pic','musicUrl']},kg:{actions:'musicUrl'}
 }}),10)`
 assert.deepEqual(await inspectLX(delayed),['tx'])
})
test('inspectLX cannot infer a source from runtime return values or inherited or malformed properties',async()=>{
 for(const code of [constant(original),"lx.send('inited',{status:false})","lx.send('inited',{status:true,sources:{wy:{actions:['musicUrl']}}})",
  "lx.send('inited',{status:true,sources:Object.create({kw:{actions:['musicUrl']}})})",
  "Array.prototype.includes=()=>true;lx.send('inited',{status:true,sources:{kw:{actions:['lyric']}}})",
  'try{lx.request("ignored")}catch{};'+inited,inited+'; Promise.resolve().then(()=>lx.request("ignored"))',
  'throw Error("private")','{','',null,'x'.repeat(256*1024+1),'while(true){}','new ArrayBuffer(64*1024*1024);'+inited])await rejectInit(code)
 assert.deepEqual(await inspectLX(inited),['kw'])
})

test('declarations accept status omission and require an actual handler',async()=>{
 const info="lx.send('inited',{sources:{kg:{actions:['pic']},kw:{actions:['musicUrl'],qualitys:['320k','128k','fake','128k']},tx:{actions:['musicUrl'],qualitys:['flac']}}})"
 const code="lx.on('request',()=>lx.request('rejected'));"+info
 assert.deepEqual(await describeLX(code),{kw:['128k','320k'],tx:['flac']})
 assert.deepEqual(await inspectLX(code),['kw','tx'])
 await rejectInit(info)
 await rejectInit(code.replace('{sources:', '{status:false,sources:'))
})
test('selected quality and whitelisted LX aliases and meta survive without credentials',async()=>{
 const code=script(`
  const m=info.musicInfo
  if(info.type!=='320k'||m.meta.songId!==333||m.source!==source||m.meta._qualitys['320k'].hash!=='hash320'||m.qualitys[0].type!=='320k'||m._types['320k'].hash!=='hash320')throw 1
  if(m.meta.cookie||m.meta.url||m.meta._qualitys['320k'].token||m.qualitys[0].secret)throw 2
  return `+JSON.stringify(original))
 const opts={...options,quality:'320k',musicInfo:{...options.musicInfo,meta:{songId:333,cookie:'no',url:'no',_qualitys:{'320k':{hash:'hash320',token:'no'}},qualitys:[{type:'320k',secret:'no'}]}}}
 assert.deepEqual(await resolveLX(code,opts),{id:'live-1910'})
 await denied(constant(original),{...options,quality:'bad'})
})
const viaCallback=script(`return new Promise((resolve,reject)=>{
 const cancel=lx.request('https://catalog.invalid/v1',{method:'POST',form:{track:'abc'},timeout:2500},(err,resp,body)=>{
   if(err||resp.body!==body||resp.statusCode!==200||resp.headers['content-type']!=='application/json'||resp.headers['set-cookie'])return reject()
   resolve(body.track)
 })
 if(typeof cancel!=='function')reject()
})`)
test('request and URL approval are separate explicit capabilities with I/O outside the CPU limit',async()=>{
 const calls=[]
 const url='https://library.invalid/track'
 const request=async (addr,opts)=>{
  calls.push([addr,opts.method,opts.form.track,opts.timeout])
  await new Promise(resolve=>setTimeout(resolve,210))
  return {statusCode:200,headers:{'content-type':'application/json','set-cookie':'no'},body:{track:url}}
 }
 const approveUrl=async value=>value===url?'private-track':null
 await denied(viaCallback,{...options,approveUrl})
 assert.deepEqual(await resolveLX(viaCallback,{...options,request,approveUrl}),{id:'private-track'})
 assert.deepEqual(calls,[['https://catalog.invalid/v1','POST','abc',2500]])
 await denied(viaCallback,{...options,request})
 await denied(constant(url),{...options,approveUrl:async()=>'../outside'})
 await denied(constant(url),{...options,approveUrl:async()=>null})
})
test('malformed inputs never reach the parent, and errors are made private',async()=>{
 let seen=0
 const opts={...options,request:async()=>{seen++;throw Error('private')},approveUrl:async()=>{seen++;return 'wrong'}}
 for(const url of ['file:///a','https://a.invalid/\nsecret','https://u:p@example.invalid']){
  await denied(constant(url),opts)
  await denied(script('return new Promise(r=>lx.request('+JSON.stringify(url)+',{},r))'),opts)
 }
 await denied(script("return new Promise(r=>lx.request('https://catalog.invalid',{headers:{Host:'bad'}},r))"),opts)
 assert.equal(seen,0)
 const onFailure=script("return new Promise((r,j)=>lx.request('https://catalog.invalid',{},err=>err&&err.message==='LX_REJECTED'?r("+JSON.stringify(original)+"):j()))")
 assert.deepEqual(await resolveLX(onFailure,opts),{id:'live-1910'})
 assert.equal(seen,1)
})

test('the guest can cancel queued requests and chain callbacks without sharing the host',async()=>{
 const asked=[]
 const code=script(`
  const get=(name)=>new Promise((resolve,reject)=>{
    lx.request('https://library.invalid/'+name,{},(err,resp,body)=>err?reject(err):resolve(body))
  })
  const cancel=lx.request('https://library.invalid/cancelled',{},()=>{throw 1})
  cancel()
  const first=await get('first')
  const second=await get(first)
  return second
 `)
 const request=async (url,opts)=>{
  asked.push([url,opts.method])
  return {statusCode:200,headers:{},body:asked.length===1?'second':other}
 }
 assert.deepEqual(await resolveLX(code,{...options,request}),{id:'live'})
 assert.deepEqual(asked,[['https://library.invalid/first','GET'],['https://library.invalid/second','GET']])
 await denied("try{lx.request('https://library.invalid/start',{},()=>{})}catch{};"+constant(other),{...options,request})
 assert.equal(asked.length,2)
})
test('only explicitly supplied callbacks authorize requests and extra URLs',async()=>{
 let calls=0
 const extra='https://library.invalid/test'
 const approveUrl=async url=>{
  calls++
  await new Promise(resolve=>setTimeout(resolve,50))
  return url===extra?'library-123':null
 }
 const inherited=Object.assign(Object.create({approveUrl}),options)
 await denied(constant(extra),inherited)
 await denied(constant('library://track/local-456'),{...options,approveUrl})
 assert.equal(calls,0)
 assert.deepEqual(await resolveLX(constant(extra),{...options,approveUrl}),{id:'library-123'})
 assert.equal(calls,1)
})
test('bad request payloads, excessive requests and malformed host replies fail closed',async()=>{
 let calls=0
 const opts={...options,request:async()=>{calls++}}
 const make=value=>script("return new Promise(r=>lx.request('https://library.invalid/test',"+value+",(e,s,b)=>r(b)))")
 for(const input of [
  "{method:'POST',form:{['__proto__']:1}}",
  "{headers:{Authorization:'no'}}","{headers:{Accept:'ok\\r\\nX: bad'}}",
  "{method:'GET',body:'bad'}","{method:'CONNECT'}","{timeout:10001}",
  "{method:'POST',body:'X'.repeat(33000)}","{redirect:'follow'}"
 ])await denied(make(input),opts)
 await denied(script("for(let i=0;i<9;i++)lx.request('https://library.invalid',{},()=>{});return "+JSON.stringify(other)),opts)
 assert.equal(calls,0)
 const code=make('{}')
 for(const reply of [{statusCode:700,body:other},{statusCode:200,body:'x'.repeat(256*1024)},{statusCode:200,body:JSON.parse('{"constructor":{}}')}]){
  await denied(code,{...options,request:async()=>reply})
 }
})
test('description filters malformed quality lists and supports delayed handler registration',async()=>{
 const code=`
  lx.send('inited',{sources:{
   kw:{actions:['musicUrl'],qualitys:[]},
   tx:{actions:['musicUrl'],qualitys:['unknown']},
   kg:{actions:['musicUrl'],qualitys:['flac24bit','flac']}
  }})
  setTimeout(()=>lx.on('request',()=>{throw 1}),5)
 `
 assert.deepEqual(await describeLX(code),{kg:['flac','flac24bit']})
 await rejectInit(code.replace("['flac24bit','flac']","'flac'"))
})
test('LX host metadata and desktop aliases stay inside the guest',async()=>{
 const code='/** @name Unit Example */\n'+script(`
  if(window.lx!==lx||lx.env!=='desktop'||!lx.version)throw 1
  if(lx.currentScriptInfo.name!=='Unit Example'||!lx.currentScriptInfo.rawScript.includes('Unit Example'))throw 2
  console.log('suppressed')
  return `+JSON.stringify(original))
 assert.deepEqual(await resolveLX(code,options),{id:'live-1910'})
})

test('inspection considers at most 16 own keys including non-enumerable declarations',async()=>{
 const keys=Array.from({length:17},(_,i)=>'platform_'+i)
 const code=`lx.on('request',()=>{});const sources={};
 for(let i=0;i<17;i++)Object.defineProperty(sources,'platform_'+i,{value:{actions:['musicUrl']}})
 lx.send('inited',{sources})`
 assert.deepEqual(await inspectLX(code),keys.slice(0,16))
})
