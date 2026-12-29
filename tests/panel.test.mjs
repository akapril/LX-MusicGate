import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,statSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {Readable} from 'node:stream'
import {collection} from '../src/library/collection.mjs'
import {createPanel} from '../src/settings/panel.mjs'
import {loadWorker} from '../scripts/load-worker.mjs'
import {createLXExtras} from '../src/lx/lx-extras.mjs'
import cloud from '../src/cloud/cloud-entry.js'
const privateOrigin='https://example-node.example-tailnet.ts.net:10443'
const cloudOrigin='https://lx-settings-example.test.workers.dev'
const pass='fixture-only'
const key='ac'.repeat(32)
const register='lx.send("inited",{sources:{kw:{type:"music",actions:["musicUrl"],qualitys:["128k","flac"]}}});'
const custom={mode:'lx',providers:['kw'],script:register+'lx.on("request",()=> "https://upload.wikimedia.org/wikipedia/commons/e/e3/Auld_Lang_Syne.ogg")'}
const row={title:'Auld Lang Syne',artist:'Frank C. Stanley',duration:140,source:'kw',sourceId:'325730424'}
function panelFixture(t){
 const path=mkdtempSync(join(tmpdir(),'lx-panel-test-'))
 t.after(()=>rmSync(path,{recursive:true,force:true}))
 const dataDir=pathToFileURL(path+'/')
 writeFileSync(new URL('panel-origin',dataDir),cloudOrigin)
 writeFileSync(new URL('panel-key',dataDir),key)
 const audio=Buffer.alloc(4096)
 audio.write('OggS')
 const segment=()=>new Response(audio,{status:206,headers:{'content-range':'bytes 0-4095/1943425'}})
 const options={dataDir,pass,localLibrary:{tracks:()=>[{...row,id:'local-demo'}],stream:segment},
 publicTrack:id=>id==='live-1910'?{id,suffix:'ogg'}:undefined,
 streamPublic:segment}
 const panel=createPanel(options)
 const send=async(action,fields={},origin=privateOrigin,target=panel)=>{
  const r=await target.handle(new Request(privateOrigin+'/api/sources',{method:'POST',headers:{'Content-Type':'application/json',origin},
    body:JSON.stringify({action,u:'lx',p:pass,...fields})}))
  return {status:r.status,body:await r.json(),headers:r.headers}
 }
 return {panel,send,options,file:new URL('source-settings.json',dataDir)}
}

test('settings require a matching account, even when two accounts share a password',async t=>{
 const {send,panel}=panelFixture(t)
 panel.users.guest=pass
 for(const u of [undefined,null,'','unknown','constructor',['lx']]){
  assert.equal((await send('read',{u})).status,401)
 }
 assert.equal((await send('read',{u:undefined,p:undefined,password:pass})).status,401)
 assert.equal((await send('read')).body.admin,true)
 const guest=await send('read',{u:'guest'})
 assert.equal(guest.status,200)
 assert.equal(guest.body.admin,false)
 for(const action of ['listUsers','addUser','deleteUser','resetUserPassword','setDisplaySettings']){
  assert.equal((await send(action,{u:'guest',username:'lx'})).status,403)
 }
})

test('a guest gets only personal settings, even with a configured primary script',async t=>{
 const {send,panel}=panelFixture(t)
 assert.equal((await send('save',{config:custom})).status,200)
 panel.users.guest='guest-key'
 const admin=(await send('read')).body
 assert.equal(admin.config.script,custom.script)
 const guest=await send('read',{u:'guest',p:'guest-key',admin:true})
 assert.equal(guest.status,200)
 assert.deepEqual(guest.body,{ok:true,user:'guest',admin:false,display:admin.display,scripts:[]})
})

test('diagnostics, probes and script listings require the primary account',async t=>{
 const {send,panel}=panelFixture(t)
 panel.users.guest='guest-key'
 for(const action of ['diagnostics','probeTrack','listScripts','poolStatus','resetCircuit','clearCache','inspect']){
  assert.equal((await send(action,{u:'guest',p:'guest-key'})).status,403,action)
 }
 assert.equal((await send('diagnostics')).status,200)
})

test('cloud signed page can read the paired Mac only when token and origin agree',async t=>{
 const {send}=panelFixture(t)
 const env={PRIVATE_ORIGIN:privateOrigin,PANEL_KEY:key,AUTH_HASH:createHash('sha256').update('lx:'+pass).digest('hex')}
 const page=await cloud.fetch(new Request(cloudOrigin,{headers:{Authorization:'Basic '+Buffer.from('lx:'+pass).toString('base64')}}),env)
 const html=await page.text()
 const pair=JSON.parse(html.match(/window.SETTINGS_AUTH=(\{[^<]+?\});/)[1])
 const read=await send('read',pair,cloudOrigin)
 assert.equal(read.status,200)
 assert.equal(read.body.admin,true)
 assert.equal(read.headers.get('Access-Control-Allow-Origin'),cloudOrigin)
 assert.equal((await send('read',{},cloudOrigin)).status,401)
 assert.equal((await send('read',pair)).status,401)
 assert.equal((await send('read',pair,'null')).status,403)
 assert.equal((await send('read',pair,cloudOrigin+'.invalid')).status,403)
})
test('a paired guest session cannot act as the primary account',async t=>{
 const {panel,send}=panelFixture(t)
 panel.users.guest='guest-key'
 const hash=value=>createHash('sha256').update(value).digest('hex')
 const env={PRIVATE_ORIGIN:privateOrigin,PANEL_KEY:key,AUTH_HASH:hash('lx:'+pass),AUTH_HASHES:hash('guest:guest-key')+','+hash('lx:other')}
 const pageFor=credentials=>cloud.fetch(new Request(cloudOrigin,{headers:{Authorization:'Basic '+Buffer.from(credentials).toString('base64')}}),env)
 assert.equal((await pageFor('lx:other')).status,401)
 const html=await (await pageFor('guest:guest-key')).text()
 const pair=JSON.parse(html.match(/window.SETTINGS_AUTH=(\{[^<]+?\});/)[1])
 assert.equal((await send('read',pair,cloudOrigin)).body.admin,false)
 assert.equal((await send('diagnostics',pair,cloudOrigin)).status,403)
 assert.equal((await send('listUsers',pair,cloudOrigin)).status,403)
 assert.equal((await send('read',{...pair,u:'lx'},cloudOrigin)).status,401)
})
test('playlist imports use the signed-in account’s collection',async t=>{
 const {send,options}=panelFixture(t)
 const main=collection(':memory:',{username:'lx'}),guest=collection(':memory:',{username:'guest'})
 t.after(()=>{main.close();guest.close()})
 const playlist={id:1,name:'Guest list',trackCount:1,tracks:[{id:1,name:'Demo',ar:[{name:'Artist'}],dt:180000}]}
 const panel=createPanel({...options,collections:main,collectionsFor:u=>u==='guest'?guest:main,
  open:async()=>Object.assign(Readable.from([JSON.stringify({code:200,playlist})]),{statusCode:200}),
  fallbackSearch:async()=>[{source:'kw',sourceId:'1',title:'Demo',artist:'Artist',duration:180,refs:{rid:'1'}}]})
 panel.users.guest='guest-key'
 const result=await send('importNeteasePlaylist',{u:'guest',p:'guest-key',input:'1'},privateOrigin,panel)
 assert.equal(result.status,200,result.body.message)
 assert.equal(guest.playlistCount(),1)
 assert.equal(main.playlistCount(),0)
})
test('artist searches and lyric lookups use the caller’s collection',async t=>{
 const {options,file}=panelFixture(t)
 writeFileSync(file,JSON.stringify(custom))
 writeFileSync(new URL('lx-stream.json',options.dataDir),'true')
 const events=[]
 const make=username=>({
  registerTracks:()=>events.push([username,'artist']),
  adapterTracks:()=>{events.push([username,'lyrics']);return []},
  handle:()=>null
 })
 const collections=make('lx'),guest=make('guest')
 const collectionsFor=u=>u==='guest'?guest:collections
 const panel=createPanel({...options,collections,collectionsFor,fallbackSearch:async q=>q==='Artist'?[row]:[]})
 panel.lxCharts=async()=>[]
 const {default:worker}=await loadWorker()
 const env={users:{guest:'guest-key'},panel,collections,collectionsFor}
 for(const action of ['getTopSongs','getLyrics']){
  const url='http://localhost/rest/'+action+'?u=guest&p=guest-key&f=json&artist=Artist&title=Unknown'
  await worker.fetch(new Request(url),env)
 }
 assert.deepEqual(events,[['guest','artist'],['guest','lyrics']])
})
test('a missing guest collection never falls back to the primary library',async t=>{
 const {default:worker}=await loadWorker()
 const main=collection(':memory:',{username:'lx'})
 t.after(()=>main.close())
 main.handle('createPlaylist',new URLSearchParams({name:'Personal'}),[],'POST')
 assert.equal(main.playlistCount(),1)
 const env={users:{guest:'guest-key'},collections:main,collectionsFor:()=>null}
 const req=new Request('http://localhost/rest/getPlaylists?u=guest&p=guest-key&f=json')
 const data=await (await worker.fetch(req,env)).json()
 assert.deepEqual(data['subsonic-response'].playlists.playlist,[])
})
test('imported covers and lyric results are scoped to the local account',async()=>{
 const response=(body,type)=>Object.assign(Readable.from([Buffer.from(body)]),{statusCode:200,headers:{'content-type':type}})
 const extras=createLXExtras({
  open:async url=>response(JSON.stringify({data:{lrclist:[{time:0,lineLyric:new URL(url).searchParams.get('musicId')}]}}),'application/json'),
  follow:async url=>({res:response(new URL(url).pathname,'image/png')})
 })
 for(const u of ['lx','guest'])extras.primeCover(row,'https://example.org/'+u,u)
 for(const u of ['lx','guest','lx']){
  assert.equal(await (await extras.getCover(row,u)).text(),'/'+u)
  const song={...row,refs:{rid:u==='lx'?'100':'200'}}
  const result=await extras.getLyrics('getLyrics',song,u)
  assert.equal(result.lyrics.value,'[00:00.00]'+song.refs.rid)
 }
})
test('test does not save, configured LX choices are restricted, persisted and cleared on switching modes',async t=>{
 const {panel,send,options,file}=panelFixture(t)
 assert.equal((await send('test',{config:custom})).status,200)
 assert.equal((await send('read')).body.config.mode,'library')
 assert.equal((await send('save',{config:custom})).status,200)
 assert.equal(statSync(file).mode&0o777,0o600)
 assert.deepEqual(JSON.parse(readFileSync(file)),{...custom,profile:(await send('read')).body.profile})
 assert.equal(await panel.choose(row,'local-demo'),'live-1910')
 assert.equal(await panel.choose({...row,title:'Unrelated title'},'local-demo'),null)
 assert.equal(await createPanel(options).choose(row,null),'live-1910')
 const query=panel.search((q,sources)=>sources)
 assert.deepEqual(query('music',['kw','kg','tx']),['kw'])
 for(const script of ['while(true){}','lx.request("https://example.invalid")','lx.on("request",()=>"https://example.invalid")']){
  assert.equal((await send('save',{config:{...custom,script}})).status,400)
  assert.deepEqual((await send('read')).body.config,custom)
  assert.deepEqual(JSON.parse(readFileSync(file)),{...custom,profile:(await send('read')).body.profile})
 }
 const local={mode:'library',providers:[],script:''}
 assert.equal((await send('save',{config:local})).status,200)
 assert.deepEqual(query('music',['kw','kg','tx']),[])
 assert.equal(await panel.choose(row,'local-demo'),'local-demo')
 assert.equal(panel.binding(),null)
})
test('public recording without local duplicate is usable, failed media checks report failure',async t=>{
 const {send,options,panel}=panelFixture(t)
 const config={mode:'public',script:'',providers:['kw','tx']}
 await send('save',{config})
 assert.equal(panel.binding()(row,null).suffix,'ogg')
 assert.equal(await panel.choose(row,null),'live-1910')
 assert.equal(await panel.choose({...row,artist:'another singer'},null),null)
 assert.equal((await send('test',{config},privateOrigin,createPanel({...options,streamPublic:()=>new Response('bad')}))).status,502)
})
test('external scripts are imported, not hard-coded, and neither save nor inspect require a particular song',async t=>{
 const {send,options}=panelFixture(t)
 const script='/** @name My Source */\n'+register+'lx.on("request",async()=>{throw Error("no recording")})'
 const url='https://music.example.org/api/source?v=22'
 const panel=createPanel({...options,importer:async input=>{assert.equal(input,url);return script}})
 const api=(name,data)=>send(name,data,privateOrigin,panel)
 const result=await api('import',{url})
 assert.equal(result.status,200)
 assert.equal(result.body.script,script)
 assert.deepEqual(result.body.profile.sources.kw,['128k','flac'])
 assert.equal(result.body.profile.name,'My Source')
 assert.equal((await api('inspect',{script})).status,200)
 assert.equal((await api('test',{config:{...custom,script}})).status,200)
 assert.equal((await api('save',{config:{...custom,script}})).status,200)
 assert.equal(await panel.choose(row,'local-demo'),null)
 assert.equal(await panel.choose({...row,source:'tx'},'local-demo'),'local-demo')
 assert.equal((await api('read')).body.config.script,script)
})
test('playback hands actual track IDs, quality and local catalog requests to the guest',async t=>{
 const {send,panel}=panelFixture(t)
 const script=register+`lx.on('request',async ({source,action,info})=>{
   if(source!=='kw'||action!=='musicUrl'||info.musicInfo.meta.songId!=='a21'||info.type!=='flac')throw 1
   return new Promise((resolve,reject)=>lx.request('https://library.invalid/tracks/'+info.musicInfo.localId,{method:'GET'},
    (err,resp)=>err?reject(err):resolve(resp.body.url)))
 })`
 assert.equal((await send('save',{config:{...custom,script,quality:'flac'}})).status,200)
 const song={...row,title:'Different',sourceId:'a21'}
 assert.equal(await panel.choose(song,'local-demo'),'local-demo')
 assert.equal(await panel.choose(row,'local-demo'),null)
 assert.equal((await send('save',{config:{...custom,script,quality:'128k'}})).status,200)
 assert.equal(await panel.choose(song,'local-demo'),null)
})

test('legacy LX settings migrate on edit and preserve ordering, activation and source privacy',async t=>{
 const {send,options,file}=panelFixture(t)
 writeFileSync(file,JSON.stringify(custom))
 const panel=createPanel(options)
 const api=async(action,fields={})=>(await send(action,fields,privateOrigin,panel)).body
 assert.equal((await api('read')).config.script,custom.script)
 const initial=await api('listScripts')
 assert.equal(initial.scripts.length,1)
 assert.ok(!('script' in initial.scripts[0]))
 const script='/* backup */'+custom.script
 const added=await api('addScript',{script})
 const id=added.scripts[1].id
 assert.equal((await api('moveScript',{id,direction:'up'})).config.script,script)
 assert.equal((await api('toggleScript',{id,enabled:false})).config.script,custom.script)
 assert.equal((await api('save',{config:custom})).scripts.length,2)
 const saved=JSON.parse(readFileSync(file))
 assert.equal(saved.script,custom.script)
 assert.equal(saved.scripts[0].enabled,false)
 assert.equal((await api('deleteScript',{id})).scripts.length,1)
 for(const url of ['http://127.0.0.1','http://100.64.0.1','https://a.ts.net','http://[::1]','file:///etc/passwd'])
  assert.equal((await api('addScript',{url})).ok,false)
})

test('diagnostic actions require authentication and share the stream state',async t=>{
 const {send}=panelFixture(t)
 for(const action of ['diagnostics','resetCircuit','clearCache','probeTrack']){
  const invalid=await send(action,{p:'invalid'})
  assert.equal(invalid.status,401)
 }
 const probe=await send('probeTrack',{query:''})
 assert.equal(probe.body.ok,false)
 assert.equal(probe.body.matchedCount,0)
 assert.equal((await send('diagnostics')).body.logs[0].mode,'probe')
 assert.deepEqual((await send('clearCache')).body.cache,{cache:0,failCache:0})
 assert.deepEqual((await send('resetCircuit')).body.circuit,[])
})

test('admin manages live accounts and persists private display preferences',async t=>{
 const {panel,send,options}=panelFixture(t)
 const username='member-1',newPassword='user-first',next='user-second'
 const manage=async(action,fields={},status=200)=>{
  const result=await send(action,fields)
  assert.equal(result.status,status)
  for(const value of [pass,newPassword,next])assert.equal(JSON.stringify(result.body).includes(value),false)
  return result.body
 }
 for(const action of ['addUser','deleteUser','resetUserPassword'])await manage(action,{username:'lx',newPassword},400)
 await manage('addUser',{username:'../member',newPassword},400)
 await manage('addUser',{username,newPassword:'short'},400)
 await manage('addUser',{username,newPassword})
 assert.equal(panel.users[username],newPassword)
 assert.equal((await send('read',{u:username,p:newPassword})).status,200)
 assert.equal((await send('read',{u:username,p:pass})).status,401)
 assert.equal((await send('read',{u:'lx',p:newPassword})).status,401)
 await manage('listUsers',{u:username,p:newPassword},403)
 for(const action of ['refreshPool','clearCache','resetCircuit','save','addScript'])await manage(action,{u:username,p:newPassword},403)
 assert.deepEqual((await manage('listUsers')).users.find(u=>u.username===username),{username,primary:false,playlists:0})
 await manage('resetUserPassword',{username,newPassword:next})
 assert.equal(panel.users[username],next)
 assert.equal((await send('read',{u:username,p:newPassword})).status,401)
 assert.equal((await send('read',{u:username,p:next})).status,200)
 const display={includeChartsInPlaylists:false,titleSuffix:true,enabledCharts:[]}
 await manage('setDisplaySettings',{display})
 for(const file of ['display-settings.json','users.json'])assert.equal(statSync(new URL(file,options.dataDir)).mode&0o777,0o600)
 const reopened=createPanel(options)
 assert.equal(reopened.users[username],next)
 assert.deepEqual(reopened.display,display)
 await manage('deleteUser',{username})
 assert.equal(Object.hasOwn(panel.users,username),false)
 assert.equal((await send('read',{u:username,p:next})).status,401)
 assert.equal(createPanel(options).users[username],undefined)
})

test('panel saves safe provider IDs and rejects reserved or excessive keys',async t=>{
 const {send}=panelFixture(t)
 const save=providers=>send('save',{config:{mode:'library',script:'',providers}})
 const providers=['kw','tx','kg','wy','mg','custom_src']
 assert.equal((await save([...providers,'wy'])).status,200)
 assert.deepEqual((await send('read')).body.config.providers,providers)
 for(const key of ['__proto__','constructor','prototype','bad.key','a'.repeat(17)])assert.equal((await save([key])).status,400)
 assert.equal((await save(Array.from({length:17},(_,i)=>'p'+i))).status,400)
})
