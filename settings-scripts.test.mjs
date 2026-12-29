import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {build} from 'esbuild'
import {readSource} from './lx-scripts.js'

test('source import refuses redirects and enforces the byte limit without Content-Length',async()=>{
 await assert.rejects(readSource([],302))
 await assert.rejects(readSource([Buffer.alloc(262144),Buffer.alloc(1)],200))
 assert.equal(await readSource([Buffer.from('lx')],200),'lx')
})

test('Worker migrates active D1 row and falls through stale and Ogg URLs in QuickJS',async t=>{
 const sql=new DatabaseSync(':memory:')
 t.after(()=>sql.close())
 sql.exec(readFileSync('cloud-schema.sql','utf8'))
 const DB={
  prepare(query){
   const stmt=sql.prepare(query)
   let values=[]
   return {
    bind(...args){values=args;return this},
    async first(){return stmt.get(...values)},
    async all(){return {results:stmt.all(...values)}},
    async run(){return stmt.run(...values)}
   }
  },
  batch:statements=>Promise.all(statements.map(s=>s.run()))
 }
 // Load the Worker with the same precompiled WASM binding as workerd.
 const bundle=await build({stdin:{contents:readFileSync('cloud-music-worker.js','utf8')+'\nexport {resolveWithFallback,handleApi,cloudSettingsHtml}',resolveDir:process.cwd()},
  define:{'import.meta.url':JSON.stringify(import.meta.url)},platform:'node',format:'esm',bundle:true,write:false,plugins:[{name:'wasm',setup(builder){
   builder.onLoad({filter:/\.wasm$/},({path})=>({contents:'export default new WebAssembly.Module(Buffer.from("'+readFileSync(path).toString('base64')+'","base64"))'}))
  }}]})
 const {resolveWithFallback,handleApi,cloudSettingsHtml}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
 const html=cloudSettingsHtml()
 assert.match(html,/id="scriptList"/)
 new Function(html.match(/<script>([^]*?)<\/script>/)[1])
 const api=async(action,fields={})=>(await handleApi(new Request('https://example.org/api/sources',{method:'POST',
  body:JSON.stringify({u:'lx',p:'test',action,...fields})}),{DB,MUSIC_PASS:'test'})).json()
 const script=url=>'lx.on("request",async()=>'+JSON.stringify(url)+');lx.send("inited",{status:true,sources:{kw:{actions:["musicUrl"],qualitys:["128k"]}}})'
 const old=script('https://example.org/a.ogg')
 sql.prepare("INSERT INTO lx_scripts(id,script,updatedAt) VALUES('active',?,'old')").run(old)
 assert.equal((await api('read')).config.script,old)
 const stale='https://a.kuwo.cn/'+'a'.repeat(32)+'/65000000/song.mp3'
 const good='https://example.org/song.mp3'
 assert.equal((await api('addScript',{script:script(stale)})).ok,true)
 const calls=[]
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push([url,options.redirect])
  return new Response(script(good))
 })
 for(const url of ['http://127.1','https://foo.ts.net','http://[fd00::1]','http://100.100.100.100','ftp://example.org'])
  assert.equal((await api('addScript',{url})).ok,false)
 const url='https://example.org/source.js'
 assert.equal((await api('addScript',{url})).ok,true)
 assert.deepEqual(calls,[[url,'manual']])
 const items=(await api('listScripts')).scripts
 assert.equal(items.length,3)
 assert.ok(items.every(s=>!('script' in s)))
 const resolve=()=>resolveWithFallback(DB,{source:'kw',sourceId:'123',title:'Demo',artist:'A',duration:180})
 assert.equal((await resolve()).url,good)
 await api('toggleScript',{id:items[2].id,enabled:false})
 assert.equal((await resolve()).reason,'ogg')
 await api('deleteScript',{id:'active'})
 assert.equal((await resolve()).reason,'expired')
})
