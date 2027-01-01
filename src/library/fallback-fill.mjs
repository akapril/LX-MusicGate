import {keyword} from '../providers/provider-search.mjs'
import {validPlatform} from '../shared/lx-platforms.js'
import {matchesFallbackTrack,matchesTrackMetadata,storedFallbackTracks,stripParens} from '../shared/track-match.js'
import {exportedTrack} from '../shared/account-backup.js'

function queryFor(row){
 if(!row?.title?.trim()||!row.artist?.trim()||row.artist==='未知歌手'||!(row.duration>0))return ''
 return keyword((stripParens(row.title)||row.title)+' '+(stripParens(row.artist)||row.artist))
}

// Playback may tolerate a missing collaborator. Permanent matches require all credits.
const credits=name=>stripParens(name).normalize('NFKC').split(/[、,;&/]|\s+(?:feat(?:uring)?|ft)\.?\s+/iu).filter(s=>s.trim()).length
function compatible(row,item){
 return validPlatform(item?.source)&&typeof item.sourceId==='string'&&/^[a-z0-9_.:-]{1,256}$/i.test(item.sourceId)&&
  row.duration>0&&Number.isSafeInteger(item.duration)&&item.duration>0&&
  matchesFallbackTrack(row,item)&&credits(row.artist)===credits(item.artist)
}
function candidates(row,rows,sources){
 const bySource=new Map()
 // Multi-platform searches put secondary results one level below their primary.
 for(const hit of rows){
  for(const item of [hit,...(Array.isArray(hit?.alts)?hit.alts:[])]){
   if(!sources.includes(item?.source)||!compatible(row,item))continue
   const {source,sourceId,title,artist,album='',duration}=item
   const previous=bySource.get(source)
   if(previous===null)continue
   if(previous&&(previous.sourceId!==sourceId||previous.refs.hash!==item.refs?.hash)){
    bySource.set(source,null)
    continue
   }
   const {refs}=exportedTrack({refs:JSON.stringify({...item.refs,_alts:undefined})})
   bySource.set(source,{source,sourceId,title,artist,album,duration,refs})
  }
 }
 return [...bySource.values()].filter(Boolean)
}

// Borrow only resolver identifiers. Never expose another account's labels,
// arbitrary refs, nested candidates, playback URLs or artwork.
const numeric=value=>typeof value==='string'&&/^[1-9]\d{0,23}$/.test(value)
const code=value=>typeof value==='string'&&/^[a-z0-9]{1,64}$/i.test(value)&&
 !/secret|token|pass(?:word)?|apikey|bearer|cookie|authorization/i.test(value)
const hash=value=>typeof value==='string'&&/^[a-f0-9]{32}$/i.test(value)?value.toUpperCase():null
function publicRefs({source,sourceId:id,refs}){
 if(source==='kw'&&numeric(id)&&(!refs?.rid||refs.rid===id))return {rid:id}
 if(source==='wy'&&numeric(id)&&(!refs?.wyId||refs.wyId===id))return {wyId:id}
 if(source==='tx'&&code(id)&&(!refs?.mid||refs.mid===id)){
  return {mid:id,...(numeric(refs?.numericId)?{numericId:refs.numericId}:{}),
   ...(code(refs?.mediaMid)?{mediaMid:refs.mediaMid}:{})}
 }
 if(source==='kg'){
  const key=hash(refs?.hash)
  if(key&&(numeric(id)||hash(id)===key))return {hash:key,...(numeric(refs.albumAudioId)?{albumAudioId:refs.albumAudioId}:{})}
 }
 if(source==='mg'&&code(id)&&(!refs?.copyrightId||refs.copyrightId===id)){
  return {copyrightId:id,...(code(refs?.contentId)?{contentId:refs.contentId}:{})}
 }
}
function borrowed(row,peers){
 if(!Array.isArray(peers)||!peers.length||!publicRefs(row)||row.artist==='未知歌手')return []
 const safe=[]
 for(const peer of peers){
  try{
   if(peer?.id!==row.id||peer.source!==row.source||peer.sourceId!==row.sourceId||
    !Number.isSafeInteger(peer.duration)||peer.duration<=0||!matchesTrackMetadata(row,peer)||
    credits(row.artist)!==credits(peer.artist))continue
   const extra=JSON.parse(peer.extra??'{}')
   if(!publicRefs({...peer,refs:extra})||row.source==='kg'&&hash(row.refs.hash)!==hash(extra.hash))continue
   for(const alts of [extra._alts,JSON.parse(peer.learned??'[]')]){
    if(!Array.isArray(alts))continue
    for(const item of alts){
     if(!compatible(row,item)||!compatible(peer,item))continue
     const refs=publicRefs(item)
     if(!refs)continue
     const {title,artist,album,duration}=row
     safe.push({source:item.source,sourceId:item.sourceId,title,artist,album,duration,refs})
    }
   }
  }catch{/* Ignore malformed peers without hiding valid siblings. */}
 }
 return candidates(row,safe,['kw','tx','kg','wy','mg'])
}

// Keep one membership snapshot. TEMP triggers watch local edits, while
// data_version includes commits by other connections. Learning never evicts it.
function membership(db){
 db.exec('CREATE TEMP TABLE fill_valid(slot INTEGER PRIMARY KEY)')
 for(const table of ['playlists','stars','discovery_stats']){
  for(const op of ['INSERT','UPDATE','DELETE']){
   db.exec('CREATE TEMP TRIGGER fill_'+table+'_'+op+' AFTER '+op+' ON main.'+table+
    ' BEGIN DELETE FROM fill_valid; END')
  }
 }
 const valid=db.prepare('SELECT slot FROM fill_valid')
 const mark=db.prepare('INSERT OR REPLACE INTO fill_valid VALUES(1)')
 const version=db.prepare('PRAGMA data_version')
 const list=db.prepare('SELECT entries FROM playlists WHERE id=?')
 const priority=[
  db.prepare('SELECT id FROM stars JOIN lx_tracks USING(id) ORDER BY at DESC,stars.rowid DESC LIMIT 500'),
  db.prepare('SELECT id FROM discovery_stats JOIN lx_tracks USING(id) WHERE plays>0 ORDER BY lastMs DESC,id LIMIT 500'),
  db.prepare('SELECT id FROM discovery_stats JOIN lx_tracks USING(id) WHERE plays>0 ORDER BY plays DESC,lastMs DESC,id LIMIT 500')
 ]
 let cached
 return playlistId=>{
  const revision=version.get().data_version
  if(cached?.id===playlistId&&cached.revision===revision&&valid.get())return cached.ids
  const ids=new Set()
  if(playlistId===''){
   const groups=priority.map(q=>q.all())
   for(let i=0;i<500&&ids.size<500;i++){
    for(const group of groups)if(group[i]&&ids.size<500)ids.add(group[i].id)
   }
  }else{
   const row=list.get(playlistId)
   if(!row)return null
   for(const id of JSON.parse(row.entries))if(id.startsWith('lx-'))ids.add(id)
  }
  mark.run()
  cached={id:playlistId,revision,ids}
  return ids
 }
}

export function createFallbackFill(db,atomic,{findLX,readTrack,sharedFallbacks}){
 db.exec('CREATE TABLE IF NOT EXISTS lx_fallbacks(id TEXT PRIMARY KEY REFERENCES lx_tracks(id) ON DELETE CASCADE,alts TEXT NOT NULL)')
 const lookup=db.prepare('SELECT alts FROM lx_fallbacks WHERE id=?')
 // Drive the indexed joins from the ordered selection, never from the entire library.
 const selected=db.prepare(`SELECT t.*,r.extra,f.alts AS learned FROM json_each(?) j
  CROSS JOIN lx_tracks t ON t.id=j.value LEFT JOIN lx_identifiers r ON r.id=t.id
  LEFT JOIN lx_fallbacks f ON f.id=t.id`)
 const write=db.prepare('INSERT INTO lx_fallbacks VALUES(?,?) ON CONFLICT(id) DO UPDATE SET alts=excluded.alts')
 const lists=db.prepare('SELECT id,name FROM playlists ORDER BY rowid')
 let members
 const selection=id=>(members??=membership(db))(id)
 function local(row,learned=lookup.get(row.id)?.alts){
  const saved=storedFallbackTracks(row)
  if(!learned)return saved
  return saved.concat(JSON.parse(learned).filter(alt=>compatible(row,alt)&&!saved.some(s=>s.source===alt.source)))
 }
 function shared(ids){
  try{
   const found=sharedFallbacks?.(ids)
   if(found instanceof Map)return found
  }catch{/* A peer lookup failure cannot block local playback. */}
 }
 function alternatives(row){
  const saved=local(row)
  return saved.length||!sharedFallbacks?saved:borrowed(row,shared([row.id])?.get(row.id))
 }
 function plan(playlistId,providers){
  const members=selection(playlistId)
  if(!members)return null
  const ids=[],missing=[]
  let total=0,covered=0
  function queue(row){
   if((!providers||providers.some(s=>s!==row.source))&&queryFor(row))ids.push(row.id)
  }
  for(const raw of selected.iterate(JSON.stringify([...members]))){
   total++
   const row=readTrack(raw)
   if(local(row,raw.learned).length)covered++
   else if(sharedFallbacks)missing.push(row)
   else queue(row)
  }
  if(missing.length){
   const peers=shared(missing.map(row=>row.id))
   for(const row of missing){
    if(borrowed(row,peers?.get(row.id)).length)covered++
    else queue(row)
   }
  }
  return {total,covered,ids}
 }
 function save(row,alts,check){
  return atomic(()=>{
   if(!check())return false
   const current=readTrack(findLX.get(row.id))
   if(!current||['source','sourceId','title','artist','album','duration'].some(k=>row[k]!==current[k])||
    JSON.stringify(row.refs)!==JSON.stringify(current.refs)||alternatives(current).length)return false
   write.run(row.id,JSON.stringify(alts))
   return true
  })
 }
 function remember(row,alt){
  if(!row?.id||row.alts?.length||!queryFor(row))return false
  const alts=candidates(row,[alt],[alt?.source])
  return alts.length>0&&save(row,alts,()=>true)
 }
 async function fill(playlistId,id,search,providers,allowed){
  const member=()=>selection(playlistId)?.has(id)
  if(!member())return 'skipped'
  const row=readTrack(findLX.get(id)),query=queryFor(row)
  if(!query||alternatives(row).length)return 'skipped'
  const sources=[...new Set(providers.filter(s=>validPlatform(s)&&s!==row.source))]
  if(!sources.length)return 'skipped'
  const rows=await search(query,sources)
  const alts=candidates(row,Array.isArray(rows)?rows:[],sources)
  if(!alts.length)return 'unmatched'
  return save(row,alts,()=>allowed()&&member())?'added':'skipped'
 }
 return {lists:()=>lists.all().map(({id,name})=>({id,name})),plan,fill,remember,alternatives}
}
