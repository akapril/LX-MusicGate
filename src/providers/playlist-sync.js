import {createHash} from 'node:crypto'
import {matchNeteaseSlots,readPlaylistIndex,readPlaylistTracks} from './netease-core.js'

const limit=10000,batchSize=9
const digest=items=>createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0,32)
const sourceId=id=>typeof id==='string'&&/^\d{1,20}$/.test(id)
const localId=id=>typeof id==='string'&&/^[a-z0-9_.:-]{1,64}$/i.test(id)
const validSlots=(slots,n)=>Array.isArray(slots)&&slots.length===n&&slots.every(s=>s===null||localId(s))
const bitmap=slots=>slots.map(s=>s?'1':'0').join('')
const fail=code=>{throw Error(code)}

// Compatible with the manual import marker. Never silently adopt an edited list,
// even when the source or a previous checkpoint supplies all of the song IDs.
function verify(id,existing,saved){
 if(saved&&(!Array.isArray(saved.ids)||saved.ids.length>limit||!saved.ids.every(sourceId)||
   !validSlots(saved.slots,saved.ids.length)))fail('SYNC_INVALID')
 if(!existing)return null
 const marker=/^wy:(\d{1,20}):([a-f0-9]{32}):([a-f0-9]{32}):([01]{1,10000})$/.exec(existing.importKey)
 if(!marker||marker[1]!==id)fail('SYNC_EDITED')
 const [,,revision,signature,bits]=marker
 let entries
 try{entries=JSON.parse(existing.entries)}catch{fail('SYNC_EDITED')}
 if(!Array.isArray(entries)||entries.length>limit||!entries.every(localId)||digest(entries)!==signature)fail('SYNC_EDITED')
 let i=0
 const slots=Array.from(bits,bit=>bit==='1'?entries[i++]:null)
 if(i!==entries.length)fail('SYNC_EDITED')
 if(saved&&(digest(saved.ids)!==revision||bitmap(saved.slots)!==bits||digest(saved.slots.filter(Boolean))!==signature))fail('SYNC_EDITED')
 return {revision,slots}
}

// Only public metadata can be reused by a continuation. A new run, cold
// isolate or final batch always reads the upstream order before publishing.
const indexes=new Map()
async function freshIndex(id,readJson){
 let index,declared,unavailable='NETEASE_UNAVAILABLE'
 try{
  index=await readPlaylistIndex(id,async url=>{
   const data=await readJson(url)
   const pl=data?.playlist
   if(data?.code===404)unavailable='SYNC_MISSING'
   if(data?.code===403||Number(pl?.privacy||0)!==0)unavailable='SYNC_PRIVATE'
   if(!pl||unavailable!=='NETEASE_UNAVAILABLE')fail(unavailable)
   // Some detail-only replies omit trackIds. Reconstruct the order before
   // the shared metadata reader indexes tracks by ID and collapses repeats.
   const trackIds=pl.trackIds?.length?pl.trackIds:pl.tracks
   declared=Array.isArray(trackIds)?trackIds.length:0
   return {...data,playlist:{...pl,trackIds}}
  },200)
 }catch{fail(unavailable)}
 if(index.id!==id)fail('NETEASE_UNAVAILABLE')
 if(index.total>limit||declared>limit)fail('SYNC_TOO_LARGE')
 if(index.ids.length!==declared||index.ids.length!==index.total||!index.ids.every(sourceId))fail('SYNC_INCOMPLETE')
 if(!index.total)fail('SYNC_EMPTY')
 return {...index,revision:digest(index.ids)}
}

function reuse(ids,saved,manual){
 if(!saved&&manual&&manual.slots.length<=ids.length&&manual.revision===digest(ids.slice(0,manual.slots.length))){
  saved={ids:ids.slice(0,manual.slots.length),slots:manual.slots}
 }
 // A repeated source ID can have several historical local matches. Consume
 // those in order, reusing the first for additional copies in the new list.
 const previous=new Map()
 if(saved)for(const [i,slot] of saved.slots.entries()){
  if(!slot)continue
  const key=saved.ids[i]
  if(!previous.has(key))previous.set(key,{matches:[],next:0})
  previous.get(key).matches.push(slot)
 }
 return ids.map(key=>{
  const item=previous.get(key)
  return item?item.matches[item.next++]||item.matches[0]:null
 })
}

async function lookup(wanted,index,{readJson,search,keepNative=false,searchSources}){
 let failed=false,tracks
 try{
  tracks=await readPlaylistTracks(wanted,new Map(index.tracksById),async url=>{
   const detail=await readJson(url)
   if(!Array.isArray(detail?.songs))fail('NETEASE_UNAVAILABLE')
   return detail
  })
 }catch{fail('NETEASE_UNAVAILABLE')}
 const results=await matchNeteaseSlots(tracks,async(...args)=>{
  try{return await search(...args)}catch{failed=true;return []}
 },3,{keepNative,searchSources})
 if(failed)fail('NETEASE_UNAVAILABLE')
 return results
}

// Only the caller can allocate native track IDs. Checkpoints contain identifiers
// and positions, never search responses or cover URLs. The last result is the
// only one that can replace the visible playlist, in the caller's transaction.
export async function syncPlaylistBatch(id,{saved,pending,existing},{readJson,search,keepNative=false,searchSources}){
 if(!sourceId(id))fail('INVALID_PLAYLIST')
 const manual=verify(id,existing,saved)
 const start=pending?.offset??0
 if(pending&&(pending.id!==id||!Number.isSafeInteger(start)||start<=0))fail('SYNC_INVALID')
 const cached=pending&&indexes.get(id)
 const warm=cached&&cached.until>Date.now()&&cached.index.revision===pending.revision
 let index=warm?cached.index:await freshIndex(id,readJson)
 const {ids,revision,total}=index
 if(pending&&pending.revision!==revision)fail('SYNC_CHANGED')
 if(pending&&(start>=total||!validSlots(pending.slots,total)))fail('SYNC_INVALID')
 const slots=pending?pending.slots:reuse(ids,saved,manual)
 const attempted=new Set(ids.slice(0,start)),wanted=[]
 let offset=start
 for(;offset<total;offset++){
  const key=ids[offset]
  if(slots[offset]||attempted.has(key))continue
  if(wanted.length===batchSize)break
  attempted.add(key)
  wanted.push(key)
 }
 if(offset<total&&!warm){
  if(indexes.size>=8)indexes.delete(indexes.keys().next().value)
  indexes.set(id,{index,until:Date.now()+180000})
 }else if(offset===total&&warm){
  index=await freshIndex(id,readJson)
  if(index.revision!==revision)fail('SYNC_CHANGED')
 }
 const results=await lookup(wanted,index,{readJson,search,keepNative,searchSources})
 const hits=results.filter(Boolean)
 if(offset===total&&!hits.length&&!slots.some(Boolean))fail('SYNC_UNMATCHED')
 function finish(trackIds){
  if(!Array.isArray(trackIds)||trackIds.length!==hits.length||!trackIds.every(localId))fail('SYNC_INVALID')
  const matches=new Map()
  let n=0
  results.forEach((hit,i)=>{if(hit)matches.set(wanted[i],trackIds[n++])})
  const updated=slots.map((slot,i)=>slot||matches.get(ids[i])||null)
  const entries=updated.filter(Boolean),matched=entries.length
  if(offset<total){
   const processed=updated.reduce((count,slot,i)=>count+Number(!!slot||attempted.has(ids[i])),0)
   return {processed,matched,pending:{id,revision,offset,slots:updated},saved:null,entries:null,importKey:null}
  }
  return {processed:total,matched,pending:null,saved:{ids,slots:updated},entries:JSON.stringify(entries),
   importKey:'wy:'+id+':'+revision+':'+digest(entries)+':'+bitmap(updated)}
 }
 return {name:index.name,total,hits,finish}
}
