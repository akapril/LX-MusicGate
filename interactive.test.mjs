import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {collection} from './collection.mjs'
const bundle=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const track={source:'tx',sourceId:'MID77',title:'春日',artist:'示例',album:'春',duration:131,refs:{mid:'MID77'}}
const second={...track,source:'kw',sourceId:'22',refs:{rid:'22'}}
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'music-interactive-'))
 const path=join(dir,'test.db')
 const calls=[]
 const db=()=>collection(path,{recommendations:true})
 const env={MUSIC_PASS:randomBytes(18).toString('hex'),collections:db(),providerSearch:async (query,sources)=>{
  calls.push({query,sources})
  return [track,second].filter(row=>sources.includes(row.source))
 }}
 t.after(()=>{env.collections.close();rmSync(dir,{recursive:true,force:true})})
 const request=(action,params={},method='GET')=>{
  const body=new URLSearchParams({u:'lx',p:env.MUSIC_PASS,f:'json',c:'check',v:'1.16.1'})
  for(const [key,v] of Object.entries(params)){
   body.delete(key)
   for(const val of [v].flat())body.append(key,val)
  }
  const post=method==='POST'
  return worker.fetch(new Request('http://localhost/rest/'+action+'.view'+(post?'':'?'+body),{method,body:post?body:undefined}),env)
 }
 return {env,calls,request,api:async(...args)=>(await (await request(...args)).json())['subsonic-response'],restart(){env.collections.close();env.collections=db()}}
}
test('authenticated searches reach the selected catalogs without exposing sync requests or credentials',async t=>{
 const {api,calls}=setup(t)
 assert.equal((await api('search3',{query:'春日',p:'bad'})).error.code,40)
 for(const query of ['','""','*','本地 春日','https://example.org/secret','token=private','/Users/private/music'])await api('search3',{query})
 await api('search3',{query:'春日',musicFolderId:77})
 await api('search3',{query:'春日',scope:'local'})
 assert.equal(calls.length,0)
 const mixed=await api('search3',{query:'春日'})
 assert.equal(mixed.searchResult3.song.length,2)
 assert.deepEqual(calls[0],{query:'春日',sources:['kw','tx','kg']})
 const tx=(await api('search2',{query:'QQ音乐 春日'},'POST')).searchResult2.song
 assert.equal(tx.length,1)
 assert.match(tx[0].title,/QQ音乐.*仅记录/)
 assert.deepEqual(calls[1],{query:'春日',sources:['tx']})
 const legacy=(await api('search',{any:'酷我 春日'})).searchResult
 assert.equal(legacy.totalHits,1)
 assert.match(legacy.match[0].title,/酷我/)
})
test('online results page correctly, remain addressable and only explicitly saved records persist',async t=>{
 const {api,restart}=setup(t)
 const query='春日'
 const count=async()=> (await api('getScanStatus')).scanStatus.count
 const before=await count()
 const first=(await api('search3',{query,songCount:1})).searchResult3.song[0]
 const next=(await api('search3',{query,songOffset:1,songCount:1})).searchResult3.song[0]
 assert(first&&next)
 assert.notEqual(first.id,next.id)
 assert.equal(await count(),before)
 assert.equal((await api('getSong',{id:first.id})).song.id,first.id)
 assert((await api('getAlbum',{id:first.albumId})).album.song.some(x=>x.id===first.id))
 assert.equal((await api('stream',{id:first.id})).error.code,70)
 assert.equal((await api('createPlaylist',{name:'test',songId:[first.id,'bad']})).status,'failed')
 assert.equal(await count(),before)
 const list=(await api('createPlaylist',{name:'test',songId:first.id},'POST')).playlist
 assert.equal(list.entry[0].id,first.id)
 assert.equal(await count(),before+1)
 assert.equal((await api('star',{id:next.id},'POST')).status,'ok')
 restart()
 assert.equal((await api('getStarred2')).starred2.song[0].id,next.id)
 assert.equal((await api('getPlaylist',{id:list.id})).playlist.entry[0].id,first.id)
 assert.equal((await api('search3',{query})).searchResult3.song.length,2)
 assert.equal(await count(),before+2)
})
test('a unique matching authorized file enables an online result, no third party audio is requested',async t=>{
 const {api,env,request}=setup(t)
 const sample={...track,id:'local-file',year:2025,suffix:'mp3',contentType:'audio/mpeg',albumId:'local-a',artistId:'local-r',size:4}
 env.localLibrary={tracks:()=>[sample],stream:async(req,id)=>id===sample.id?new Response('test'):null}
 const row=(await api('search3',{query:'酷我 春日'})).searchResult3.song[0]
 assert(row&&!row.title.includes('仅记录'))
 assert.equal(await (await request('stream',{id:row.id})).text(),'test')
 assert.equal(await (await request('download',{id:row.id})).text(),'test')
 env.providerSearch=async()=>{throw Error('offline')}
 assert.equal((await api('search3',{query:'春日'})).searchResult3.song[0].id,sample.id)
})
test('daily playlist is read-only, survives restarts, and excludes unavailable music',async t=>{
 const {api,restart,env}=setup(t)
 env.collections.importLists([{name:'user',tracks:[track]}])
 const rec=(await api('getPlaylists')).playlists.playlist.find(x=>x.name==='每日推荐')
 assert(rec&&rec.songCount>0)
 const ids=async()=>(await api('getPlaylist',{id:rec.id})).playlist.entry.map(s=>s.id)
 const a=await ids()
 assert(a.every(id=>!id.startsWith('lx-')))
 assert.equal((await api('deletePlaylist',{id:rec.id})).status,'failed')
 restart()
 assert.deepEqual(await ids(),a)
 assert.equal((await api('getPlaylists')).playlists.playlist.length,2)
})
test('radio management stores only user-entered station metadata, not fetched media',async t=>{
 const {api,restart}=setup(t)
 const list=async()=>(await api('getInternetRadioStations')).internetRadioStations.internetRadioStation
 assert.deepEqual(await list(),[])
 assert.equal((await api('createInternetRadioStation',{name:'X',streamUrl:'file:///a'})).status,'failed')
 assert.equal((await api('createInternetRadioStation',{name:'X',streamUrl:'https://example.invalid/radio'},'POST')).status,'ok')
 restart()
 const {id}=(await list())[0]
 assert.equal((await api('updateInternetRadioStation',{id,name:'Y',streamUrl:'https://example.invalid/radio'})).status,'ok')
 assert.equal((await list())[0].name,'Y')
 assert.equal((await api('deleteInternetRadioStation',{id})).status,'ok')
 assert.deepEqual(await list(),[])
})
test('an online result saved to a playlist is visible on the next incremental sync',async t=>{
 const {api}=setup(t)
 const match=(await api('search3',{query:'春日'})).searchResult3.song[0]
 assert.equal((await api('star',{id:match.id})).status,'ok')
 const first=(await api('search3',{query:'',songCount:1})).searchResult3.song[0]
 assert.equal(first.id,match.id)
 assert.ok(Date.parse(first.created)>0)
})
test('recent playback from an unsaved online match is attributed to the playable local file',async t=>{
 const {api,env}=setup(t)
 const sample={...track,id:'local-file',suffix:'mp3',albumId:'local-a',artistId:'local-r'}
 env.localLibrary={tracks:()=>[sample]}
 const id=(await api('search3',{query:'酷我 春日'})).searchResult3.song[0].id
 const n=(await api('getScanStatus')).scanStatus.count
 assert.equal((await api('scrobble',{id,submission:'false'})).status,'ok')
 assert.equal((await api('getNowPlaying')).nowPlaying.entry[0]?.id,sample.id)
 assert.equal((await api('scrobble',{id})).status,'ok')
 assert.equal((await api('getSong',{id:sample.id})).song.playCount,1)
 assert.equal((await api('getScanStatus')).scanStatus.count,n)
})
