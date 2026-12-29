import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {createLXCharts} from './lx-charts.mjs'
import {collection} from './collection.mjs'

const jsonRes=data=>Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]),{statusCode:200,headers:{'content-type':'application/json'}})

test('createLXCharts parses Kuwo and QQ toplists, primes covers and caches results',async()=>{
 let calls=0
 const primed=[]
 const charts=createLXCharts({
  limit:5,
  primeCover:(row,url)=>primed.push([row.source,row.sourceId,url]),
  open:async url=>{
   calls++
   if(url.includes('kbangserver.kuwo.cn')){
    return jsonRes({
     name:'酷我热歌榜',pub:'2026-12-28',
     v9_pic2:'http://img4.kuwo.cn/star/albumcover/120/s4s55/27/1.jpg',
     musiclist:[{id:'1001',name:'测试热歌',artist:'歌手A',album:'专辑A',duration:'44',song_duration:'215'}]
    })
   }
   return jsonRes({
    date:'2026-12-28',
    topinfo:{pic_v12:'http://y.gtimg.cn/music/photo_new/T003R300x300M000abc.jpg'},
    songlist:[{data:{songmid:'001ABC',songid:99,strMediaMid:'001ABC',songname:'QQ热歌',albumname:'QQ专辑',albummid:'004HaG7p4ZkhXA',interval:240,singer:[{name:'歌手B'}]}}]
   })
  }
 })
 const list=await charts.listCharts()
 assert.equal(list.length,8)
 const firstCalls=calls
 assert.equal((await charts.listCharts()).length,8)
 assert.equal(calls,firstCalls)
 const kwHot=list.find(c=>c.id==='chart-kw-hot')
 assert.equal(kwHot.coverUrl,'https://img4.kuwo.cn/star/albumcover/300/s4s55/27/1.jpg')
 assert.equal(kwHot.tracks[0].duration,215)
 assert.equal(primed.length,2)
 assert.match(primed[0][2],/T002R300x300M000004HaG7p4ZkhXA\.jpg/)
 const refreshed=await charts.refreshAll()
 assert.equal(refreshed.length,8)
 assert(calls>firstCalls)
 assert(charts.lastRefreshedAt)
 const before=calls
 assert.deepEqual((await charts.listCharts({force:true,enabledCharts:['chart-kw-hot']})).map(c=>c.id),['chart-kw-hot'])
 assert.equal(calls,before+1)
})

test('collection exposes read-only chart playlists with coverArt and resolves album/playlist covers',t=>{
 const db=collection(':memory:',{recommendations:false})
 t.after(()=>db.close())
 const chart={
  id:'chart-kw-hot',name:'酷我热歌榜',comment:'自动榜单',updated:'2026-12-28T00:00:00.000Z',
  tracks:[{id:'lx-test-1',source:'kw',sourceId:'1001',title:'测试热歌',artist:'歌手A',album:'专辑A',duration:215,refs:{rid:'1001'}}]
 }
 db.registerTracks(chart.tracks)
 const binding=row=>({duration:row.duration,pending:true,onlinePlayable:true,coverArt:row.id,suffix:'mp3',contentType:'audio/mpeg'})
 const lists=db.handle('getPlaylists',new URLSearchParams(),[],'GET',null,binding,[chart])
 assert.equal(lists.playlists.playlist.some(p=>p.id==='auto-daily'),false)
 const hit=lists.playlists.playlist.find(p=>p.id==='chart-kw-hot')
 assert(hit)
 assert.equal(hit.coverArt,'chart-kw-hot')
 assert.equal(hit.duration,215)

 const detail=db.handle('getPlaylist',new URLSearchParams({id:'chart-kw-hot'}),[],'GET',null,binding,[chart])
 assert.equal(detail.playlist.entry.length,1)
 assert.equal(detail.playlist.entry[0].coverArt,'lx-test-1')

 const blocked=db.handle('deletePlaylist',new URLSearchParams({id:'chart-kw-hot'}),[],'POST',null,binding,[chart])
 assert.equal(blocked.error.code,50)

 const created=db.handle('createPlaylist',new URLSearchParams({name:'我的歌单',songId:'lx-test-1'}),[],'POST',null,binding,[chart])
 const display={includeChartsInPlaylists:false,titleSuffix:true,enabledCharts:[chart.id]}
 const request=(action,params={})=>db.handle(action,new URLSearchParams(params),[],'GET',null,binding,[chart],display)
 assert.deepEqual(request('getPlaylists').playlists.playlist.map(p=>p.id),[created.playlist.id])
 assert.match(request('getPlaylist',{id:chart.id}).playlist.entry[0].title,/测试热歌 〔酷我.* · LX 点播〕/)
 display.titleSuffix=false
 assert.equal(request('getPlaylist',{id:chart.id}).playlist.entry[0].title,'测试热歌')
 display.includeChartsInPlaylists=true
 display.enabledCharts=[]
 assert.equal(request('getPlaylist',{id:chart.id}).error.code,70)
 assert.deepEqual(request('getPlaylists').playlists.playlist.map(p=>p.id),[created.playlist.id])
 assert.equal(created.playlist.coverArt,'lx-test-1')
 assert.equal(db.coverFor(created.playlist.id,[])?.sourceId,'1001')
 assert.equal(db.coverFor(detail.playlist.entry[0].albumId,[])?.sourceId,'1001')
 assert.equal(db.coverFor(detail.playlist.entry[0].artistId,[])?.sourceId,'1001')
})

test('online playable chart tracks populate similar songs, top songs, newest and random albums',t=>{
 const db=collection(':memory:',{recommendations:true})
 t.after(()=>db.close())
 const chart={
  id:'chart-kw-new',name:'酷我新歌榜',comment:'自动榜单',updated:'2026-12-28T23:50:00.000Z',
  tracks:[
   {id:'lx-c1',source:'kw',sourceId:'2001',title:'新歌一',artist:'歌手X (Singer X)',album:'新专辑一',duration:200,refs:{rid:'2001'}},
   {id:'lx-c2',source:'kw',sourceId:'2002',title:'新歌二',artist:'歌手X',album:'新专辑二',duration:210,refs:{rid:'2002'}},
   {id:'lx-c3',source:'kw',sourceId:'2003',title:'热歌三',artist:'歌手Y',album:'热专辑三',duration:220,refs:{rid:'2003'}}
  ]
 }
 const binding=row=>({duration:row.duration,pending:true,onlinePlayable:true,coverArt:row.id,suffix:'mp3',contentType:'audio/mpeg'})
 const top=db.handle('getTopSongs',new URLSearchParams({artist:'歌手X',count:'10'}),[],'GET',null,binding,[chart])
 assert.equal(top.topSongs.song.length,2)
 assert(top.topSongs.song.every(s=>s.coverArt))

 const similar=db.handle('getSimilarSongs2',new URLSearchParams({id:'lx-c1',count:'10'}),[],'GET',null,binding,[chart])
 assert.equal(similar.similarSongs2.song.length,2)
 assert(similar.similarSongs2.song.some(s=>s.id==='lx-c2'))

 const newest=db.handle('getAlbumList2',new URLSearchParams({type:'newest',size:'10'}),[],'GET',null,binding,[chart])
 assert.equal(newest.albumList2.album.length,3)
 assert(newest.albumList2.album.every(a=>a.coverArt))

 const random=db.handle('getAlbumList2',new URLSearchParams({type:'random',size:'10'}),[],'GET',null,binding,[chart])
 assert.equal(random.albumList2.album.length,3)
 assert(random.albumList2.album.every(a=>a.coverArt))

 const randomSongs=db.handle('getRandomSongs',new URLSearchParams({size:'5'}),[{id:'local-1',title:'bench',artist:'x',album:'y',albumId:'a',artistId:'r',duration:10}],'GET',null,binding,[chart])
 assert.equal(randomSongs.randomSongs.song.length,3)
 assert(randomSongs.randomSongs.song.every(s=>s.id.startsWith('lx-')))

 const frequent=db.handle('getAlbumList2',new URLSearchParams({type:'frequent',size:'5'}),[],'GET',null,binding,[chart])
 const filtered=db.handle('getAlbumList2',new URLSearchParams({type:'frequent'}),[],'GET',null,binding,
  [{...chart,id:'chart-kw-hot',tracks:[chart.tracks[0]]},chart],{enabledCharts:[chart.id],includeChartsInPlaylists:false})
 assert.equal(filtered.albumList2.album.length,3)
 assert.equal(frequent.albumList2.album.length,3)
 assert(frequent.albumList2.album.every(a=>a.coverArt))
})

test('default requests fetch 100 songs from each original chart without a search provider',async t=>{
 const urls=[]
 const rows=Array.from({length:101},(_,i)=>({id:String(i+1),name:'歌'+i,artist:'歌手'+i,album:'专辑'+i}))
 const charts=createLXCharts({open:async url=>{
  urls.push(new URL(url))
  return jsonRes({musiclist:rows,songlist:rows.map(r=>({data:{songmid:r.id,songname:r.name,singer:[{name:r.artist}]}}))})
 }})
 const list=await charts.listCharts()
 assert.equal(list.length,8)
 assert.equal(urls.length,8)
 assert.equal(urls.filter(u=>u.searchParams.get('rn')==='100').length,6)
 assert.equal(urls.filter(u=>u.searchParams.get('song_num')==='100').length,2)
 assert(list.every(c=>c.tracks.length===100))
 assert.equal(await charts.getChart('chart-wy-hot'),null)
 const db=collection(':memory:',{recommendations:false})
 t.after(()=>db.close())
 const api=(action,params={})=>db.handle(action,new URLSearchParams(params),[],'GET',null,()=>({pending:true,onlinePlayable:true}),[list[0]])
 assert.equal(api('getPlaylist',{id:list[0].id}).playlist.entry.length,100)
 assert.equal(api('getAlbumList2').albumList2.album.length,10)
 assert.equal(api('getAlbumList2',{offset:'95'}).albumList2.album.length,5)
 assert.equal(api('getArtists').artists.index.flatMap(i=>i.artist).length,100)
})

test('NetEase charts preserve playable source order, isolate failures and feed artist and playlist indexes',async t=>{
 const ids=[],queries=[]
 let active=0,peak=0
 const charts=createLXCharts({open:async url=>{
  const params=new URL(url).searchParams
  ids.push([params.get('id'),params.get('n')])
  if(params.get('id')==='2884035')throw Error('timeout')
  return jsonRes({code:200,playlist:{tracks:['kw','tx','kg','missing'].map((name,i)=>({id:i+1,name,ar:[{name:'歌手'+i}]}))}})
 },search:async(q,sources)=>{
  queries.push(sources)
  peak=Math.max(peak,++active)
  await new Promise(resolve=>setImmediate(resolve))
  active--
  const [source,artist]=q.split(' ')
  return [{source:source==='missing'?'kw':source,sourceId:'1',title:source==='missing'?'其他':source,artist,album:source,duration:200,refs:{}}]
 }})
 const list=await charts.listCharts({enabledCharts:['chart-wy-hot','chart-wy-new','chart-wy-soar','chart-wy-orig']})
 assert.deepEqual(ids,['3778678','3779629','19723756','2884035'].map(id=>[id,'100']))
 assert.equal(queries.length,12)
 assert(queries.every(s=>s.join(',')==='kw,tx,kg'))
 assert(peak<=5)
 assert.equal(list.length,3)
 const chart=list[0]
 assert.deepEqual(chart.tracks.map(t=>t.source),['kw','tx','kg'])
 for(const row of chart.tracks)assert.deepEqual(charts.findTrack(row.id),row)
 const db=collection(':memory:',{recommendations:false})
 t.after(()=>db.close())
 const api=(action,params={})=>db.handle(action,new URLSearchParams(params),[],'GET',null,()=>({pending:true,onlinePlayable:true}),list)
 assert.equal(api('getPlaylists').playlists.playlist.length,3)
 assert.equal(api('getPlaylist',{id:chart.id}).playlist.entry.length,3)
 assert.equal(api('getArtists').artists.index.flatMap(i=>i.artist).length,3)
 assert.equal(api('getAlbumList2').albumList2.album.length,3)
})

test('display settings default to twelve charts and preserve explicit selections',async()=>{
 const {displaySettings,validDisplay,chartNames}=await import('./display-settings.js')
 const ids=Object.keys(chartNames)
 const legacy=ids.filter(id=>!id.startsWith('chart-wy-'))
 assert.equal(legacy.length,8)
 assert.deepEqual(displaySettings().enabledCharts,ids)
 assert.deepEqual(ids.slice(8),['chart-wy-hot','chart-wy-new','chart-wy-soar','chart-wy-orig'])
 const old={includeChartsInPlaylists:true,titleSuffix:false,enabledCharts:legacy}
 assert(validDisplay(old))
 assert.deepEqual(displaySettings(old),old)
 assert.deepEqual(displaySettings({enabledCharts:[]}).enabledCharts,[])
})

test('scheduled cloud refresh stores only compact tracks and caps NetEase at 60',async t=>{
 const {build}=await import('esbuild')
 const bundle=await build({entryPoints:['cloud-music-worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.wasm':'binary'},write:false})
 const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
 const saved=new Map()
 const DB={prepare:()=>({first:async()=>null,bind:(id,name,comment,source,cover,updated,tracks)=>({run:async()=>saved.set(id,JSON.parse(tracks))})})}
 const rows=Array.from({length:101},(_,i)=>({id:i+1,name:'歌'+i,artist:'甲',ar:[{name:'甲'}]}))
 const urls=[]
 t.mock.method(globalThis,'fetch',async url=>{
  const {hostname,searchParams:p}=new URL(url)
  urls.push(p)
  if(hostname==='music.163.com')return Response.json({code:200,playlist:{tracks:rows}})
  if(hostname==='search.kuwo.cn'){
   const title=p.get('all').split(' ')[0]
   return Response.json({abslist:[{MUSICRID:title.slice(1),SONGNAME:title,ARTIST:'甲',DURATION:200}]})
  }
  if(hostname==='kbangserver.kuwo.cn')return Response.json({musiclist:rows})
  return Response.json({songlist:rows.map(r=>({data:{songmid:r.id,songname:r.name,singer:r.ar}}))})
 })
 let pending
 await worker.scheduled({},{DB},{waitUntil:task=>{pending=task}})
 assert.equal(await pending,12)
 assert.equal(urls.filter(p=>p.get('n')==='60').length,4)
 assert.equal(urls.filter(p=>p.get('rn')==='100').length,6)
 assert.equal(urls.filter(p=>p.get('song_num')==='100').length,2)
 for(const [id,tracks] of saved){
  assert.equal(tracks.length,id.startsWith('chart-wy-')?60:100)
  assert.deepEqual(Object.keys(tracks[0]).sort(),['album','artist','coverUrl','duration','id','refs','source','sourceId','title'])
 }
})
