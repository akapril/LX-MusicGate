import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {readFileSync,existsSync,mkdtempSync,statSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {randomBytes} from 'node:crypto'
import {build} from 'esbuild'
import {collection} from './collection.mjs'
import {createPanel} from './panel.mjs'
import {sample} from './panel-library.mjs'
import {supportsAggregate,resolveAggregate} from './lx-redirect.mjs'

const url='https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg'
const [row]=sample({tracks:()=>[]})
const path=process.env.LX_AGGREGATE_FIXTURE
const script=path?readFileSync(path,'utf8'):''
const opts={skip:!path&&'LX_AGGREGATE_FIXTURE points to the original script, never committed'}
const payload=(body,type='application/json',statusCode=200,length=Buffer.byteLength(body))=>
 Object.assign(Readable.from([Buffer.from(body)]),{statusCode,headers:{'content-type':type,'content-length':String(length)}})
function makeOpen(link){
 const events=[]
 const open=async(value,{method,headers})=>{
  assert(!headers.Cookie&&!headers.Authorization)
  const u=new URL(value)
  if(value===url){
   events.push('HEAD')
   assert.equal(method,'HEAD')
   return payload('','application/ogg',200,1943425)
  }
  if(u.protocol!=='https:'||!u.searchParams.has('songmid')){events.push('unexpected');throw Error()}
  events.push('lookup')
  assert.equal(method,'GET')
  assert.equal(u.searchParams.get('quality'),'128k')
  assert.equal(u.searchParams.get('songmid'),row.sourceId)
  return typeof link==='function'?link():payload(JSON.stringify({code:200,url:link}))
 }
 return {open,events}
}
test('other scripts and unknown recordings never gain metadata access',async()=>{
 assert.equal(supportsAggregate({mode:'lx',script:'/*! @name 仓库音源整合 */'}),false)
 const net=makeOpen(url)
 assert.equal(await resolveAggregate('other',row,net.open),null)
 assert.deepEqual(net.events,[])
})
test('saved LX musicUrl must select the verified edition and complete its own HEAD check',opts,async()=>{
 const net=makeOpen(url)
 assert(supportsAggregate({mode:'lx',script}))
 assert(!supportsAggregate({mode:'library',script}))
 assert.equal(await resolveAggregate(script,{...row,artist:'Other'},net.open),null)
 assert.equal(await resolveAggregate(script,{...row,sourceId:'other'},net.open),null)
 assert.deepEqual(net.events,[])
 const good=await resolveAggregate(script,row,net.open)
 assert.equal(good.id,'live-1910')
 assert(net.events.includes('lookup')&&net.events.includes('HEAD')&&!net.events.includes('unexpected'))
})
test('no signed CDN, arbitrary host or non-JSON response may trigger a client redirect or media probe',opts,async()=>{
 for(const target of [url+'?ticket=private','https://other.invalid/audio','http://127.0.0.1/secret',
  ()=>payload('ID3','audio/mpeg'),()=>payload('x'.repeat(65537)),()=>payload('{"code":403}')]){
  const net=makeOpen(target)
  const result=await resolveAggregate(script,row,net.open)
  assert.equal(result.id,null)
  assert(net.events.length>=1&&net.events.every(e=>e==='lookup'))
  assert(!JSON.stringify(result).includes('private'))
  if(typeof target==='string')assert.equal(result.status,'unverified')
 }
})
const out=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
const {default:worker,publicTrack,streamPublic}=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))
test('aggregate redirect is separate, authenticated and reversible on real LX playlist IDs',opts,async t=>{
 const folder=mkdtempSync(join(tmpdir(),'lx-direct-'))
 const db=collection(':memory:'),pw=randomBytes(16).toString('hex')
 t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true})})
 db.importLists([{name:'Fixture',tracks:[row]}])
 const localLibrary={tracks:()=>[],stream:()=>assert.fail('no local fallback')}
 const net=makeOpen(url)
 const params={pass:pw,localLibrary,publicTrack,streamPublic,collections:db,dataDir:pathToFileURL(folder+'/'),open:net.open}
 const env={MUSIC_PASS:pw,localLibrary,collections:db,panel:createPanel(params)}
 const setting=async(action,data={})=>env.panel.handle(new Request('http://localhost/api/sources',{method:'POST',
  headers:{'Content-Type':'application/json'},body:JSON.stringify({action,password:pw,...data})}))
 const call=(name,p={},method='GET')=>worker.fetch(new Request('https://local.invalid/rest/'+name+'.view?'+new URLSearchParams({u:'lx',p:pw,f:'json',...p}),{method}),env)
 const api=async(...args)=>(await (await call(...args)).json())['subsonic-response']
 const read=async()=>await(await setting('read')).json()
 const toggle=enabled=>setting('setLXRedirect',{enabled})
 assert.equal((await toggle(true)).status,400)
 await setting('save',{config:{providers:['kw'],mode:'lx',quality:'auto',script}})
 assert.equal((await read()).lxRedirect,false)
 assert.equal((await setting('setLXRedirect',{enabled:true,password:'wrong'})).status,401)
 assert.equal((await toggle('true')).status,400)
 const config=(await read()).config
 assert.equal((await toggle(true)).status,200)
 const file=join(folder,'lx-redirect.json')
 assert.equal(statSync(file).mode&0o777,0o600)
 env.panel=createPanel(params)
 assert.equal((await read()).lxRedirect,true)
 assert.equal((await read()).publicRedirect,false)
 assert.deepEqual((await read()).config,config)
 assert.equal(net.events.length,0)
 const list=(await api('getPlaylists')).playlists.playlist[0]
 const id=(await api('getPlaylist',{id:list.id})).playlist.entry[0].id
 assert(id.startsWith('lx-'))
 assert.equal((await api('stream',{id,p:'wrong'})).error.code,40)
 assert.equal(net.events.length,0)
 const result=await call('stream',{id})
 assert.equal(result.status,302)
 assert.equal(result.headers.get('location'),url)
 assert.equal(result.headers.get('x-lx-source'),'lx-aggregate')
 assert(net.events.includes('HEAD'))
 const before=net.events.length
 assert.equal((await call('stream',{id},'HEAD')).status,302)
 assert(!(await call('stream',{id},'POST')).headers.has('location'))
 assert(!(await call('download',{id})).headers.has('location'))
 assert.equal(net.events.length,before)
 const probe=await(await setting('testLXRedirect')).json()
 assert.equal(probe.status,'ready')
 assert(!JSON.stringify(probe).includes('https://'))
 await toggle(false)
 assert(!(await call('stream',{id})).headers.has('location'))
 assert.equal((await read()).lxRedirect,false)
 assert(!existsSync(join(folder,'public-redirect.json')))
})

test('signed mirrors need a matching media digest, size, and MIME before an LX redirect',async()=>{
 const {verifiedEdition}=await import('./lx-redirect.mjs')
 const digest='sha-256=:DSd96WnOApWZI+wy/ZSJemeRzxg/2VQZjV4CFm42+wQ=:'
 const ok={'content-length':'1943425','content-type':'audio/ogg','content-digest':digest}
 assert.equal(verifiedEdition(ok),true)
 for(const change of [{'content-digest':undefined},{'content-digest':digest.replace('Wn','wn')},
  {'content-length':'1234'},{'content-type':'text/html'},{'content-encoding':'gzip'}]){
  assert.equal(verifiedEdition({...ok,...change}),false)
 }
})
test('a simulated upstream response for a different file does not use the standalone trial fallback',opts,async t=>{
 const dir=mkdtempSync(join(tmpdir(),'lx-unverified-')),pw=randomBytes(16).toString('hex')
 const db=collection(':memory:')
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 const net=makeOpen('https://other.invalid/audio?private=secret')
 const localLibrary={tracks:()=>[],stream:()=>assert.fail('no fallback')}
 const panel=createPanel({pass:pw,localLibrary,publicTrack,streamPublic,collections:db,dataDir:pathToFileURL(dir+'/'),open:net.open})
 const env={MUSIC_PASS:pw,collections:db,panel,localLibrary,providerSearch:async()=>[row]}
 const setting=async(action,data={})=>(await panel.handle(new Request('http://localhost/api/sources',{method:'POST',
  headers:{'Content-Type':'application/json'},body:JSON.stringify({action,password:pw,...data})}))).json()
 const call=(name,p={})=>worker.fetch(new Request('https://local.invalid/rest/'+name+'.view?'+new URLSearchParams({u:'lx',p:pw,f:'json',...p})),env)
 await setting('save',{config:{providers:['kw'],mode:'lx',quality:'auto',script}})
 await setting('setLXRedirect',{enabled:true})
 const search=(await(await call('search3',{query:row.title})).json())['subsonic-response']
 const song=search.searchResult3.song.find(item=>item.id.startsWith('lx-'))
 assert(song)
 const r=await call('stream',{id:song.id})
 assert(!r.headers.has('location'))
 const failure=(await r.json())['subsonic-response'].error
 assert.equal(failure.code,70)
 assert.match(failure.message,/无法核验/)
 const result=await setting('testLXRedirect')
 assert.equal(result.status,'unverified')
 assert.equal(result.ready,false)
 assert(!JSON.stringify(result).includes('secret'))
 assert(net.events.every(e=>e==='lookup'))
})
