import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {createDirectSource,directTracks} from '../src/providers/direct-source.js'
import {resolveLX} from '../src/lx/lx-runtime.mjs'
import {settingsPage} from '../src/settings/settings-page.js'
const id='live-1910'
const title='File:Auld Lang Syne.ogg'
const url='https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg'
const item={sha1:'73829e0e2d0037c74309063739c51e3170740e50',size:1943425,duration:141.55,mime:'application/ogg',url,
 extmetadata:{Copyrighted:{value:'False'},LicenseShortName:{value:'Public domain'},DateTimeOriginal:{value:'1910'}}}
const response=item=>Response.json({query:{pages:[{title,imageinfo:[item]}]}})
const query='https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo&titles=File:Auld_Lang_Syne.ogg'
test('only reviewed files are resolved, validated and coalesced, with no user headers',async()=>{
 let calls=0
 const api=createDirectSource(async(addr,options)=>{
  calls++
  assert.equal(new URL(addr).origin,'https://commons.wikimedia.org')
  assert.equal(options.redirect,'error')
  assert.equal(options.credentials,'omit')
  assert.equal(options.headers.Authorization,undefined)
  return response({...item,url:url+'?utm_source=commons.wikimedia.org'})
 })
 await assert.rejects(api.info('unknown'))
 assert.equal(calls,0)
 const [a,b]=await Promise.all([api.info(id),api.info(id)])
 assert.equal(a.url,url);assert.equal(b.url,url)
 assert.equal(calls,1)
 assert.equal(new Set(directTracks.map(t=>t.id)).size,3)
})
test('changed, unlicensed, foreign and ambiguous records fail closed',async()=>{
 for(const change of [{sha1:'changed'},{size:1},{duration:5},{mime:'image/png'},
   {extmetadata:{}},{extmetadata:{...item.extmetadata,Copyrighted:{value:'True'}}},
   {url:url.replace('upload.wikimedia.org','example.org')},{url:url+'?stale=true'},
   {url:url.replace('.ogg','-changed.ogg')},{url:url.replace('https:','http:')}]){
  const api=createDirectSource(async()=>response({...item,...change}))
  await assert.rejects(api.info(id),JSON.stringify(change))
 }
 const fake=createDirectSource(async()=>response(item))
 await assert.rejects(fake.info('commons-aida'))
 await assert.rejects(fake.bridge(id,{}).request(query.replace('.ogg','-changed.ogg')))
 await assert.rejects(fake.bridge(id,{}).request(query,{method:'POST'}))
})
test('the settings example makes a real LX-style metadata request and returns only the authorized URL',async()=>{
 const page=settingsPage('test')
 const lines=page.split('const example=[')[1].split("].join(")[0].trim().split('\n')
 const script=lines.map(s=>s.trim().replace(/,$/,'').slice(1,-1)).join('\n')
 let count=0
 const api=createDirectSource(async()=>{count++;return response(item)})
 const answer=await resolveLX(script,{source:'tx',musicInfo:{name:'Auld Lang Syne',singer:'Frank C. Stanley',duration:140},...api.bridge(id,{})})
 assert.equal(answer.id,id)
 assert.equal(count,1)
})
test('honor upstream throttling for all media requests without retry storms',async t=>{
 const api=createDirectSource(async()=>response(item))
 const fn=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:429,headers:{'retry-after':'175'}}))
 const req=new Request('http://localhost/')
 const first=await api.stream(req,{id,size:item.size})
 assert.equal(first.status,429)
 assert.equal(first.headers.get('retry-after'),'175')
 const second=await api.stream(req,directTracks[0])
 assert.equal(second.status,429)
 assert(+second.headers.get('retry-after')>=174)
 assert.equal(fn.mock.callCount(),1)
})
