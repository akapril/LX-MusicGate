// Full user flow with an authenticated, in-memory WebDAV fixture. No remote service.
import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {build} from 'esbuild'
import {Readable} from 'node:stream'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {collection} from './collection.mjs'
import {createPanel} from './panel.mjs'

test('an arbitrary LX script resolves a search hit via WebDAV without a pre-existing local recording',async t=>{
 const root='https://dav.example.org/my-library/'
 const track={title:'Test',artist:'Demo',album:'Fixture',source:'tx',sourceId:'demo-mid',refs:{mid:'demo-mid',numericId:'1042'},duration:44}
 const script=`/**
 * @name Demo
 * @version 3.5
 */
const {on,send,request,EVENT_NAMES}=lx
on(EVENT_NAMES.request, async ({source,action,info})=>{
 if(action!=='musicUrl'||info.type!=='320k'||source!=='tx'||info.musicInfo.songmid!=='demo-mid')throw Error()
 const item=await new Promise((resolve,reject)=>request('${root}'+info.musicInfo.songmid+'.json',{method:'GET'},(err,res)=>err?reject(err):resolve(res.body)))
 return item[info.type]
})
send(EVENT_NAMES.inited,{sources:{tx:{type:'music',actions:['musicUrl'],qualitys:['128k','320k']}}})`
 const cfg={mode:'lx',providers:['tx','kw'],quality:'320k',script}
 const dir=mkdtempSync(join(tmpdir(),'custom-lx-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const library={root,username:'demo',password:'{{SECRET_2myftoag}}'}
 const calls=[]
 const open=async(url,{method,headers})=>{
  calls.push([method,url])
  const reply=(statusCode,type,bytes,rest={})=>Object.assign(Readable.from([Buffer.from(bytes)]),{statusCode,headers:{'content-type':type,'content-length':String(bytes.length),...rest}})
  if(url===root&&method==='PROPFIND')return reply(207,'application/xml','<d:multistatus xmlns:d="DAV:"><d:response><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>')
  if(url===root+'demo-mid.json'&&method==='GET')return reply(200,'application/json',JSON.stringify({'320k':root+'demo.mp3'}))
  if(url===root+'demo.mp3'&&headers.Range==='bytes=0-2')return reply(206,'audio/mpeg','ID3',{'content-range':'bytes 0-2/300'})
  throw Error('unexpected request')
 }
 const built=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
 const worker=(await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'))).default
 const localLibrary={tracks:()=>[]},pass='unit-test',collections=collection(':memory:')
 t.after(()=>collections.close())
 const panel=createPanel({dataDir:pathToFileURL(dir+'/'),pass,open,localLibrary,publicTrack:()=>undefined})
 const settings=async(action,data={})=>{
  const res=await panel.handle(new Request('http://localhost/api/sources',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,password:pass,...data})}))
  const value=await res.json()
  assert.equal(res.status,200,value.message)
  assert(!JSON.stringify(value).includes(library.password))
  return value
 }
 const env={MUSIC_PASS:pass,collections,localLibrary,panel,providerSearch:panel.search(async()=>[track])}
 const request=(action,params={},headers={})=>worker.fetch(new Request('http://localhost/rest/'+action+'.view?'+new URLSearchParams({u:'lx',p:pass,f:'json',...params}),{headers}),env)
 const rest=async(action,params={})=>(await (await request(action,params)).json())['subsonic-response']
 const check=await settings('test',{config:cfg})
 assert.equal(check.profile.name,'Demo')
 assert.equal(check.profile.version,'3.5')
 await settings('save',{config:cfg})
 const song=(await rest('search3',{query:'Test'})).searchResult3.song[0]
 assert.match(song.title,/LX 点播/)
 const params={id:song.id}
 assert.equal((await rest('stream',params)).error.code,70)
 assert.deepEqual(calls,[])
 await settings('connectLibrary',{library})
 await settings('read')
 assert.deepEqual(calls,[['PROPFIND',root]])
 for(const action of ['stream','download']){
  const res=await request(action,params,{Range:'bytes=0-2'})
  assert.equal(res.status,206)
  assert.equal(res.headers.get('Content-Type'),'audio/mpeg')
  assert.equal(res.headers.get('Content-Range'),'bytes 0-2/300')
  assert.equal(await res.text(),'ID3')
 }
 assert.equal(calls.filter(entry=>entry[1].endsWith('.json')).length,1)
 await settings('disconnectLibrary')
 assert.equal((await rest('stream',params)).error.code,70)
 assert.equal(calls.length,4)
})
