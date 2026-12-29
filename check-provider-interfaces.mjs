// Isolated smoke test for the actual Subsonic handler, using only the public-domain fixture.
import {build} from 'esbuild'
import {library} from './local-library.mjs'
import {collection} from './collection.mjs'
import {parseRows} from './lx-import.mjs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtemp,readFile,copyFile,realpath,rm} from 'node:fs/promises'
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
const result=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))
const root=await mkdtemp(join(await realpath(tmpdir()),'lx-provider-api-'))
const env={MUSIC_PASS:randomBytes(16).toString('hex'),collections:collection(':memory:'),localLibrary:library([root])}
const req=(method,p={},headers={})=>worker.fetch(new Request('http://localhost/rest/'+method+'.view?'+new URLSearchParams({u:'lx',p:env.MUSIC_PASS,f:'json',v:'1.16.1',c:'check',...p}),{headers}),env)
const json=async(method,p)=>(await (await req(method,p)).json())['subsonic-response']
try{
 const sample=await readFile('sample.mp3')
 const track={name:'Public domain control',singer:'Fixture',interval:'02:09'}
 const list=[{...track,source:'kw',rid:'MUSIC_900001'},{...track,source:'tx',songmid:'FixtureMID'}]
 env.collections.importLists(parseRows([{name:'Fixture',list}]))
 const id=(await json('getPlaylists')).playlists.playlist[0].id
 const entries=async()=>(await json('getPlaylist',{id})).playlist.entry
 const files=['kw_900001.mp3','tx_FixtureMID.mp3']
 for(const [i,name] of files.entries()){
  const entry=(await entries())[i]
  assert.equal((await json('stream',{id:entry.id})).error.code,70)
  await copyFile('sample.mp3',join(root,name))
  await env.localLibrary.refresh()
  const song=(await entries())[i]
  assert(!song.title.includes('仅记录'))
  assert.equal(song.id,entry.id)
  const params={id:song.id}
  const r=await req('stream',params,{Range:'bytes=512-1535'})
  assert.equal(r.status,206)
  assert.deepEqual(Buffer.from(await r.arrayBuffer()),sample.subarray(512,1536))
  const full=await req('stream',params)
  assert.equal(full.status,200)
  assert.deepEqual(Buffer.from(await full.arrayBuffer()),sample)
  console.log(list[i].source,'PASS: missing → local mapping → partial 206 → full 200')
 }
}finally{
 env.collections.close()
 await rm(root,{recursive:true,force:true})
}
