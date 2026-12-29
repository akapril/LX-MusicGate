import {cachedCharts,loadCharts} from './discovery.js'
import {refsForStorage} from '../shared/track-match.js'
import {searchAll} from './search.js'

const maxTracks=1000
const memTracks=new Map()
const sharedHits=new Set()
const lastPlayedByUser=new Map()
const trackKey=(username,id)=>JSON.stringify([username||'',id])

// Only shared provider and chart rows have an empty owner.
function cacheTrack(row){
 const key=trackKey(row.username,row.id)
 memTracks.delete(key)
 memTracks.set(key,row)
 if(memTracks.size>maxTracks)memTracks.delete(memTracks.keys().next().value)
 return row
}

export function evictUserTrack(username,id){
 const key=trackKey(username,id)
 memTracks.delete(key)
 sharedHits.delete(key)
 if(lastPlayedByUser.get(username)?.row.id===id)lastPlayedByUser.delete(username)
}

export function clearTrackCache(){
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
  valid.push(cacheTrack(r))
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
 if(own)return own
 const shared=memTracks.get(trackKey('',id))
 if(shared&&sharedHits.has(key))return shared
 const saved=await db.prepare('SELECT * FROM user_tracks WHERE username=? AND id=?').bind(username,id).first()
 if(saved)return cacheTrack(readTrack({...saved,username}))
 // Remember only that this user fell back to the catalog, never a stale copy of it.
 const useShared=row=>{
  sharedHits.add(key)
  if(sharedHits.size>maxTracks)sharedHits.delete(sharedHits.values().next().value)
  return row
 }
 if(shared)return useShared(shared)
 for(const c of cachedCharts()){
  const t=c.tracks.find(x=>x.id===id)
  if(t)return useShared(cacheTrack(t))
 }
 const meta=await db.prepare('SELECT * FROM meta_tracks WHERE id=?').bind(id).first().catch(()=>null)
 if(meta)return useShared(cacheTrack(readTrack(meta)))
 const charts=await loadCharts(db)
 for(const c of charts){
  const t=c.tracks.find(x=>x.id===id)
  if(t)return useShared(cacheTrack(t))
 }
 return null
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
 const normMeta=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s()（）【】\[\]·・\-_,.，。!！?？'"“”‘’|｜《》]/gu,'')
 const stripMeta=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/[|｜].*$/u,' ').replace(/\s+/gu,' ').trim()
 const nt=normMeta(stripMeta(title))||normMeta(title),na=normMeta(stripMeta(artist))||normMeta(artist)
 const score=r=>{
  if(!r?.title)return -1
  const rt=normMeta(stripMeta(r.title))||normMeta(r.title),ra=normMeta(stripMeta(r.artist))||normMeta(r.artist)
  const titleHit=rt===nt?2:(rt.startsWith(nt)||nt.startsWith(rt)?1:0)
  if(!titleHit)return -1
  const artistHit=!na?1:(ra===na?3:(ra.includes(na)||na.includes(ra)?2:0))
   const exactBonus=normMeta(r.title)===normMeta(title)?1:0
   return artistHit*10+titleHit*2+exactBonus
 }
 const pick=rows=>{
  let best=null,bestScore=-1
  for(const r of rows){
   if(r.username&&r.username!==username)continue
   const s=score(r)
   if(s>bestScore||(s===bestScore&&r.username&&!best?.username)){bestScore=s;best=r}
  }
  return bestScore>=12?best:(bestScore>=10&&!na?best:null)
 }
 const recent=username?lastPlayedByUser.get(username):null
 if(recent&&Date.now()-recent.at<180000&&score(recent.row)>=12)return recent.row
 let match=pick(memTracks.values())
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
