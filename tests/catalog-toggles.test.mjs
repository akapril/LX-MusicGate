import test from 'node:test'
import assert from 'node:assert/strict'
import {loadWorker} from '../scripts/load-worker.mjs'
import {displaySettings,validDisplay} from '../src/settings/display-settings.js'
import {dedupeSongs} from '../src/shared/catalog.js'
import {collection} from '../src/library/collection.mjs'

test('legacy display settings retain their JSON shape and optional toggles require booleans',()=>{
 const legacy={includeChartsInPlaylists:false,titleSuffix:true,enabledCharts:['chart-kw-hot']}
 assert(validDisplay(legacy))
 assert.deepEqual(displaySettings(legacy),legacy)
 for(const setting of [displaySettings(),displaySettings(legacy),displaySettings({dedupeTracks:1,includePoolInSearch:null})]){
  assert.equal(setting.dedupeTracks,false)
  assert.equal(setting.includePoolInSearch,true)
 }
 for(const key of ['dedupeTracks','includePoolInSearch']){
  assert(!validDisplay({...legacy,[key]:'false'}))
  assert(!validDisplay({...legacy,[key]:null}))
 }
 const explicit={...legacy,dedupeTracks:true,includePoolInSearch:false}
 assert(validDisplay(explicit))
 assert.deepEqual(JSON.parse(JSON.stringify(displaySettings(explicit))),explicit)
})

const track=(source,sourceId,extra={})=>({source,sourceId,title:'Music',artist:'A',album:'Record',duration:120,...extra})

test('dedupe normalizes title and artist and keeps the first group position and first equally ranked song',()=>{
 const rows=['kw','tx','kg','wy','mg','other'].map(source=>Object.freeze({...track(source,'1'),id:'lx-'+source}))
 for(let i=0;i<rows.length;i++)assert.equal(dedupeSongs(rows.slice(i).reverse())[0],rows[i])
 const other={...rows[0],id:'lx-other-artist',artist:'B'}
 const version={...rows[0],id:'lx-live',title:'Music (Live)'}
 const online={...rows[4],id:'lx-online',onlinePlayable:true,title:' Ｍu SIC ',artist:'ａ'}
 const linked={...rows[2],id:'lx-linked',fileId:'local-file'}
 const local=Object.freeze({...rows[4],id:'local-file'})
 const input=Object.freeze([rows[0],other,version,online])
 assert.deepEqual(dedupeSongs(input),[online,other,version])
 assert.deepEqual(dedupeSongs([...input,linked,{...linked,id:'lx-tie'}]),[linked,other,version])
 assert.deepEqual(dedupeSongs([...input,linked,local]),[local,other,version])
 assert.deepEqual(dedupeSongs([local,{...online,remoteHit:true}]),[{...local,remoteHit:true}])
 assert(!('remoteHit' in local))
})

test('dedupe runs before catalog paging and grouping, preserving saved variants and fallback refs',t=>{
 const db=collection(':memory:')
 t.after(()=>db.close())
 const alt=track('tx','3')
 db.importLists([{name:'Saved',favorite:true,tracks:[track('wy','1',{alts:[alt]}),track('kw','2')]}])
 const before=db.backup.read()
 const [wy,kw]=before.tracks
 const display=displaySettings({titleSuffix:true})
 const read=(action,args={})=>db.handle(action,new URLSearchParams(args),[],'GET',null,false,[],display)
 assert.equal(read('search3').searchResult3.song.length,2)
 display.dedupeTracks=true
 const {song:[winner]}=read('search3').searchResult3
 assert.equal(winner.id,kw.id)
 assert.match(winner.title,/酷我/)
 assert.equal(read('search').searchResult.totalHits,1)
 assert.deepEqual(read('search2',{songOffset:1}).searchResult2.song,[])
 assert.equal(read('getScanStatus').scanStatus.count,1)
 assert.equal(read('getAlbumList').albumList.album[0].songCount,1)
 assert.equal(read('getAlbumList2').albumList2.album[0].songCount,1)
 assert.equal(read('getArtist',{id:winner.artistId}).artist.album[0].songCount,1)
 assert.equal(read('getAlbum',{id:winner.albumId}).album.song.length,1)
 assert.equal(read('getMusicDirectory',{id:winner.albumId}).directory.child.length,1)
 assert.equal(read('getSong',{id:wy.id}).song.id,wy.id)
 assert.equal(read('getStarred').starred.song.length,2)
 assert.equal(read('getStarred2').starred2.song.length,2)
 assert.deepEqual(read('getPlaylist',{id:before.playlists[0].id}).playlist.entry.map(s=>s.id),[wy.id,kw.id])
 assert.equal(db.identify(wy.id).alts[0].sourceId,alt.sourceId)
 assert.deepEqual(db.backup.read(),before)
})

test('Node sync can omit discovery without hiding enabled charts, local files, saved songs or direct pool lookups',async t=>{
 const db=collection(':memory:')
 t.after(()=>db.close())
 db.importLists([{name:'Saved',tracks:[track('wy','1')]}])
 const local={id:'local-file',title:'Local',artist:'B',artistId:'artist-b',album:'Local',albumId:'album-b'}
 const pool=track('kg','2',{id:'lx-pool',title:'Pool',artist:'C'})
 const chart=track('kw','3',{id:'lx-chart',title:'Chart',artist:'D'})
 let reads=0
 const panel={binding:()=>false,lxStreamEnabled:true,display:displaySettings(),
  discoveryPool:()=>{reads++;return {tracks:[pool]}},findPoolTrack:id=>id===pool.id?pool:null,
  lxCharts:async()=>[{id:'chart-kw-hot',tracks:[chart]}]}
 const env={MUSIC_PASS:'test',collections:db,panel,hideDemoTracks:true,localLibrary:{tracks:()=>[local]},
  providerSearch:async()=>[track('tx','4',{title:'Remote'})]}
 const {default:worker}=await loadWorker()
 async function get(action,args={}){
  const query=new URLSearchParams({u:'lx',p:'test',f:'json',...args})
  const response=await worker.fetch(new Request('https://example.org/rest/'+action+'?'+query),env,{})
  const result=(await response.json())['subsonic-response']
  assert.equal(result.status,'ok',action)
  return result
 }
 const searches=[['search','searchResult','match'],['search2','searchResult2','song'],['search3','searchResult3','song']]
 for(const [action,key,list] of searches)assert((await get(action))[key][list].some(s=>s.id===pool.id))
 assert((await get('getIndexes')).indexes.index.some(g=>g.name==='C'))
 panel.display=displaySettings({includePoolInSearch:false,dedupeTracks:true})
 reads=0
 for(const [action,key,list] of searches){
  assert.deepEqual((await get(action))[key][list].map(s=>s.title).sort(),['Chart','Local','Music'])
 }
 assert.deepEqual((await get('getIndexes')).indexes.index.map(g=>g.name),['A','B','D'])
 assert.equal((await get('getScanStatus')).scanStatus.count,3)
 assert.deepEqual((await get('search3',{query:'Remote'})).searchResult3.song.map(s=>s.title),['Remote'])
 panel.display.enabledCharts=[]
 assert.equal((await get('search3')).searchResult3.song.length,2)
 assert.equal(reads,0)
 assert((await get('getArtists')).artists.index.some(g=>g.name==='C'))
 assert.equal((await get('getSong',{id:pool.id})).song.id,pool.id)
})
