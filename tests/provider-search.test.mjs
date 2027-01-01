import test from 'node:test'
import {routeSearch} from '../src/providers/search-routing.js'
import assert from 'node:assert/strict'
import {createProviderSearch} from '../src/providers/provider-search.mjs'

const kw={MUSICRID:'MUSIC_91',SONGNAME:'Auld&nbsp;Lang&nbsp;Syne',ARTIST:'Singer',DURATION:'142',ALBUM:'A &amp; B'}
const tx={songmid:'002AaB',songid:17,strMediaMid:'mX',songname:'友谊地久天长',singer:[{name:'甲'},{name:'乙'}],interval:141,albumname:'专辑'}
const kg={Audioid:42,MixSongID:'789',FileHash:'ab'.repeat(16),SongName:'<em>友谊</em>地久天长',SingerName:'丙',Duration:140,AlbumName:'录音'}
const respond=data=>new Response(JSON.stringify(data))
const kuwo=rows=>new Response(JSON.stringify({abslist:rows}).replaceAll('"',"'"))
const qq=rows=>respond({data:{song:{list:rows}}})
const kugou=rows=>respond({data:{lists:rows}})

test('all three searches use fixed HTTPS endpoints and interleave clean LX metadata with distinct identifiers',async()=>{
 const sent=[]
 const search=createProviderSearch({fetchImpl:async (url,opts)=>{
  const u=new URL(url)
  sent.push([u.protocol,u.host,u.pathname,opts.redirect,opts.credentials,u.searchParams.get('all')||u.searchParams.get('w')||u.searchParams.get('keyword')])
  if(u.hostname==='search.kuwo.cn')return kuwo([kw,kw,{...kw,MUSICRID:'MUSIC_92',SONGNAME:'I&apos;m &#x7532;'}])
  if(u.hostname==='c.y.qq.com')return qq([{...tx,extra:'must not be retained'}])
  if(u.hostname==='songsearch.kugou.com')return kugou([kg])
  throw Error('wrong host')
 }})
 const results=await search('  Auld   Lang Syne ')
 assert.deepEqual(sent,[
  ['https:','search.kuwo.cn','/r.s','error','omit','Auld Lang Syne'],
  ['https:','c.y.qq.com','/soso/fcgi-bin/client_search_cp','error','omit','Auld Lang Syne'],
  ['https:','songsearch.kugou.com','/song_search_v2','error','omit','Auld Lang Syne']
 ])
 assert.deepEqual(results,[
  {source:'kw',sourceId:'91',refs:{rid:'91'},title:'Auld Lang Syne',artist:'Singer',album:'A & B',duration:142},
  {source:'tx',sourceId:'002AaB',refs:{mid:'002AaB',numericId:'17',mediaMid:'mX'},title:'友谊地久天长',artist:'甲、乙',album:'专辑',duration:141},
  {source:'kg',sourceId:'42',refs:{hash:'AB'.repeat(16),albumAudioId:'789'},title:'友谊地久天长',artist:'丙',album:'录音',duration:140},
  {source:'kw',sourceId:'92',refs:{rid:'92'},title:"I'm 甲",artist:'Singer',album:'A & B',duration:142}
 ])
})
test('empty queries, URLs, paths, credentials, IDs and unknown sources never go on the wire',async()=>{
 let sent=0
 const search=createProviderSearch({fetchImpl:async()=>{sent++;return qq([tx])}})
 for(const input of [undefined,{},'', ' ', '""','*','**','https://example.com','example.net/file','www.example.com',
  'file:/abc','~/Music/test','C:\\Music\\clip.mp3','user@example.org','１２３４５６７８９０１２','api-key = fake','Authorization: test',
  'sensitive\nheader','Cookie: anything','Bearer xxxxx','token=fake','key%3Dvalue','xxx.mp3','lx-'+ 'a'.repeat(32),'x'.repeat(400)]){
  assert.deepEqual(await search(input),[],String(input))
 }
 assert.deepEqual(await search('hello',['__proto__','constructor','fake']),[])
 assert.equal(sent,0)
})
test('not executable, no redirects or excessive body, invalid rows skipped individually',async()=>{
 const bad=[
  ()=>new Response("{'abslist':(globalThis.injected=1,[])}"),
  ()=>new Response('{"abslist":[]}'+ ' '.repeat(600000)),
  ()=>new Response(JSON.stringify({abslist:[kw]}),{headers:{'Content-Length':'600000'}}),
  ()=>new Response(JSON.stringify({abslist:[kw]})+' '.repeat(600000)),
  ()=>new Response(JSON.stringify({abslist:[kw]}),{status:302,headers:{Location:'https://example.com'}}),
  ()=>new Response('<html>error</html>')
 ]
 for(const fetchImpl of bad)assert.deepEqual(await createProviderSearch({fetchImpl})('大家',['kw']),[])
 assert.equal(globalThis.injected,undefined)
 const search=createProviderSearch({fetchImpl:()=>kuwo([null,{}, {...kw,MUSICRID:'x'}, {...kw,ARTIST:'https://example.net'},
  {...kw,SONGNAME:'<script>bad</script>'}, {...kw,DURATION:'-1'}, kw])})
 assert.deepEqual((await search('歌曲',['kw'])).map(x=>x.sourceId),['91'])
})
test('coalesces requests, caps each result set at 20, caches by source and isolates callers',async()=>{
 let count=0
 const search=createProviderSearch({fetchImpl:async url=>{
  count++
  if(new URL(url).host==='c.y.qq.com')return qq([tx])
  return kuwo(Array.from({length:30},(_,i)=>({...kw,MUSICRID:'MUSIC_'+(i+1),SONGNAME:'Track '+i})))
 }})
 const [a,b]=await Promise.all([search('标题',['kw','kw']),search('标题',['kw'])])
 assert.equal(a.length,20)
 assert.equal(b.length,20)
 a[0].refs.rid='changed'
 assert.equal(b[0].refs.rid,'1')
 const c=await search('标题',['tx','kw'])
 assert.equal(count,2)
 assert.equal(c.length,21)
 assert.equal(c[0].source,'tx')
 assert.equal(c[1].refs.rid,'1')
})
test('failed or stalled provider does not lose the other results',async()=>{
 const search=createProviderSearch({timeoutMs:30,fetchImpl:async url=>{
  if(new URL(url).host==='search.kuwo.cn')return new Promise(()=>{})
  if(new URL(url).host==='songsearch.kugou.com')throw Error('offline')
  return qq([tx])
 }})
 assert.deepEqual((await search('友谊')).map(x=>x.source),['tx'])
})
test('concurrent unique searches have bounded upstream concurrency',async()=>{
 let count=0
 const search=createProviderSearch({timeoutMs:15,fetchImpl:async()=>{count++;return new Promise(()=>{})}})
 await Promise.all(Array.from({length:80},(_,i)=>search('测试'+i)))
 assert(count>0&&count<=12)
})
test('metadata-only requests reject unexpected content types and malformed identifiers',async()=>{
 const body=JSON.stringify({abslist:[kw]})
 const search=createProviderSearch({fetchImpl:()=>new Response(body,{headers:{'Content-Type':'application/octet-stream'}})})
 assert.deepEqual(await search('test',['kw']),[])
 const bad=createProviderSearch({fetchImpl:()=>kugou([{...kg,Audioid:['345']},{...kg,FileHash:[kg.FileHash]}])})
 assert.deepEqual(await bad('test',['kg']),[])
})

test('Kuwo decodes escaped ampersands in single-quoted and standard JSON metadata',async()=>{
 const raw=String.raw`{'abslist':[{'MUSICRID':'MUSIC_91','SONGNAME':'A\u0026B','ARTIST':'韩红\&陈奕迅','ALBUM':'C\\u0026amp;D','DURATION':'142'}]}`
 const quadRaw=String.raw`{'abslist':[{'MUSICRID':'MUSIC_92','SONGNAME':'A\\\\u0026B','ARTIST':'张靓颖\\\\u0026李荣浩','ALBUM':'C\\\\&D','DURATION':'142'}]}`
 const row={...kw,SONGNAME:'A\\u0026B',ARTIST:'韩红\\&陈奕迅',ALBUM:'C\\&amp;D'}
 for(const fetchImpl of [()=>new Response(raw),()=>new Response(quadRaw),()=>kuwo([row]),()=>respond({abslist:[row]})]){
  const search=createProviderSearch({fetchImpl})
  const results=await search('韩红',['kw'])
  assert.deepEqual(results.map(r=>[r.title,r.artist,r.album]),fetchImpl.toString().includes('quadRaw')?[['A&B','张靓颖&李荣浩','C&D']]:[['A&B','韩红&陈奕迅','C&D']])
 }
})

test('explicit NetEase and Migu prefixes use anonymous bounded searches',async()=>{
 const search=createProviderSearch({fetchImpl:async(url,opts)=>{
  const u=new URL(url)
  if(u.hostname==='music.163.com'){
   assert.equal(opts.headers.Referer,'https://music.163.com/')
   assert.equal(u.searchParams.get('s'),'歌曲')
   return respond({result:{songs:[{id:42,name:'歌曲',artists:[{name:'甲'}],album:{name:'专辑'},duration:182000}]}})
  }
  assert.equal(u.hostname,'pd.musicapp.migu.cn')
  assert.equal(u.searchParams.get('text'),'歌曲')
  return respond({songResultData:{result:[{copyrightId:'A01',contentId:'123',name:'歌曲',singers:[{name:'乙'}],duration:182}]}})
 }})
 for(const prefix of ['网易','网易音乐','网易云','wy','咪咕','咪咕音乐','mg']){
  const scope=await routeSearch('search3',new URLSearchParams({query:prefix+'：歌曲'}),search,'GET')
  const wy=!['咪咕','咪咕音乐','mg'].includes(prefix)
  assert.equal(scope.selected,wy?'wy':'mg')
  assert.equal(scope.rows[0].duration,182)
  assert.deepEqual(scope.rows[0].refs,wy?{wyId:'42'}:{copyrightId:'A01',contentId:'123'})
 }
 const stalled=createProviderSearch({fetchImpl:()=>new Promise(()=>{}),timeoutMs:10})
 assert.deepEqual(await stalled('歌曲',['wy','mg']),[])
})

test('Migu estimates duration from CBR mp3 rateFormats when duration is omitted',async()=>{
 const search=createProviderSearch({fetchImpl:async()=>respond({songResultData:{result:[{
  copyrightId:'69910406417',contentId:'600908000006799484',name:'十年',singers:[{name:'陈奕迅'}],
  newRateFormats:[{formatType:'PQ',fileType:'mp3',size:'3287878'},{formatType:'HQ',fileType:'mp3',size:'8219378'}]
 }]}})})
 const [row]=await search('十年',['mg'])
 assert.equal(row.duration,205)
})

test('background searches preserve platform IDs, yield between providers and report outages',async()=>{
 const calls=[]
 const search=createProviderSearch({fetchImpl:async url=>{
  calls.push(new URL(url).hostname)
  if(url.includes('kuwo'))return kuwo([kw])
  if(url.includes('qq.com'))return qq([{...tx,songname:'Auld Lang Syne',singer:[{name:'Singer'}]}])
  throw Error('offline')
 }})
 const rows=await search('same',['kw','tx'],{background:true,allowed:()=>calls.length===0})
 assert.deepEqual(calls,['search.kuwo.cn'])
 assert.equal(rows.length,1)
 assert.deepEqual((await search('same',['kw','tx'],{background:true})).map(t=>t.source),['kw','tx'])
 await assert.rejects(search('other',['kg'],{background:true}),/unavailable/)
 assert.deepEqual(await search('other',['kg']),[])
})
