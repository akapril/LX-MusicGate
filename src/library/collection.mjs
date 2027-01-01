import {createBrowsePages,browsePage,browseGroups} from './browse-pages.mjs'
import {playlistEntries} from '../shared/playlist-entries.js'
import {likedSyncStore} from './liked-sync.mjs'
import {playTotals} from '../shared/admin-dashboard.js'
import {collectionSubscriptions} from './subscriptions.mjs'
import {sortPlaylistsByOrder} from '../shared/subscription-store.js'
import {collectionBackup} from './account-backup.mjs'
import {validPlatform} from '../shared/lx-platforms.js'
import {refsForStorage,storedFallbackTracks} from '../shared/track-match.js'
import {createFallbackFill} from './fallback-fill.mjs'
import {fallbackReader} from './shared-fallbacks.mjs'
import {discovery} from './discovery.mjs'
import {mixSnapshot} from './daily.mjs'
import {createScanCounter} from './scan-count.mjs'
import {playlistSummaryCache} from './playlist-summary.mjs'
import {createAlbumIndex} from './album-index.mjs'
import {mixes,mixPicker,isMix,defaultRecommendations} from '../shared/recommendations.js'
import {stations} from './stations.mjs'
import {platforms,sourceIndex} from './lx-sources.mjs'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { catalog, dedupeSongs, publicSong } from '../shared/catalog.js'


const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
const groupIds = row => ({artistId:'lxr-'+digest(row.artist),albumId:'lxa-'+digest([row.artist,row.album])})
const clean = text => String(text??'').replace(/[\x00-\x1f\x7f]/g,' ').trim()
const now = () => new Date().toISOString()
const browseActions=new Set(['search','search2','search3','getAlbumList','getAlbumList2',
  'getArtists','getArtist','getAlbum','getIndexes','getMusicDirectory','getScanStatus'])
const mutations = new Set(['createPlaylist','updatePlaylist','deletePlaylist','star','unstar',
  'scrobble','setRating','createBookmark','deleteBookmark','savePlayQueue','savePlayQueueByIndex',
  'createInternetRadioStation','updateInternetRadioStation','deleteInternetRadioStation'])
const saveActions=new Set(['star','createPlaylist','updatePlaylist','savePlayQueue','savePlayQueueByIndex','createBookmark','setRating'])
const detailActions=new Set(['getSong','getAlbum','getAlbumInfo','getAlbumInfo2','getArtist','getArtistInfo','getArtistInfo2',
 'getMusicDirectory','getSimilarSongs','getSimilarSongs2','getTopSongs','scrobble'])
function issue(code,message){throw Object.assign(new Error(message),{apiCode:code})}
function requireItem(value){if(!value)issue(70,'Not found');return value}
function valid(test){if(!test)issue(10,'Invalid or missing parameter')}
function nameOf(name){
  const text=clean(name)
  valid(text && text.length<=256)
  return text
}
const showTitleSuffix=()=>process.env.LX_TITLE_SUFFIX==='1'
function readTrack(row){
  if(!row)return null
  const parsed=row.extra?JSON.parse(row.extra):{}
  const {_alts,...refs}=parsed
  return {...row,refs,...(Array.isArray(_alts)&&_alts.length?{alts:_alts}:{})}
}
function lxSong(row,index,viaScript=false,suffix=showTitleSuffix()){
  const local=index(row)
  const linked=viaScript?viaScript(row,local):local
  const source=platforms[row.source]||row.source
  const kind=linked?.id?.startsWith('svc-')?'授权曲库':linked?.pending?'LX 点播':linked?.id?.startsWith('live')?'在线公版':'本地'
  const label=[source,linked?kind:'仅记录'].filter(Boolean).join(' · ')
  const title=suffix&&label?row.title+' 〔'+label+'〕':row.title
  const {artistId,albumId}=groupIds(row)
  return {
    id:row.id,source:row.source,title,artist:row.artist,artistId,
    ...(title!==row.title?{originalTitle:row.title}:{}),
    album:row.album||'洛雪导入',albumId,parent:albumId,type:'music',isDir:false,
    ...(row.added?{created:row.added}:{}),
    duration:linked?.duration||row.duration||0,
    ...(linked?.onlinePlayable?{onlinePlayable:true,isVideo:false}:{}),
    ...(linked?{fileId:linked.id,coverArt:linked.coverArt,size:linked.size,contentType:linked.contentType,suffix:linked.suffix,bitRate:linked.bitRate}:{})
  }
}

export function collection(file,{recommendations=false,username='lx',sharedFallbacks}={}){
  const db=new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
  db.exec(`CREATE TABLE IF NOT EXISTS stars (id TEXT PRIMARY KEY, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY,name TEXT NOT NULL,comment TEXT NOT NULL,shared INTEGER NOT NULL,
      created TEXT NOT NULL,changed TEXT NOT NULL,entries TEXT NOT NULL,importKey TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS lx_tracks (
      id TEXT PRIMARY KEY,source TEXT NOT NULL,sourceId TEXT NOT NULL,title TEXT NOT NULL,
      artist TEXT NOT NULL,album TEXT NOT NULL,duration INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS lx_added (id TEXT PRIMARY KEY REFERENCES lx_tracks(id),added TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS lx_identifiers (
      id TEXT PRIMARY KEY REFERENCES lx_tracks(id),extra TEXT NOT NULL
    );`)
  const history=discovery(db,username),radio=stations(db)
  // Unselected search results exist only in a bounded, per-service memory cache.
  const transient=new Map()
  const temporaryGroups=new WeakMap()
  function temporaryIds(row){
    if(!temporaryGroups.has(row))temporaryGroups.set(row,groupIds(row))
    return temporaryGroups.get(row)
  }
  const snapshots=recommendations?mixes.map(m=>mixSnapshot(db,username,m)):[]
  const temporaryRows=[transient,...snapshots.map(m=>m.rows)]
  const temporaryRow=id=>temporaryRows.find(rows=>rows.has(id))?.get(id)
  const query='SELECT t.*,r.extra,a.added FROM lx_tracks t LEFT JOIN lx_identifiers r ON r.id=t.id LEFT JOIN lx_added a ON a.id=t.id'
  const addDate=db.prepare('INSERT OR IGNORE INTO lx_added VALUES(?,?)')
  const allLX=db.prepare(query)
  const playedIds=db.prepare('SELECT id FROM lx_tracks WHERE id IN (SELECT value FROM json_each(?))')
  const selectedLX=db.prepare(query+' WHERE t.id IN (SELECT value FROM json_each(?))')
  const listedLX=db.prepare(query+' WHERE t.id IN (SELECT j.value FROM playlists p,json_each(p.entries) j WHERE p.id=?)')
  const queuedLX=db.prepare(query+' WHERE t.id IN (SELECT j.value FROM discovery_queue q,json_each(q.ids) j WHERE q.slot=1)')
  const findLX=db.prepare(query+' WHERE t.id=?')
  let browse,albumIndex
  const groups=()=>albumIndex??=createAlbumIndex(db,query,groupIds,trackId)
  const putRefs=db.prepare('INSERT INTO lx_identifiers VALUES(?,?) ON CONFLICT(id) DO UPDATE SET extra=excluded.extra')
  const putLX=db.prepare('INSERT OR IGNORE INTO lx_tracks VALUES(?,?,?,?,?,?,?)')
  const putStar=db.prepare('INSERT OR IGNORE INTO stars VALUES(?,?)')
  const delStar=db.prepare('DELETE FROM stars WHERE id=?')
  const listStars=db.prepare('SELECT id,at FROM stars ORDER BY at DESC,rowid DESC')
  const selectedStars=db.prepare('SELECT id,at FROM stars WHERE id IN (SELECT value FROM json_each(?))')
  const sourceId=key=>/^(?:plsearch:)?wy:(\d{1,20})(?::|$)/.exec(key)?.[1]||null
  const getSource=db.prepare('SELECT importKey FROM playlists WHERE id=?')
  const playlistSourceId=id=>sourceId(getSource.get(id)?.importKey)
  const getList=db.prepare('SELECT * FROM playlists WHERE id=?')
  const putList=db.prepare('INSERT INTO playlists VALUES(?,?,?,?,?,?,?,?)')
  const editList=db.prepare('UPDATE playlists SET name=?,comment=?,shared=?,changed=?,entries=? WHERE id=?')
  const dropList=db.prepare('DELETE FROM playlists WHERE id=?')
  const allLists=db.prepare('SELECT * FROM playlists ORDER BY rowid')
  const seen=db.prepare('SELECT id FROM playlists WHERE importKey=?')
  function atomic(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const result=fn();db.exec('COMMIT');return result}
    catch(err){db.exec('ROLLBACK');throw err}
  }
  const likedSync=likedSyncStore(db,atomic)
  function add(name,ids,fingerprint=null){
    const id='pl-'+randomUUID(),date=now()
    putList.run(id,nameOf(name),'',0,date,date,JSON.stringify(ids),fingerprint)
    return id
  }
  function trackId(t){
    const id='lx-'+digest([t.source,t.sourceId])
    if(t.source==='kg'&&t.refs?.hash){
      const prev=readTrack(findLX.get(id))||temporaryRow(id)
      if(prev?.refs?.hash&&t.refs.hash!==prev.refs.hash)return 'lx-'+digest([t.source,t.sourceId,t.refs.hash])
    }
    return id
  }
  function storeTrack(t,id,stats){
    const before=readTrack(findLX.get(id))
    if(!before){
      const change=putLX.run(id,t.source,t.sourceId,t.title,t.artist||'未知歌手',t.album||'',t.duration||0)
      if(change.changes)addDate.run(id,now())
      if(stats)stats.tracks+=change.changes
    }
    if(t.refs||t.alts){
      const extra=JSON.stringify({...before?.refs,...refsForStorage({...before,...t})})
      if(before?.extra!==extra)putRefs.run(id,extra)
    }
    return id
  }
  function importLists(lists){
    const stats={created:0,skipped:0,entries:0,tracks:0,starred:0}
    return atomic(()=>{
      for(const list of lists){
        const ids=list.tracks.map(t=>storeTrack(t,trackId(t),stats))
        const fingerprint=digest([list.name,!!list.favorite,ids])
        if(seen.get(fingerprint)){stats.skipped++;continue}
        const date=now()
        list.tracks.forEach((t,i)=>{
          if(list.favorite)stats.starred+=putStar.run(ids[i],date).changes
        })
        add(list.name,ids,fingerprint)
        stats.created++;stats.entries+=ids.length
      }
      return stats
    })
  }
  function saveSearchedPlaylist(key,{name,tracks}){
    return atomic(()=>{
      const ids=playlistEntries(key,tracks.map(t=>storeTrack(t,trackId(t))))
      if(!seen.get(key))add(name,ids,key)
      else db.prepare('UPDATE playlists SET entries=?,changed=? WHERE importKey=?').run(JSON.stringify(ids),now(),key)
      likedSync.imported(name,key,JSON.stringify(ids))
      return true
    })
  }
  function previewPlaylist(tracks){
    const rows=tracks.map(t=>({...t,id:trackId(t)}))
    registerTracks(rows)
    return rows
  }
  const netease={
    load:prefix=>db.prepare('SELECT id,entries,importKey FROM playlists WHERE importKey GLOB ?').get(prefix+'*'),
    save:({prefix,before,name,hits,assemble})=>atomic(()=>{
      const sourceId=prefix.split(':')[1]
      if(subscriptions.has(sourceId))return false
      const current=netease.load(prefix)
      if(current?.id!==before?.id||current?.entries!==before?.entries||current?.importKey!==before?.importKey)return false
      const ids=hits.map(({track})=>storeTrack(track,trackId(track)))
      const {entries,importKey}=assemble(ids)
      if(before)db.prepare('UPDATE playlists SET entries=?,importKey=?,changed=? WHERE id=?').run(entries,importKey,now(),before.id)
      else{
        const date=now()
        putList.run('pl-'+randomUUID(),nameOf(name),'',0,date,date,entries,importKey)
      }
      likedSync.imported(name,importKey,JSON.stringify(ids))
      return true
    })
  }
  function resolve(id,local){
    const row=readTrack(findLX.get(id))||temporaryRow(id)
    return row?(lxSong(row,sourceIndex(local)).fileId??null):null
  }
  function registerTracks(rows){
    if(!Array.isArray(rows))return
    for(const t of rows){
      if(!validPlatform(t?.source)||!t.sourceId||!t.title)continue
      const id=t.id||trackId(t)
      const row={...t,id}
      transient.delete(id)
      transient.set(id,row)
      if(transient.size>3000)transient.delete(transient.keys().next().value)
    }
  }
  function handle(action,p,local,method,scope,viaScript=false,charts=[],display,dailyRows,settings=defaultRecommendations){
    if(display)charts=action==='getPlaylists'&&!display.includeChartsInPlaylists?[]:
      charts.filter(c=>!c.id.startsWith('chart-')||display.enabledCharts.includes(c.id))
    const get=k=>p.get(k)||''
    const multi=k=>[...p.getAll(k),...p.getAll(k+'[]')]
    if(['ping','stream','download','getUser','getLicense','probe','lxProbe'].includes(action))return null
    function scrobble(){
      const ids=multi('id')
      valid(ids.length&&ids.length<=50000)
      // Saved tracks always keep their own ID, even when a local file matches.
      const songs=playedIds.all(JSON.stringify(ids))
      const pending=new Set(ids)
      for(const song of songs)pending.delete(song.id)
      if(!pending.size)return history.handle(action,p,songs,undefined,method)

      const selected=new Map()
      for(const id of pending){
        const row=temporaryRow(id)
        if(row)selected.set(id,row)
      }
      for(const chart of charts||[])for(const t of chart.tracks||[]){
        if(!validPlatform(t?.source)||!t.sourceId||!t.title)continue
        const id=t.id||trackId(t)
        if(pending.has(id))selected.set(id,{...t,id,added:t.added||chart.updated||now()})
      }
      // Only temporary hits need binding. The target file must still exist
      // in the caller's catalog before discovery can count or announce it.
      const index=selected.size&&sourceIndex(local),links=new Map()
      for(const [id,row] of selected){
        const file=index(row)
        const linked=viaScript?viaScript(row,file):file
        songs.push(row)
        pending.delete(id)
        if(linked?.id)links.set(id,linked.id)
      }
      const targets=new Set(links.values())
      if(pending.size||targets.size){
        for(const song of local)if(pending.has(song.id)||targets.has(song.id))songs.push(song)
      }
      if(!links.size)return history.handle(action,p,songs,undefined,method)

      for(const song of songs)targets.delete(song.id)
      const available=targets.size?songs.concat(playedIds.all(JSON.stringify([...targets]))):songs
      const params=new URLSearchParams(p)
      params.delete('id')
      params.delete('id[]')
      for(const id of ids)params.append('id',links.get(id)||id)
      return history.handle(action,params,available,undefined,method)
    }
    function work(){
      if(action==='scrobble'&&!scope)return scrobble()
      if(action==='getScanStatus'&&!scope)return {scanStatus:{scanning:false,count:scanCount(local,charts,display?.dedupeTracks===true)}}
      const stationResult=radio(action,p)
      if(stationResult)return stationResult
      const idx=sourceIndex(local)
      const wanted=new Set(['id','songId','songIdToAdd','artistId','albumId'].flatMap(multi))
      const selected=new Map()
      const groupDetail=!scope&&(action==='getAlbum'||action==='getArtist')
      const listId=get('playlistId')||get('id')
      if(['createPlaylist','updatePlaylist','deletePlaylist'].includes(action)&&
         (isMix(get('playlistId'))||isMix(get('id'))))issue(50,'自动推荐歌单为只读')
      const requested=settings.enabled&&(viaScript||local.length)&&
        (action==='getPlaylists'||(action==='getPlaylist'&&isMix(listId)))
      const time=requested?Date.now():0
      const active=requested?snapshots.filter(m=>action==='getPlaylists'||m.id===listId).map(m=>m.request(time,settings)):[]
      const generate=active.some(m=>!m.current)
      if(action==='getPlaylists'&&!scope&&!generate){
        summary??=playlistSummaryCache(db,username,allLists,selectedLX,readTrack)
        const extra=active.flatMap(m=>m.ids())
        // Charts prefer their own duration. Only a chart without timings
        // needs the fallback duration of matching saved tracks.
        for(const chart of charts||[]){
          if(!chart.tracks?.some(t=>t.duration))for(const t of chart.tracks||[])extra.push(t.id)
        }
        const {lists,rows}=summary(extra)
        const available=viaScript||local.length?new Map(local.map(t=>[t.id,t])):rows
        function resolveSummary(row){
          const file=local.length?idx(row):null
          const linked=viaScript?viaScript(row,file):file
          available.set(row.id,{id:row.id,duration:linked?.duration||row.duration||0,
            coverArt:linked?.coverArt,fileId:linked?.id,onlinePlayable:linked?.onlinePlayable})
        }
        if(available!==rows)for(const row of rows.values())resolveSummary(row)
        for(const mix of active)for(const row of mix.rows.values())if(!available.has(row.id))resolveSummary(row)
        const result=lists.map(row=>playlist(row,false,available))
        for(const mix of active){
          const playlist=mix.render(available,false)
          if(playlist)result.push(playlist)
        }
        for(const chart of charts||[])result.push(chartPlaylist(chart,false,available))
        return {playlists:{playlist:result}}
      }
      const grouped=!scope&&['getArtists','getIndexes','getAlbumList','getAlbumList2'].includes(action)
      const ranked=grouped&&action.startsWith('getAlbumList')&&['recent','frequent','highest'].includes(get('type'))
      const paging=(grouped||((action==='search2'||action==='search3')&&!get('query')))&&
        !scope?.selected&&!scope?.rows?.length&&!scope?.playable&&['','0','1','-1'].includes(get('musicFolderId'))
      const pageKey=paging&&{binding:viaScript?.browseKey??viaScript,local,charts,
        dedupe:display?.dedupeTracks===true,suffix:display?.titleSuffix??showTitleSuffix()}
      function renderPage(index){
        function read(ids,extra){
          if(!ids.length)return []
          const json=JSON.stringify(ids)
          const rows=new Map(selectedLX.all(json).map(row=>[row.id,lxSong(readTrack(row),idx,viaScript,display?.titleSuffix)]))
          return history.decorate(ids.map(id=>rows.get(id)||extra.get(id)),json)
        }
        if(grouped){
          const stars=new Map(listStars.all().map(r=>[r.id,r.at]))
          const result=ranked?history.handle(action,p,read(browse.rankedIds(index),index.extra),stars,method):
            browseGroups(index,action,get,stars)
          const view=result.albumList||result.albumList2
          if(ranked&&charts.length&&!view.album.length&&get('type')!=='highest'){
            const target=charts.find(c=>c.id===(get('type')==='frequent'?'chart-kw-hot':'chart-kw-soar'))||charts[0]
            const ids=new Set((target.tracks||[]).map(t=>t.id))
            const matches=Array.from(index.bySong.keys()).filter(id=>ids.has(id))
            const pool=read(matches,index.extra).filter(song=>song.coverArt)
            if(pool.length){
              const fallback=catalog(pool,action,k=>k==='type'?'newest':get(k),stars)
              view.album=(fallback.albumList||fallback.albumList2).album
            }
          }
          const items=view?view.album:(result.artists||result.indexes).index.flatMap(g=>g.artist)
          for(const item of items)if(stars.has(item.id))item.starred=stars.get(item.id)
          return history.decorateRatings(action,result)
        }
        const result=browsePage(index,action,get,read)
        const items=Object.values(Object.values(result)[0]).flat()
        const stars=new Map(selectedStars.all(JSON.stringify(items.map(r=>r.id))).map(r=>[r.id,r.at]))
        for(const item of items)if(stars.has(item.id))item.starred=stars.get(item.id)
        return result
      }
      if(paging){
        browse??=createBrowsePages(db)
        const hit=browse.find(pageKey)
        if(hit)return renderPage(hit)
      }
      if(scope){
        for(const t of scope.rows){
          if(!validPlatform(t.source)||!t.sourceId||!t.title)continue
          const id=trackId(t)
          const row={...t,id}
          selected.set(id,row)
          transient.delete(id)
          transient.set(id,row)
          if(transient.size>3000)transient.delete(transient.keys().next().value)
        }
      }else if(detailActions.has(action)||saveActions.has(action)){
        const matchGroup=[...wanted].some(id=>id.startsWith('lxa-')||id.startsWith('lxr-'))
        for(const rows of temporaryRows)for(const [id,t] of rows){
          if(rows!==transient&&temporaryRow(id)!==t)continue
          let hit=wanted.has(id)
          if(!hit&&matchGroup){
            const song=temporaryIds(t)
            hit=wanted.has(song.artistId)||wanted.has(song.albumId)
          }
          if(!hit)continue
          if(saveActions.has(action))storeTrack(t,id)
          else selected.set(id,t)
        }
      }
      const discoverActions=new Set(['getScanStatus','getSimilarSongs','getSimilarSongs2','getTopSongs','getRandomSongs','getAlbumList','getAlbumList2','getAlbum','getArtists','getArtist','getArtistInfo','getArtistInfo2','getIndexes','search','search2','search3','getSong'])
      if(!groupDetail&&Array.isArray(charts)&&charts.length){
        const currentListId=get('playlistId')||get('id')
        const includeAll=discoverActions.has(action)
        for(const chart of charts){
          const stamp=chart.updated||now()
          for(const t of chart.tracks||[]){
            if(!validPlatform(t?.source)||!t.sourceId||!t.title)continue
            const id=t.id||trackId(t)
            const row={...t,id,added:t.added||stamp}
            if(includeAll||(action==='getPlaylist'&&currentListId===chart.id)){
              if(!selected.has(id))selected.set(id,row)
            }else if(detailActions.has(action)||saveActions.has(action)){
              if(wanted.has(id)){
                if(saveActions.has(action))storeTrack(row,id)
                else selected.set(id,row)
              }
            }
          }
        }
      }
      const cached=action==='getPlaylist'&&active.length&&!generate?JSON.stringify(active[0].ids()):null
      if(active.length){
        const candidates=cached?active[0].rows.values():
          dailyRows?.(settings)??(settings.includeCharts?charts||[]:[]).flatMap(chart=>chart.tracks||[])
        for(const t of candidates){
          if(t.id&&t.sourceId&&t.title&&validPlatform(t.source)&&!selected.has(t.id))selected.set(t.id,t)
        }
      }
      const renameOnly=p.has('name')&&!p.has('songId')&&!p.has('songId[]')
      function savedTracks(){
        if(groupDetail){
          const id=get('id')
          return id.startsWith(action==='getAlbum'?'lxa-':'lxr-')?
            groups().detail(id,selected,charts||[],display?.dedupeTracks===true):[]
        }
        // One narrow query keeps a small playlist or queue independent of the
        // rest of the collection. New mixes share one full read.
        if(action==='getPlayQueue'||action==='getPlayQueueByIndex')return queuedLX.all()
        if(cached)return selectedLX.all(cached)
        if(action==='getPlaylist'&&!generate){
          if(charts?.some(c=>c.id===listId))return selectedLX.all(JSON.stringify([...selected.keys()]))
          return listedLX.all(listId)
        }
        if(action==='createPlaylist'&&listId&&renameOnly)return listedLX.all(listId)
        if(['savePlayQueue','savePlayQueueByIndex','createPlaylist','updatePlaylist'].includes(action))
          return selectedLX.all(JSON.stringify([...wanted]))
        return allLX.all()
      }
      const saved=savedTracks().map(readTrack)
      const known=new Map(saved.map(row=>[row.id,row]))
      // Keep the provider's exact-match order, but use the owner's metadata
      // when a search result is already saved. Local files still come first.
      const shown=scope&&selected.size?
        [...selected.values()].map(row=>known.get(row.id)||row).concat(saved.filter(row=>!selected.has(row.id))):
        saved.concat([...selected.values()].filter(row=>!known.has(row.id)))
      let songs=local.concat(shown.map(row=>{
        const song=lxSong(row,idx,viaScript,display?.titleSuffix)
        if(scope&&selected.has(row.id))song.remoteHit=true
        return song
      }))
      if(scope?.selected&&scope.selected!=='local')songs=songs.filter(s=>s.source===scope.selected)
      if(scope?.playable)songs=songs.filter(s=>!s.id.startsWith('lx-')||s.fileId||s.onlinePlayable)
      if(display?.dedupeTracks===true&&browseActions.has(action))songs=dedupeSongs(songs)
      if(paging)return renderPage(browse.build(pageKey,songs,known))
      songs=history.decorate(songs,cached)
      const tracks=new Map(songs.map(s=>[s.id,s]))
      const stars=new Map((cached?selectedStars.all(cached):listStars.all()).map(r=>[r.id,r.at]))
      function recommendationsForUser(detail){
        if(generate){
          for(const id of known.keys())selected.delete(id)
          const pickMix=mixPicker(songs,stars,username,settings)
          for(const mix of active)if(!mix.current)mix.generate(pickMix,selected)
          // A still-current mix may contain tracks no longer in the pool.
          // Resolve them only after ranking to keep them out of the new mix.
          for(const mix of active)if(mix.current)for(const row of mix.rows.values()){
            if(!tracks.has(row.id))tracks.set(row.id,lxSong(row,idx,viaScript,display?.titleSuffix))
          }
        }
        return active.map(m=>m.render(tracks,detail)).filter(Boolean)
      }
      function playlist(row,detail,available=tracks){
        const {id,name,comment,shared,created,changed}=row
        let duration=0,coverArt=row.coverArt
        const ids=Array.isArray(row.entries)?row.entries:playlistEntries(row.importKey,JSON.parse(row.entries))
        const entry=[]
        for(const k of ids){
          const track=available.get(k)
          duration+=track?.duration||0
          if(!coverArt&&track?.coverArt)coverArt=track.coverArt
          if(detail)entry.push(track?publicSong(track):{id:k,title:k.startsWith('svc-')?'授权曲库文件不可用':'本地文件不可用',isDir:false,type:'music',duration:0})
        }
        if(coverArt?.startsWith('lx-')&&sourceId(row.importKey))coverArt=id
        return {id,name,owner:username,comment,public:!!shared,created,changed,songCount:ids.length,duration,...(coverArt?{coverArt}:{}),...(detail?{entry}:{})}
      }
      function chartPlaylist(chart,detail,available=tracks){
        const totalDuration=(chart.tracks||[]).reduce((sum,t)=>sum+(t.duration||0),0)
        const base=playlist({
          id:chart.id,name:chart.name,comment:chart.comment,shared:0,
          created:chart.updated,changed:chart.updated,
          entries:(chart.tracks||[]).map(t=>t.id),
          coverArt:chart.id
        },detail,available)
        return {...base,duration:totalDuration||base.duration}
      }
      const getById=id=>requireItem(getList.get(id))
      const checkIds=ids=>{valid(ids.length<=50000);for(const id of ids)requireItem(tracks.has(id))}
      function operation(){
        if(listId.startsWith('chart-')&&['createPlaylist','updatePlaylist','deletePlaylist'].includes(action))issue(50,'排行榜为自动歌单')
        // A transient search result can disappear after a restart. Count the
        // underlying library file without inserting a new record on playback.
        let params=p
        if(action==='scrobble'&&selected.size){
          params=new URLSearchParams(p)
          params.delete('id')
          params.delete('id[]')
          for(const id of multi('id')){
            const linked=tracks.get(id)?.fileId
            params.append('id',linked&&!known.has(id)?linked:id)
          }
        }
        const hasCharts=Array.isArray(charts)&&charts.length>0
        if(hasCharts&&action==='getRandomSongs'){
          const onlineSongs=songs.filter(s=>s.id.startsWith('lx-')&&s.coverArt)
          if(onlineSongs.length){
            const picked=history.handle(action,params,onlineSongs,stars,method)
            if(picked)return picked
          }
        }
        const discovered=history.handle(action,params,songs,stars,method)
        if(discovered){
          if(hasCharts&&(action==='getAlbumList'||action==='getAlbumList2')){
            const key=action==='getAlbumList'?'albumList':'albumList2'
            const albumType=get('type')
            if((albumType==='frequent'||albumType==='recent')&&!(discovered[key]?.album?.length)){
              const targetChart=charts.find(c=>c.id===(albumType==='frequent'?'chart-kw-hot':'chart-kw-soar'))||charts[0]
              const ids=new Set((targetChart?.tracks||[]).map(t=>t.id))
              const pool=songs.filter(s=>ids.has(s.id)&&s.coverArt)
              if(pool.length){
                const clone=new URLSearchParams(p)
                clone.set('type','newest')
                return catalog(pool,action,k=>clone.get(k)||'',stars)
              }
            }
          }
          return discovered
        }
        if(hasCharts&&(action==='getAlbumList'||action==='getAlbumList2')&&get('type')==='random'){
          const pool=songs.filter(s=>s.id.startsWith('lx-')&&s.coverArt)
          if(pool.length)return catalog(pool,action,get,stars)
        }
        switch(action){
          case 'star':case 'unstar':{
            const songIds=multi('id'), artists=multi('artistId'), albums=multi('albumId')
            const ids=[...new Set([...songIds,...artists,...albums])]
            valid(ids.length&&ids.every(Boolean))
            if(action==='star'){
              const a=new Set(songs.map(s=>s.artistId)),b=new Set(songs.map(s=>s.albumId))
              requireItem(songIds.every(k=>tracks.has(k)||a.has(k)||b.has(k))&&artists.every(k=>a.has(k))&&albums.every(k=>b.has(k)))
              const date=now()
              for(const id of ids)putStar.run(id,date)
            }else for(const id of ids)delStar.run(id)
            for(const id of ids)likedSync.manual(id,action==='star')
            return {}
          }
          case 'getPlaylists':{
            let orderRows=[]
            try{orderRows=db.prepare('SELECT sourceId,position FROM playlist_order WHERE username=?').all(username)}catch{}
            const lists=sortPlaylistsByOrder(allLists.all(),orderRows).map(r=>playlist(r,false))
            lists.push(...recommendationsForUser(false))
            if(Array.isArray(charts))lists.push(...charts.map(c=>chartPlaylist(c,false)))
            return {playlists:{playlist:lists}}
          }
          case 'getPlaylist':{
            if(isMix(listId))return {playlist:requireItem(recommendationsForUser(true)[0])}
            const chart=Array.isArray(charts)?charts.find(c=>c.id===listId):null
            if(chart)return {playlist:chartPlaylist(chart,true)}
            return {playlist:playlist(getById(listId),true)}
          }
          case 'createPlaylist':{
            const ids=multi('songId')
            checkIds(ids)
            let id=listId
            if(id){
              const r=getById(id)
              editList.run(p.has('name')?nameOf(get('name')):r.name,r.comment,r.shared,now(),renameOnly?r.entries:JSON.stringify(playlistEntries(r.importKey,ids)),id)
            }else id=add(get('name'),ids)
            return {playlist:playlist(getById(id),true)}
          }
          case 'updatePlaylist':{
            const r=getById(listId),old=playlistEntries(r.importKey,JSON.parse(r.entries))
            const remove=new Set(multi('songIndexToRemove').map(i=>{
              valid(/^\d+$/.test(i)&&Number(i)<old.length)
              return Number(i)
            }))
            const extra=multi('songIdToAdd')
            checkIds(extra)
            const entries=playlistEntries(r.importKey,old.filter((_,i)=>!remove.has(i)).concat(extra))
            valid(entries.length<=50000)
            const name=p.has('name')?nameOf(get('name')):r.name
            const comment=p.has('comment')?clean(get('comment')):r.comment
            valid(comment.length<=4096)
            if(p.has('public'))valid(['true','false','1','0'].includes(get('public')))
            const shared=p.has('public')?Number(['1','true'].includes(get('public'))):r.shared
            editList.run(name,comment,shared,now(),remove.size||extra.length?JSON.stringify(entries):r.entries,listId)
            return {}
          }
          case 'deletePlaylist':
            getById(listId);dropList.run(listId);return {}
          default:return catalog(songs,action,get,stars)
        }
      }
      function mark(obj){
        if(!obj||typeof obj!=='object')return
        if(stars.has(obj.id))obj.starred=stars.get(obj.id)
        for(const val of Object.values(obj))if(val&&typeof val==='object')mark(val)
      }
      const result=operation()
      if(stars.size)mark(result)
      return history.decorateRatings(action,result)
    }
    try{
      if(mutations.has(action)){valid(method!=='HEAD');return atomic(work)}
      return work()
    }catch(err){
      if(err.apiCode)return {error:{code:err.apiCode,message:err.message}}
      throw err
    }
  }
  function identify(id){
    const saved=readTrack(findLX.get(id))
    const row=saved||temporaryRow(id)
    if(!row)return null
    const alts=saved?fallbackFill.alternatives(row):storedFallbackTracks(row)
    return {id:row.id,source:row.source,sourceId:row.sourceId,title:row.title,artist:row.artist,
      album:row.album,duration:row.duration,refs:row.refs,...(alts.length?{alts}:{})}
  }
  // Exclude transient searches and include only platform records that the user saved.
  const adapterRows=db.prepare(query+" WHERE length(t.source) BETWEEN 1 AND 16 AND t.source NOT GLOB '*[^a-z0-9_-]*' AND t.source NOT IN ('__proto__','constructor','prototype') ORDER BY t.rowid LIMIT 5001")
  function coverFor(id,local){
    if(!id)return null
    if(id.startsWith('lx-'))return identify(id)
    if(isMix(id)){
      const cover=snapshots.find(m=>m.id===id)?.cover()
      return cover?.startsWith('lx-')?identify(cover):null
    }
    if(id.startsWith('pl-')){
      const row=getList.get(id)
      if(!row)return null
      for(const k of JSON.parse(row.entries)){
        if(k.startsWith('lx-')){const t=identify(k);if(t)return t}
      }
      return null
    }
    if(id.startsWith('lxa-')||id.startsWith('lxr-')){
      const saved=groups().cover(id)
      if(saved)return readTrack(saved)
      for(const row of transient.values()){
        const {albumId,artistId}=temporaryIds(row)
        if(id===albumId||id===artistId)return row
      }
    }
    return null
  }
  const backup=collectionBackup(db,atomic,()=>transient.clear())
  const subscriptions=collectionSubscriptions(db,username,atomic,trackId,likedSync.onPublish)
  let summary
  const scanCount=createScanCounter(db,trackId)
  function dashboardCounts(day){
    const totals=db.prepare(`SELECT (SELECT COUNT(*) FROM playlists) AS playlists,
      (SELECT COUNT(*) FROM lx_tracks) AS tracks,
      (SELECT COUNT(*) FROM playlist_subscriptions WHERE username=?) AS subscriptions,
      (SELECT COUNT(*) FROM playlist_subscriptions WHERE username=? AND json_extract(summary,'$.status') IN ('error','conflict')) AS taskErrors`).get(username,username)
    const reports=db.prepare(playTotals).all(JSON.stringify([username]),day-89,day,day)
    return {...totals,reports}
  }
  const fallbackFill=createFallbackFill(db,atomic,{findLX,readTrack,sharedFallbacks})
  return {fallbackFill,readFallbacks:fallbackReader(db),likedSync,backup,subscriptions,dashboardCounts,playlistCount:()=>db.prepare("SELECT COUNT(*) AS n FROM playlists").get().n,handle,resolve,identify,registerTracks,previewPlaylist,saveSearchedPlaylist,playlistSourceId,coverFor,importLists,netease,adapterTracks:()=>adapterRows.all().map(readTrack),close:()=>db.close()}
}
