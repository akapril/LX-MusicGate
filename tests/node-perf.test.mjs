import test from 'node:test'
import assert from 'node:assert/strict'
import {ChildProcess,execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {request} from 'node:http'
import {gunzipSync} from 'node:zlib'
import {build} from 'esbuild'
import {createProviderSearch} from '../src/providers/provider-search.mjs'
import {readExtra} from '../src/library/extras.mjs'
import {ffmpeg} from '../src/shared/ffmpeg.mjs'

const row=source=>({source,sourceId:'1',title:source,artist:'Singer',duration:120,refs:{id:source}})
test('search returns useful results before timeout and enriches repeat hits with late platforms',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date']})
 const late=Promise.withResolvers()
 const calls=[]
 const search=createProviderSearch({helper:{search(source){
  calls.push(source)
  return source==='kg'?late.promise:[row(source)]
 }}})
 const first=search('  Ｔest   song ')
 await new Promise(setImmediate)
 t.mock.timers.tick(600)
 const prompt=task=>Promise.race([task,new Promise(resolve=>setImmediate(()=>resolve([])))])
 const hits=await prompt(first)
 assert.deepEqual(hits.map(x=>x.source),['kw','tx'])
 hits[0].refs.id='changed'
 const repeat=await prompt(search('test song',['tx','kw','kg','kw']))
 assert.deepEqual(repeat.map(x=>x.refs.id),['tx','kw'])
 late.resolve([row('kg')])
 await new Promise(setImmediate)
 assert.deepEqual((await search('test song')).map(x=>x.source),['kw','tx','kg'])
 assert.equal(calls.length,3)
 t.mock.timers.tick(180001)
 await search('test song')
 assert.equal(calls.length,6)
})

test('a single cached provider does not cut off two working platforms',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date']})
 const search=createProviderSearch({helper:{search(source){
  if(source==='kw')return [row(source)]
  return new Promise(resolve=>setTimeout(()=>resolve([row(source)]),550))
 }}})
 await search('Song',['kw'])
 const hits=search('Song')
 await new Promise(setImmediate)
 t.mock.timers.tick(400)
 await new Promise(setImmediate)
 t.mock.timers.tick(150)
 assert.deepEqual((await hits).map(x=>x.source),['kw','tx','kg'])
})

test('search retries failures immediately, caches valid misses briefly and evicts old queries',async t=>{
 t.mock.timers.enable({apis:['Date']})
 let calls=0
 const search=createProviderSearch({helper:{search(source){
  if(++calls===1)throw Error('offline')
  return calls===2?[]:[row(source)]
 }}})
 const query=()=>search('Title',['kw'])
 assert.deepEqual(await query(),[])
 assert.deepEqual(await query(),[])
 assert.deepEqual(await query(),[])
 assert.equal(calls,2)
 t.mock.timers.tick(30001)
 assert.equal((await query()).length,1)
 for(let i=0;i<205;i++)await search('track '+i,['kw'])
 const before=calls
 await query()
 assert.equal(calls,before+1)
})

async function fixture(t){
 const dir=await mkdtemp(join(await realpath(tmpdir()),'lx-perf-'))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 return dir
}

test('local covers share decoding, bound misses and isolate thumbnail sizes',async t=>{
 const dir=await fixture(t)
 const audio=join(dir,'track.mp3')
 await writeFile(audio,'no embedded picture')
 const png=execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','color=blue:size=40x20','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1'])
 const decodes=t.mock.method(ChildProcess.prototype,'spawn')
 t.mock.timers.enable({apis:['Date']})
 const read=size=>readExtra('getCoverArt',new URLSearchParams({size}),[audio])
 assert.equal(await read(16),null)
 assert.equal(await read(16),null)
 assert.equal(decodes.mock.callCount(),1)
 t.mock.timers.tick(600001)
 assert.equal(await read(16),null)
 assert.equal(decodes.mock.callCount(),2)
 await writeFile(join(dir,'track.png'),png)
 const [a,b]=await Promise.all([read(20),read(20)])
 assert.equal(a.headers.get('cache-control'),'private, max-age=3600')
 assert.equal(a.headers.get('content-type'),'image/png')
 const bytes=Buffer.from(await a.arrayBuffer())
 assert.deepEqual(Buffer.from(await b.arrayBuffer()),bytes)
 assert.deepEqual(Buffer.from(await (await read(20)).arrayBuffer()),bytes)
 assert.equal(bytes.readUInt32BE(16),20)
 assert.equal(decodes.mock.callCount(),3)
 assert.equal(Buffer.from(await (await read(10)).arrayBuffer()).readUInt32BE(16),10)
 t.mock.timers.tick(1800001)
 await read(20)
 assert.equal(decodes.mock.callCount(),5)
})

async function server(t){
 const dir=await fixture(t)
 await symlink(resolve('node_modules'),join(dir,'node_modules'),'dir')
 await build({entryPoints:['src/server/private.mjs'],bundle:true,platform:'node',target:'node22',format:'esm',
  loader:{'.mp3':'binary'},external:['quickjs-emscripten'],outfile:join(dir,'dist/private.mjs')})
 const child=spawn(process.execPath,['dist/private.mjs','--test'],{
  cwd:dir,env:{HOME:dir,MUSIC_PASS:'test',PORT:'0',LX_CATALOG_SEARCH:'0'},stdio:['ignore','pipe','inherit']
 })
 t.after(async()=>{
  if(child.exitCode!==null||child.signalCode!==null)return
  const exit=once(child,'exit')
  child.kill()
  await exit
 })
 const [line]=await once(child.stdout,'data',{signal:AbortSignal.timeout(10000)})
 const origin=String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0]
 return async(action,{method='GET',headers={},params={}}={})=>{
  const query=new URLSearchParams({u:'lx',p:'test',f:'json',...params})
  const req=request(origin+'/rest/'+action+'.view?'+query,{method,headers})
  const response=once(req,'response')
  req.end()
  const [res]=await response
  const chunks=[]
  for await(const chunk of res)chunks.push(chunk)
  return {status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}
 }
}

test('metadata validators work across gzip, plain GET and HEAD, never hiding auth errors or other actions',async t=>{
 const api=await server(t)
 for(const action of ['getAlbumList','getAlbumList2','getArtists','getIndexes','getPlaylists','search3']){
  const params={type:'alphabeticalByName',f:action==='getIndexes'?'xml':'json'}
  const plain=await api(action,{params})
  const tag=plain.headers.etag
  assert.match(tag,/^W\/"[a-f0-9]{40,64}"$/,action)
  assert.equal(plain.body.length,Number(plain.headers['content-length']))
  assert.match(plain.headers.vary,/Accept-Encoding/i)
  for(const method of ['GET','HEAD']){
   const headers={'if-none-match':method==='HEAD'?tag:'"other", '+tag.slice(2),'accept-encoding':'gzip'}
   const same=await api(action,{method,params,headers})
   assert.equal(same.status,304,action)
   assert.equal(same.headers.etag,tag)
   assert.match(same.headers.vary,/Accept-Encoding/i)
   assert.equal(same.body.length,0)
   assert.equal(same.headers['content-length'],undefined)
  }
 }
 const raw=await api('search3')
 const head=await api('search3',{method:'HEAD'})
 assert.equal(head.headers['content-length'],raw.headers['content-length'])
 assert.equal(head.body.length,0)
 const identity=await api('search3',{headers:{'accept-encoding':'gzip;q=0'}})
 assert.equal(identity.headers['content-encoding'],undefined)
 assert.deepEqual(identity.body,raw.body)
 const packed=await api('search3',{headers:{'accept-encoding':'gzip','if-none-match':'"stale"'}})
 assert.equal(packed.headers['content-encoding'],'gzip')
 assert.equal(Number(packed.headers['content-length']),packed.body.length)
 assert.equal(packed.headers.etag,raw.headers.etag)
 assert.deepEqual(gunzipSync(packed.body),raw.body)
 const headers={'if-none-match':'*'}
 assert.equal((await api('getArtists',{headers})).status,304)
 for(const result of [await api('getArtists',{headers,params:{p:'invalid'}}),await api('search3',{headers,method:'POST'}),
  await api('getRandomSongs',{headers}),await api('stream',{params:{id:'s1'},headers}),await api('download',{params:{id:'s1'},headers})]){
  assert.equal(result.status,200)
  assert.equal(result.headers.etag,undefined)
 }
})
