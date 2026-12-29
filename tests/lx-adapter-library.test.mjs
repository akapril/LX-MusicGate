import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {connectedLibrary} from '../src/library/connected-library.mjs'
import {createLXAdapter} from '../src/lx/lx-adapter.mjs'
import {authorizedService} from '../src/library/authorized-service.mjs'
const item={title:'静音测试',artist:'测试',source:'kw',sourceId:'2468',duration:1}
const account={root:'https://music.example.org/folder/',username:'example',password:'fixture-only'}
const script=`lx.send('inited',{sources:{kw:{type:'music',actions:['musicUrl'],qualitys:['128k']}}})
lx.on('request',({action,info})=>{
 if(action!=='musicUrl'||info.musicInfo.meta.songId!=='2468')throw Error()
 return '${account.root}track.wav'
})`
function fixture(){
 const audio=Buffer.alloc(16044)
 audio.write('RIFF');audio.writeUInt32LE(audio.length-8,4);audio.write('WAVEfmt ',8)
 audio.writeUInt32LE(16,16);audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22)
 audio.writeUInt32LE(8000,24);audio.writeUInt32LE(16000,28);audio.writeUInt16LE(2,32)
 audio.writeUInt16LE(16,34);audio.write('data',36);audio.writeUInt32LE(audio.length-44,40)
 const responses=[]
 const open=async(url,{method,headers})=>{
  assert.equal(url,account.root+'track.wav')
  assert.equal(headers.Authorization,'Basic '+Buffer.from(account.username+':'+account.password).toString('base64'))
  responses.push(method)
  const range=headers.Range
  const [,start,end]=range?/^bytes=(\d+)-(\d+)$/.exec(range):['',0,audio.length-1]
  const bytes=audio.subarray(Number(start),Number(end)+1)
  return Object.assign(Readable.from(method==='HEAD'?[]:[bytes]),{statusCode:range?206:200,headers:{
   'content-length':String(bytes.length),'content-type':'audio/wav',
   ...(range?{'content-range':'bytes '+start+'-'+end+'/'+audio.length}:{})}})
 }
 let library=connectedLibrary(account,open),saved=null
 const options={getLibrary:()=>library,persist:value=>saved=value,remove:()=>saved=null,
  collections:{adapterTracks:()=>[item]},localLibrary:{tracks:()=>[]},publicTrack:()=>null}
 return {options,create:()=>createLXAdapter({...options,saved}),get saved(){return saved},audio,responses,
  switchAccount:value=>library=connectedLibrary(value,open)}
}

test('LX to v1 to authorized-service round trip keeps credentials isolated and respects WebDAV account changes',async()=>{
 const x=fixture()
 let adapter=x.create()
 const result=await adapter.manage({action:'connectAdapter',script})
 assert.equal(result.ok,true,result.message)
 assert.equal(result.adapter.count,1)
 for(const secret of [account.password,account.root,script])assert(!JSON.stringify(x.saved).includes(secret))
 const {token}=x.saved
 const service=authorizedService({persist(){},remove(){},open:async(url,{method,headers})=>{
  const response=await adapter.request(new Request(url,{method,headers}))
  return Object.assign(response.body?Readable.fromWeb(response.body):Readable.from([]),{
   statusCode:response.status,headers:Object.fromEntries(response.headers)})
 }})
 const connected=await service.manage('connectService',{root:'https://service.example.org',token})
 assert.equal(connected.service.count,1)
 const song=service.match(item)
 assert.equal(song.title,item.title)
 const play=()=>service.stream(new Request('https://fixture.invalid/',{headers:{Range:'bytes=0-43'}}),song.id)
 adapter=x.create()
 const r=await play()
 assert.equal(r.status,206)
 assert.deepEqual(Buffer.from(await r.arrayBuffer()),x.audio.subarray(0,44))
 const before=x.responses.length
 for(const next of [null,{...account,username:'another'}]){
  x.switchAccount(next)
  assert.equal(adapter.summary.count,0)
  assert.equal(adapter.tracks().length,0)
  assert.equal(adapter.match(item),undefined)
  assert.equal((await play()).status,502)
  assert.equal(x.responses.length,before)
 }
 x.switchAccount(account)
 assert.equal(adapter.tracks().length,1)
 assert.deepEqual(Buffer.from(await (await play()).arrayBuffer()),x.audio.subarray(0,44))
})
test('no stale conversion may restore a disconnected adapter',async()=>{
 const x=fixture(),adapter=x.create()
 const pending=adapter.manage({action:'connectAdapter',script})
 await adapter.manage({action:'disconnectAdapter'})
 assert.equal((await pending).ok,false)
 assert.equal(x.saved,null)
 assert.equal(adapter.summary,null)
 assert.equal((await adapter.manage({action:'adapterProgress',pending:'old'})).ok,false)
})
test('conflicting source IDs, missing playlists and invalid input do not publish an adapter',async()=>{
 const x=fixture()
 for(const rows of [[],[item,{...item,title:'另一版本'}]]){
  x.options.collections.adapterTracks=()=>rows
  const adapter=x.create()
  const result=await adapter.manage({action:'connectAdapter',script})
  assert.equal(result.ok,false)
  assert.equal(adapter.summary,null)
  assert.equal(x.saved,null)
 }
})
