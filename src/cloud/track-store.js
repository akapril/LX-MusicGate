import {lyricScorer} from '../shared/lyrics.js'
import {cachedCharts,loadCharts} from './discovery.js'
import {refsForStorage} from '../shared/track-match.js'
import {searchAll} from './search.js'

const maxTracks=1000
const memTracks=new Map()
const sharedHits=new Map()
const pendingTracks=new Map()
let trackRevision=0
const lastPlayedByUser=new Map()
const trackKey=(username,id)=>JSON.stringify([username||'',id])

// Only shared provider and chart rows have an empty owner.
function cacheTrack(row,db){
 const key=trackKey(row.username,row.id)
 memTracks.delete(key)
 memTracks.set(key,{row,db})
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
 pendingTracks.clear()
 memTracks.clear()
 sharedHits.clear()
 lastPlayedByUser.clear()
}
export function trackCacheSize(){
 return memTracks.size
}

export async function rememberTracks(rows,db){
 const valid=[]
 for(const r of rows){
  if(!r?.id||r.username)continue
  valid.push(cacheTrack(r,db))
 }
 if(db&&valid.length){
  const nowMs=Date.now()
  const stmt=db.prepare(`INSERT INTO meta_tracks(id,source,sourceId,title,artist,album,duration,refs,coverUrl,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(id) DO UPDATE SET refs=json_patch(meta_tracks.refs,excluded.refs),coverUrl=coalesce(excluded.coverUrl,meta_tracks.coverUrl),
   title=excluded.title,artist=excluded.artist,album=excluded.album,duration=excluded.duration,
   updatedAt=excluded.updatedAt`)
  try{
   await db.batch(valid.slice(0,40).map(r=>{
    const storeRefs=refsForStorage(r)
    return stmt.bind(
     String(r.id),String(r.source||''),String(r.sourceId||''),String(r.title||''),String(r.artist||''),
     String(r.album||''),Number(r.duration)||0,JSON.stringify(storeRefs),r.coverUrl||null,nowMs
    )
   }))
  }catch{}
 }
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
 const cache=row=>current()?cacheTrack(row,db):row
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
export async function persistTracks(db,username,tracks,statement){
 const rows=[]
 for(const row of tracks.values()){
  if(row.username)continue
  rows.push([row.id,row.source,row.sourceId,row.title,row.artist,row.album||'',row.duration||0,
   JSON.stringify(refsForStorage(row)),row.coverUrl||null])
 }
 if(!rows.length)return statement.run()
 const insert=db.prepare(`INSERT OR IGNORE INTO user_tracks(username,id,source,sourceId,title,artist,album,duration,refs,coverUrl,added)
  SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
   json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),
   json_extract(value,'$[6]'),json_extract(value,'$[7]'),json_extract(value,'$[8]'),?
  FROM json_each(?)`)
 const batch=[],added=new Date().toISOString()
 for(let i=0;i<rows.length;i+=128)batch.push(insert.bind(username,added,JSON.stringify(rows.slice(i,i+128))))
 await db.batch([...batch,statement])
 for(const [id] of rows)evictUserTrack(username,id)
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
