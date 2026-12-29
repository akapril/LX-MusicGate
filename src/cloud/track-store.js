import {cachedCharts,loadCharts} from './discovery.js'
import {searchAll} from './search.js'

const memTracks=new Map()

export function clearTrackCache(){
 memTracks.clear()
}
export function trackCacheSize(){
 return memTracks.size
}

export async function rememberTracks(rows,db){
 const valid=[]
 for(const r of rows){
  if(!r?.id)continue
  memTracks.delete(r.id)
  memTracks.set(r.id,r)
  if(memTracks.size>1000)memTracks.delete(memTracks.keys().next().value)
  valid.push(r)
 }
 if(db&&valid.length){
  const nowMs=Date.now()
  const stmt=db.prepare(`INSERT INTO meta_tracks(id,source,sourceId,title,artist,album,duration,refs,coverUrl,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(id) DO UPDATE SET refs=json_patch(meta_tracks.refs,excluded.refs),coverUrl=coalesce(excluded.coverUrl,meta_tracks.coverUrl),
   title=excluded.title,artist=excluded.artist,album=excluded.album,duration=excluded.duration,
   updatedAt=excluded.updatedAt`)
  try{
   await db.batch(valid.slice(0,40).map(r=>{
    const storeRefs=r.alts?.length?{...(r.refs||{}),_alts:r.alts}:(r.refs||{})
    return stmt.bind(
     String(r.id),String(r.source||''),String(r.sourceId||''),String(r.title||''),String(r.artist||''),
     String(r.album||''),Number(r.duration)||0,JSON.stringify(storeRefs),r.coverUrl||null,nowMs
    )
   }))
  }catch{}
 }
}

export async function findTrack(db,username,id){
 if(!id)return null
 if(memTracks.has(id))return memTracks.get(id)
 for(const c of cachedCharts()){
  const t=c.tracks.find(x=>x.id===id)
  if(t){memTracks.set(id,t);return t}
 }
 const saved=await db.prepare('SELECT * FROM user_tracks WHERE username=? AND id=?').bind(username,id).first()
 if(saved){
  const row={...saved,refs:JSON.parse(saved.refs||'{}')}
  memTracks.set(id,row)
  return row
 }
 const meta=await db.prepare('SELECT * FROM meta_tracks WHERE id=?').bind(id).first().catch(()=>null)
 if(meta){
  const parsed=JSON.parse(meta.refs||'{}')
  const {_alts,_pool,_priorPool,...refs}=parsed
  const row={...meta,refs,...(Array.isArray(_alts)&&_alts.length?{alts:_alts}:{})}
  memTracks.set(id,row)
  return row
 }
 const charts=await loadCharts(db)
 for(const c of charts){
  const t=c.tracks.find(x=>x.id===id)
  if(t){memTracks.set(id,t);return t}
 }
 return null
}

export async function saveTrackIfNeeded(db,username,row){
 if(!row?.id)return
 await db.prepare(`INSERT OR IGNORE INTO user_tracks(username,id,source,sourceId,title,artist,album,duration,refs,coverUrl,added) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  .bind(username,row.id,row.source,row.sourceId,row.title,row.artist,row.album||'',row.duration||0,JSON.stringify(row.refs||{}),row.coverUrl||null,new Date().toISOString()).run()
}

const lastPlayedByUser=new Map()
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
  for(const r of rows){const s=score(r);if(s>bestScore){bestScore=s;best=r}}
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
