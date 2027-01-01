import {playlistEntries} from '../shared/playlist-entries.js'
import {importLiked} from './liked-sync.js'
import {lyricScorer} from '../shared/lyrics.js'
import {cachedCharts,loadCharts} from './discovery.js'
import {refsForStorage} from '../shared/track-match.js'
import {searchAll} from './search.js'

const maxTracks=1000
const memTracks=new Map()
const sharedHits=new Map()
const pendingTracks=new Map()
let trackRevision=0
let catalogWrites=new WeakMap(),lastStamp=0
const lastPlayedByUser=new Map()
const trackKey=(username,id)=>JSON.stringify([username||'',id])

// Only shared provider and chart rows have an empty owner.
function cacheTrack(row,db,stamp=0){
 const key=trackKey(row.username,row.id)
 const prev=memTracks.get(key)
 if(!row.username&&prev?.db===db&&prev?.stamp>stamp)return prev.row
 memTracks.delete(key)
 memTracks.set(key,{row,db,stamp})
 if(memTracks.size>maxTracks)memTracks.delete(memTracks.keys().next().value)
 return row
}

export function evictUserTrack(username,id){
 trackRevision++
 const key=trackKey(username,id)
 pendingTracks.delete(key)
 memTracks.delete(key)
 sharedHits.delete(key)
 if(lastPlayedByUser.get(username)?.row.id===id)lastPlayedByUser.delete(username)
}

export function clearTrackCache(){
 trackRevision++
 catalogWrites=new WeakMap()
 pendingTracks.clear()
 memTracks.clear()
 sharedHits.clear()
 lastPlayedByUser.clear()
}
export function trackCacheSize(){
 return memTracks.size
}

// Stamp the start of the lookup, not its completion. A cache reset detaches
// running searches, and a slow D1 write must not replace a newer result.
export function beginCatalogRead(){
 lastStamp=Math.max(Date.now(),lastStamp+1)
 return {writes:catalogWrites,stamp:lastStamp}
}

const pageBytes=128*1024
const encoder=new TextEncoder()
function catalogPages(rows){
 const pages=[]
 let page=[],size=2
 for(const row of rows){
  const refs=refsForStorage(row)
  const fields=[String(row.id),String(row.source||''),String(row.sourceId||''),String(row.title||''),
   String(row.artist||''),String(row.album||''),Number(row.duration)||0,JSON.stringify(refs),row.coverUrl||null]
  let item=JSON.stringify(fields)
  let length=encoder.encode(item).byteLength
  // Keep the playable ID if an unusually large cover hint or set of
  // alternates would otherwise make the whole page fail.
  if(length+2>pageBytes){
   delete refs._alts
   fields[7]=JSON.stringify(refs)
   fields[8]=null
   item=JSON.stringify(fields)
   length=encoder.encode(item).byteLength
   if(length+2>pageBytes)continue
  }
  if(size+length+1>pageBytes&&page.length){
   pages.push('['+page.join(',')+']')
   page=[]
   size=2
  }
  page.push(item)
  size+=length+1
 }
 if(page.length)pages.push('['+page.join(',')+']')
 return pages
}

async function writeCatalog(db,pages,snapshot){
 const stmt=db.prepare(`INSERT INTO meta_tracks(id,source,sourceId,title,artist,album,duration,refs,coverUrl,updatedAt)
  SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
   json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),
   json_extract(value,'$[6]'),json_extract(value,'$[7]'),json_extract(value,'$[8]'),?
  FROM json_each(?) WHERE true
  ON CONFLICT(id) DO UPDATE SET refs=json_patch(meta_tracks.refs,excluded.refs),coverUrl=coalesce(excluded.coverUrl,meta_tracks.coverUrl),
   title=excluded.title,artist=excluded.artist,album=excluded.album,duration=excluded.duration,
   updatedAt=excluded.updatedAt WHERE excluded.updatedAt>=meta_tracks.updatedAt`)
 for(const page of pages){
  if(snapshot.writes!==catalogWrites)return
  await db.batch([stmt.bind(snapshot.stamp,page)])
 }
}

export async function rememberTracks(rows,db,snapshot=beginCatalogRead()){
 if(snapshot.writes!==catalogWrites)return false
 const valid=[]
 for(const row of rows){
  if(!row?.id||row.username)continue
  if(cacheTrack(row,db,snapshot.stamp)===row)valid.push(row)
 }
 if(db&&valid.length){
  const pages=catalogPages(valid)
  const pending=catalogWrites.get(db)||new Map()
  catalogWrites.set(db,pending)
  // The same IDs may have different cover hints, alternate versions or
  // recording metadata. Share writes only for identical public snapshots.
  const key=pages.join('\n')
  if(!pending.has(key)){
   const job=writeCatalog(db,pages,snapshot).catch(()=>{}).finally(()=>pending.delete(key))
   pending.set(key,job)
  }
  await pending.get(key)
 }
 return snapshot.writes===catalogWrites
}

function readTrack(row){
 const {_alts,_pool,_priorPool,...refs}=JSON.parse(row.refs||'{}')
 return {...row,refs,...(Array.isArray(_alts)&&_alts.length?{alts:_alts}:{})}
}

export async function findTrack(db,username,id){
 if(!id)return null
 const key=trackKey(username,id)
 const own=memTracks.get(key)
 if(own&&own.db===db)return own.row
 const catalog=memTracks.get(trackKey('',id))
 const shared=!catalog?.db||catalog.db===db?catalog?.row:null
 if(shared&&sharedHits.get(key)===db)return shared
 // Eviction detaches the whole batch, including any outstanding reads.
 const batch=pendingTracks.get(key)||new Map()
 if(batch.has(db))return batch.get(db)
 pendingTracks.set(key,batch)
 const current=()=>pendingTracks.get(key)===batch
 const read=loadTrack(db,username,id,shared,current).finally(()=>{
  batch.delete(db)
  if(!batch.size&&current())pendingTracks.delete(key)
 })
 batch.set(db,read)
 return read
}

async function loadTrack(db,username,id,shared,current){
 const cache=row=>current()?cacheTrack(row,db,row.updatedAt||0):row
 const saved=await db.prepare('SELECT * FROM user_tracks WHERE username=? AND id=?').bind(username,id).first()
 if(saved)return cache(readTrack({...saved,username}))
 // Remember only that this user fell back to the catalog, never a stale copy of it.
 const useShared=row=>{
  if(!current())return row
  sharedHits.set(trackKey(username,id),db)
  if(sharedHits.size>maxTracks)sharedHits.delete(sharedHits.keys().next().value)
  return row
 }
 if(shared)return useShared(shared)
 for(const c of cachedCharts()){
  const t=c.tracks.find(x=>x.id===id)
  if(t)return useShared(cache(t))
 }
 const meta=await db.prepare('SELECT * FROM meta_tracks WHERE id=?').bind(id).first().catch(()=>null)
 if(meta)return useShared(cache(readTrack(meta)))
 const charts=await loadCharts(db)
 for(const c of charts){
  const t=c.tracks.find(x=>x.id===id)
  if(t)return useShared(cache(t))
 }
 return null
}

// Fetch one set per page instead of issuing D1 requests for every list entry.
// Always load personal metadata first, even if a public version is in memory.
// Rebuild order and duplicates from the caller's original IDs.
export async function findTracks(db,username,ids,{warm=false}={}){
 const revision=trackRevision
 const found=new Map()
 const unique=[...new Set(ids)]
 const pageSize=256
 let charts
 for(let i=0;i<unique.length;i+=pageSize){
  const page=unique.slice(i,i+pageSize)
  const owned=await db.prepare('SELECT * FROM user_tracks WHERE username=? AND id IN (SELECT value FROM json_each(?))')
   .bind(username,JSON.stringify(page)).all()
  for(const row of owned.results)found.set(row.id,readTrack(row))
  const unresolved=[]
  for(const id of page){
   if(found.has(id))continue
   const cached=memTracks.get(trackKey('',id))
   if(cached&&(!cached.db||cached.db===db))found.set(id,cached.row)
   else unresolved.push(id)
  }
  if(!unresolved.length)continue
  const shared=await db.prepare('SELECT * FROM meta_tracks WHERE id IN (SELECT value FROM json_each(?))')
   .bind(JSON.stringify(unresolved)).all()
  for(const row of shared.results)found.set(row.id,readTrack(row))
  for(const id of unresolved){
   if(found.has(id))continue
   charts??=new Map((await loadCharts(db)).flatMap(c=>c.tracks.map(row=>[row.id,row])))
   if(charts.has(id))found.set(id,charts.get(id))
  }
 }
 // Warm a bounded part of the list without reviving evicted metadata.
 if(warm&&revision===trackRevision){
  for(const id of unique.slice(0,128)){
   const row=found.get(id)
   if(row?.username===username)cacheTrack(row,db)
  }
 }
 return found
}

// Store public snapshots and the referencing list in one D1 batch. Each
// page uses a single JSON binding to avoid one SQL parameter per column.
export async function persistTracks(db,username,tracks,statement,guard='',params=[],after=[]){
 const rows=[]
 for(const row of tracks.values()){
  if(row.username)continue
  rows.push([row.id,row.source,row.sourceId,row.title,row.artist,row.album||'',row.duration||0,
   JSON.stringify(refsForStorage(row)),row.coverUrl||null])
 }
 if(!rows.length&&!after.length)return statement.run()
 const insert=db.prepare(`INSERT OR IGNORE INTO user_tracks(username,id,source,sourceId,title,artist,album,duration,refs,coverUrl,added)
  SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
   json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),
   json_extract(value,'$[6]'),json_extract(value,'$[7]'),json_extract(value,'$[8]'),?
  FROM json_each(?) ${guard}`)
 const batch=[],added=new Date().toISOString()
 for(let i=0;i<rows.length;i+=128)batch.push(insert.bind(username,added,JSON.stringify(rows.slice(i,i+128)),...params))
 const results=await db.batch([...batch,statement,...after])
 for(const [id] of rows)evictUserTrack(username,id)
 return results[batch.length]
}

export async function saveTrackIfNeeded(db,username,row){
 if(!row?.id||row.username)return
 await db.prepare(`INSERT OR IGNORE INTO user_tracks(username,id,source,sourceId,title,artist,album,duration,refs,coverUrl,added) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  .bind(username,row.id,row.source,row.sourceId,row.title,row.artist,row.album||'',row.duration||0,JSON.stringify(refsForStorage(row)),row.coverUrl||null,new Date().toISOString()).run()
 evictUserTrack(username,row.id)
}

export function rememberPlayback(username,row){
 lastPlayedByUser.set(username,{row,at:Date.now()})
 if(lastPlayedByUser.size>64)lastPlayedByUser.delete(lastPlayedByUser.keys().next().value)
}

export async function findTrackByMeta(rawArtist,rawTitle,username=''){
 const artist=String(rawArtist||'').trim(),title=String(rawTitle||'').trim()
 if(!title)return null
 const stripMeta=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/[|｜].*$/u,' ').replace(/\s+/gu,' ').trim()
 const score=lyricScorer(artist,title)
 const pick=rows=>{
  let best=null,bestScore=-1
  for(const r of rows){
   if(r.username&&r.username!==username)continue
   const s=score(r)
   if(s>bestScore||(s===bestScore&&r.username&&!best?.username)){bestScore=s;best=r}
  }
  return bestScore>=12?best:(bestScore>=10&&!artist?best:null)
 }
 const recent=username?lastPlayedByUser.get(username):null
 if(recent&&Date.now()-recent.at<180000&&score(recent.row)>=12)return recent.row
 let match=pick(Array.from(memTracks.values(),entry=>entry.row))
 if(!match){
  for(const c of cachedCharts()){match=pick(c.tracks||[]);if(match)break}
 }
 if(!match){
  const q=(stripMeta(title)+' '+stripMeta(artist)).trim()
  if(q){
   const found=await searchAll(q,['kw','tx','kg']).catch(()=>[])
   match=pick(found)
  }
 }
 return match
}

// D1 batches are atomic. Resolve the existing ID inside the write so two
// simultaneous stars share one playlist even on databases without a unique key.
export async function saveSearchedPlaylist(db,user,revision,key,{name,tracks}){
 const allowed=user==='lx'?'':'(SELECT revision FROM account_users WHERE username=?) IS ?'
 const guard=allowed?'WHERE '+allowed:''
 const params=guard?[user,revision]:[]
 const date=new Date().toISOString(),entries=JSON.stringify(playlistEntries(key,tracks.map(t=>t.id)))
 const write=db.prepare('INSERT INTO user_playlists(id,username,name,comment,shared,created,changed,entries,importKey) '+
  'SELECT COALESCE((SELECT id FROM user_playlists WHERE username=? AND importKey=?),?),?,?,\'\',0,?,?,?,? '+guard+
  ' ON CONFLICT(id) DO UPDATE SET changed=excluded.changed,entries=excluded.entries')
  .bind(user,key,'pl-'+crypto.randomUUID(),user,name,date,date,entries,key,...params)
 const stars=await importLiked(db,user,name,key,tracks.map(t=>t.id),allowed||'1',params)
 const result=await persistTracks(db,user,new Map(tracks.map(t=>[t.id,t])),write,guard,params,stars)
 return !!(result.meta?.changes??result.changes)
}
