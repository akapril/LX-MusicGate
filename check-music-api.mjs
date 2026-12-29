// Run against a temporary in-memory catalog, no credentials or network needed.
import {build} from 'esbuild'
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomBytes} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {library} from './local-library.mjs'
import {collection} from './collection.mjs'
const bundle=await build({entryPoints:['worker.js'],bundle:true,platform:'node',format:'esm',loader:{'.mp3':'binary'},write:false})
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const dir=await mkdtemp(join(await realpath(tmpdir()),'lx-music-api-'))
const env={MUSIC_PASS:randomBytes(24).toString('hex'),localLibrary:library([dir]),collections:collection(':memory:',{recommendations:true})}
const tested=new Set()
function call(action,params={}){
 const body=new URLSearchParams({v:'1.16.1',u:'lx',c:'smoke',p:env.MUSIC_PASS,f:'json',...params})
 return worker.fetch(new Request('http://localhost/rest/'+action+'.view',{method:'POST',body}),env)
}
async function api(action,params={}){
 const r=await call(action,params)
 const b=(await r.json())['subsonic-response']
 assert.equal(b.status,'ok',action)
 if(tested.has(action))return b
 assert.equal((await (await call(action,{...params,p:'wrong'})).json())['subsonic-response'].error.code,40,action)
 tested.add(action)
 return b
}
try{
 const stem=join(dir,'test')
 const make=(...a)=>execFileSync('/opt/homebrew/bin/ffmpeg',['-v','error','-nostdin','-f','lavfi','-i',...a],{timeout:5000})
 make('anullsrc=r=8000:cl=mono','-t','1','-metadata','genre=Test','-metadata','artist=Artist','-metadata','title=Sound',stem+'.mp3')
 make('color=blue:size=40x20','-frames:v','1',stem+'.png')
 await writeFile(stem+'.lrc','[00:00.20]A & B')
 await env.localLibrary.refresh()
 const sample=env.localLibrary.tracks()[0]
 assert(sample&&sample.coverArt)
 const {id,artistId,albumId}=sample
 for(const a of ['ping','getLicense','getUser','getOpenSubsonicExtensions','getMusicFolders','getIndexes','getArtists','getGenres','getScanStatus'])await api(a)
 assert.equal((await api('getMusicDirectory',{id:albumId})).directory.child[0].id,id)
 assert.equal((await api('getSongsByGenre',{genre:'Test'})).songsByGenre.song[0].id,id)
 assert.equal((await api('getArtist',{id:artistId})).artist.album[0].id,albumId)
 assert.equal((await api('getAlbum',{id:albumId})).album.song[0].id,id)
 for(const a of ['getArtistInfo','getArtistInfo2'])await api(a,{id:artistId})
 for(const a of ['getAlbumInfo','getAlbumInfo2'])await api(a,{id:albumId})
 for(const a of ['search','search2','search3']){
  const r=await api(a,{any:'Sound',query:'Sound'})
  const entries=r.searchResult?.match||r.searchResult2?.song||r.searchResult3?.song
  assert.equal(entries[0].id,id)
 }
 for(const a of ['stream','download','getCoverArt']){
  const r=await call(a,{id})
  assert.equal(r.status,200)
  assert.equal(r.headers.get('content-type'),a==='getCoverArt'?'image/png':'audio/mpeg')
  assert((await r.arrayBuffer()).byteLength>0)
  assert.equal((await (await call(a,{id,p:'wrong'})).json())['subsonic-response'].error.code,40)
  tested.add(a)
 }
 assert.equal((await api('getLyrics',{title:'Sound',artist:'Artist'})).lyrics.value,'[00:00.20]A & B')
 assert.equal((await api('getLyricsBySongId',{id})).lyricsList.structuredLyrics[0].line[0].start,200)
 assert.match(await (await call('getLyricsBySongId',{id,f:'xml'})).text(),/<line start="200">A &amp; B<\/line>/)
 await api('star',{id})
 assert.equal((await api('getStarred')).starred.song[0].id,id)
 assert.equal((await api('getStarred2')).starred2.song[0].id,id)
 await api('unstar',{id})
 const playlistId=(await api('createPlaylist',{name:'item',songId:id})).playlist.id
 await api('updatePlaylist',{playlistId,songIdToAdd:'s1'})
 assert.equal((await api('getPlaylist',{id:playlistId})).playlist.songCount,2)
 await api('deletePlaylist',{id:playlistId})
 assert((await api('getPlaylists')).playlists.playlist.some(x=>x.name==='每日推荐'))
 await api('scrobble',{id,submission:'false'})
 assert.equal((await api('getNowPlaying')).nowPlaying.entry[0].id,id)
 await api('scrobble',{id})
 await api('setRating',{id,rating:4})
 const song=(await api('getSong',{id})).song
 assert.equal(song.playCount,1)
 assert.equal(song.userRating,4)
 assert.equal((await api('getTopSongs',{artist:'Artist'})).topSongs.song[0].id,id)
 for(const a of ['getSimilarSongs','getSimilarSongs2'])assert((await api(a,{id}))[a==='getSimilarSongs'?'similarSongs':'similarSongs2'].song.length)
 assert((await api('getRandomSongs')).randomSongs.song.length)
 for(const type of ['highest','frequent','recent']){
  assert.equal((await api('getAlbumList',{type})).albumList.album[0].id,albumId)
  assert.equal((await api('getAlbumList2',{type})).albumList2.album[0].id,albumId)
 }
 await api('savePlayQueue',{id,current:id,position:320})
 assert.equal((await api('getPlayQueue')).playQueue.position,320)
 await api('savePlayQueueByIndex',{id,currentIndex:0,position:420})
 assert.equal((await api('getPlayQueueByIndex')).playQueueByIndex.position,420)
 await api('createBookmark',{id,position:100})
 assert.equal((await api('getBookmarks')).bookmarks.bookmark[0].position,100)
 await api('deleteBookmark',{id})
 const station={name:'fixture',streamUrl:'https://example.invalid/radio'}
 await api('createInternetRadioStation',station)
 const stationId=(await api('getInternetRadioStations')).internetRadioStations.internetRadioStation[0].id
 await api('updateInternetRadioStation',{...station,id:stationId,name:'updated'})
 await api('deleteInternetRadioStation',{id:stationId})
 await api('startScan')
 while(env.localLibrary.scanning)await new Promise(r=>setTimeout(r,20))
 console.log('PASS',tested.size,'authenticated actions and rejected invalid credentials')
 console.log([...tested].sort().join(' '))
}finally{
 env.collections.close()
 await rm(dir,{recursive:true,force:true})
}
