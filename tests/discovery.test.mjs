import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {discovery,daily} from '../src/library/discovery.mjs'

const song=(id,title,artistId,albumId,genre,year)=>Object.freeze({
 id,title,artistId,artist:'乐队 '+artistId,albumId,album:'专辑 '+albumId,
 duration:140,genre,year,suffix:'mp3',path:'/private/file',extra:'hidden'
})
const songs=[
 song('local-A','海','甲','一','Pop',2020),
 song('B','山','甲','一','Pop',2021),
 song('C','草原','乙','二','Jazz',2000),
 song('D','河','丙','三','Pop',2020),
 Object.freeze({...song('lx-z','词条','丁','四','Pop',2020),suffix:undefined}),
 Object.freeze({...song('lx-link','海 〔酷我〕','甲','五','Pop',2020),fileId:'local-A'}),
 Object.freeze({...song('live','河 (在线公版)','丙','三','Pop',2020),suffix:'ogg'})
]
const ids=list=>list.map(item=>item.id)
const code=n=>e=>e.apiCode===n
function setup(t){
 const db=new DatabaseSync(':memory:')
 t.after(()=>db.close())
 let service=discovery(db)
 const stars=new Map()
 return {
  api:(action,p={},method='GET',list=songs)=>service.handle(action,new URLSearchParams(p),service.decorate(list),stars,method),
  restart:()=>{service=discovery(db)}, rows:()=>service.decorate(songs),stars
 }
}

test('now playing has bounded lifetime and does not increment history, submissions accept offline batches',t=>{
 const {api,rows,restart}=setup(t)
 api('scrobble','id=B&submission=false&c=iOS')
 const entry=api('getNowPlaying').nowPlaying.entry
 assert.equal(entry.length,1)
 assert.equal(entry[0].id,'B')
 assert.equal(entry[0].username,'lx')
 assert.equal(entry[0].minutesAgo,0)
 assert.equal(rows()[1].playCount??0,0)
 api('scrobble','id=B&submission=false&c=iOS&time=1000')
 assert.equal(api('getNowPlaying').nowPlaying.entry.length,0)
 api('scrobble','id=B&id=C&id=B&time=60000&time=90000&time=1000')
 restart()
 assert.equal(rows()[1].playCount,2)
 assert.equal(rows()[1].played,'1970-01-01T00:01:00.000Z')
 assert.equal(rows()[2].playCount,1)
 assert.equal(songs[1].playCount,undefined)
 assert.throws(()=>api('scrobble','id=B&id=C&time=1'),code(10))
 assert.throws(()=>api('scrobble','id=B&id=missing'),code(70))
 assert.throws(()=>api('scrobble','id=B&submission=false','HEAD'),code(10))
 assert.equal(rows()[1].playCount,2)
 assert.equal(api('getAlbumList2',{type:'recent'}).albumList2.album[0].id,'二')
 const frequent=api('getAlbumList',{type:'frequent'}).albumList.album
 assert.equal(frequent[0].id,'一')
 assert.equal(frequent[0].isDir,true)
 assert.equal(frequent[0].playCount,2)
 assert.equal(api('getAlbumList2',{type:'frequent',offset:1,size:1}).albumList2.album[0].id,'二')
 assert.equal(api('getAlbumList2',{type:'newest'}),null)
 assert.equal(api('getSong',{id:'D'}),null)
})

test('only rated albums appear in highest, song and album ratings support replacement and clear',t=>{
 const {api,rows}=setup(t)
 const highest=()=>api('getAlbumList2',{type:'highest'}).albumList2.album
 assert.equal(highest().length,0)
 api('setRating','id=B&rating=4')
 assert.equal(rows()[1].userRating,4)
 api('setRating','id=二&rating=5')
 assert.deepEqual(ids(highest()),['二','一'])
 assert.equal(highest()[0].userRating,5)
 api('setRating','id=B&rating=0')
 assert.equal(rows()[1].userRating,undefined)
 assert.deepEqual(ids(highest()),['二'])
 for(const rating of ['','-1','3.2','6','NaN'])assert.throws(()=>api('setRating',{id:'B',rating}),code(10))
 assert.throws(()=>api('setRating',{id:'unknown',rating:1}),code(70))
})

test('artist and album ratings are returned by getArtist, getArtists and getAlbum',async t=>{
 const {collection}=await import('../src/library/collection.mjs')
 const c=collection(':memory:',{username:'u1'})
 t.after(()=>c.close())
 const local=[{id:'local-1',title:'T1',artist:'周杰伦',artistId:'lxr-jay',album:'A1',albumId:'lxa-a1',duration:200,fileId:'local-1',onlinePlayable:true}]
 c.handle('setRating',new URLSearchParams({id:'lxr-jay',rating:'5'}),local,'GET')
 c.handle('setRating',new URLSearchParams({id:'lxa-a1',rating:'4'}),local,'GET')
 const artist=c.handle('getArtist',new URLSearchParams({id:'lxr-jay'}),local,'GET').artist
 assert.equal(artist.userRating,5)
 assert.equal(artist.averageRating,5)
 const listed=c.handle('getArtists',new URLSearchParams(),local,'GET').artists.index.flatMap(i=>i.artist)
 assert.equal(listed.find(a=>a.id==='lxr-jay').userRating,5)
 const album=c.handle('getAlbum',new URLSearchParams({id:'lxa-a1'}),local,'GET').album
 assert.equal(album.userRating,4)
 assert.equal(album.averageRating,4)
 c.handle('setRating',new URLSearchParams({id:'lxr-jay',rating:'0'}),local,'GET')
 assert.equal(c.handle('getArtist',new URLSearchParams({id:'lxr-jay'}),local,'GET').artist.userRating,undefined)
})

test('queue round trip preserves duplicates, corrections after removal, validation and clear',t=>{
 const {api,restart}=setup(t)
 const q=()=>api('getPlayQueue').playQueue
 assert.deepEqual(q().entry,[])
 api('savePlayQueueByIndex','id=B&id=B&id=C&currentIndex=1&position=456&c=phone','POST')
 restart()
 assert.deepEqual(ids(q().entry),['B','B','C'])
 assert.equal(q().current,'B')
 assert.equal(q().position,456)
 assert.equal(api('getPlayQueueByIndex').playQueueByIndex.currentIndex,1)
 assert.throws(()=>api('savePlayQueueByIndex','id=B&currentIndex=1'),code(10))
 assert.throws(()=>api('savePlayQueue','id=B&id=unknown&current=B'),code(70))
 assert.throws(()=>api('savePlayQueue','id=B&current=C'),code(10))
 assert.throws(()=>api('savePlayQueue','id=B&current=B&position=-1'),code(10))
 assert.equal(q().position,456)
 api('savePlayQueue','id[]=B&id[]=C&current=C&position=7')
 const filtered=api('getPlayQueueByIndex',{},'GET',[songs[2]]).playQueueByIndex
 assert.equal(filtered.currentIndex,0)
 assert.equal(filtered.position,7)
 const fallback=api('getPlayQueue',{},'GET',[songs[1]]).playQueue
 assert.equal(fallback.current,'B')
 assert.equal(fallback.position,0)
 api('savePlayQueue')
 assert.deepEqual(q().entry,[])
})

test('bookmarks replace the position, preserve creation and avoid exposing internal paths',t=>{
 const {api,restart,rows}=setup(t)
 const read=()=>api('getBookmarks').bookmarks.bookmark
 assert.deepEqual(read(),[])
 assert.throws(()=>api('createBookmark','id=C'),code(10))
 api('createBookmark','id=C&position=99&comment=初次')
 const created=read()[0].created
 api('createBookmark','id=C&position=123&comment=终点')
 restart()
 const all=read()
 assert.equal(all.length,1)
 assert.equal(all[0].created,created)
 assert.equal(all[0].position,123)
 assert.equal(all[0].comment,'终点')
 assert.equal(all[0].entry.id,'C')
 assert(!JSON.stringify(all).includes('/private/'))
 assert.equal(rows()[2].bookmarkPosition,123)
 api('deleteBookmark','id=C')
 assert.deepEqual(read(),[])
})

test('discovery excludes unavailable records and duplicate audio, honoring library, genre and year filters',t=>{
 const {api,rows,stars}=setup(t)
 const random=p=>api('getRandomSongs',p).randomSongs.song
 assert.deepEqual(ids(random({size:10})).sort(),['B','C','D','local-A'])
 assert.deepEqual(ids(random({genre:'pop',fromYear:2021,toYear:2021})),['B'])
 assert.deepEqual(ids(random({fromYear:2021,toYear:2020})).sort(),['B','D','local-A'])
 assert.deepEqual(random({musicFolderId:2}),[])
 assert.deepEqual(random({size:0}),[])
 assert.equal(random({size:1}).length,1)
 stars.set('C','2024-01-01')
 const a=daily(rows(),stars)
 assert.deepEqual(ids(a),ids(daily(rows(),stars)))
 assert.deepEqual(ids(a).sort(),['B','C','D','local-A'])
 assert.equal(daily([songs[4]],stars).length,0)
 assert(!JSON.stringify(random()).includes('hidden'))
})

test('top songs use listening statistics, similar songs favor artist/genre and exclude seed, local summaries are factual',t=>{
 const {api}=setup(t)
 api('scrobble','id=B')
 assert.deepEqual(ids(api('getTopSongs',{artist:'乐队 甲'}).topSongs.song),['B','local-A'])
 assert.deepEqual(ids(api('getTopSongs',{artist:'乐队 乙',id:'甲',count:1}).topSongs.song),['B'])
 assert.deepEqual(ids(api('getSimilarSongs',{id:'local-A',count:1}).similarSongs.song),['B'])
 assert.deepEqual(ids(api('getSimilarSongs2',{id:'B',count:2}).similarSongs2.song),['local-A','D'])
 const r=api('getArtistInfo2',{id:'一',count:1}).artistInfo2
 assert.equal(r.similarArtist[0].id,'丙')
 assert(r.biography.includes('乐队 甲'))
 assert.equal(api('getArtistInfo',{id:'B',count:0}).artistInfo.similarArtist.length,0)
 assert(api('getAlbumInfo2',{id:'一'}).albumInfo.notes.includes('专辑 一'))
 assert.equal(api('getAlbumInfo',{id:'B'}).albumInfo.notes,api('getAlbumInfo2',{id:'一'}).albumInfo.notes)
 assert.throws(()=>api('getArtistInfo2',{id:'unknown'}),code(70))
})

test('bilingual public recording appears only once in recommendations and never as its own neighbor',t=>{
 const {api}=setup(t)
 const mp3={...songs[0],title:'Song',displayTitle:'歌 (Song) (MP3)'}
 const live={...songs[0],id:'live-1',title:'歌 (Song) (在线公版)',suffix:'ogg',albumId:'other'}
 const tracks=[live,mp3]
 assert.deepEqual(ids(daily(tracks)),['local-A'])
 assert.deepEqual(api('getSimilarSongs2',{id:'live-1'},'GET',tracks).similarSongs2.song,[])
})
