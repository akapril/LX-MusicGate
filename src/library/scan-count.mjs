import {validPlatform} from '../shared/lx-platforms.js'
import {songGroupKey} from '../shared/catalog.js'

// Scan polling only needs membership, never playback bindings or favorite history.
export function createScanCounter(db,trackId){
 const count=db.prepare('SELECT count(*) AS n FROM lx_tracks')
 const overlap=db.prepare('SELECT count(*) AS n FROM json_each(?) j JOIN lx_tracks t ON t.id=j.value')
 const saved=db.prepare('SELECT id,title,artist FROM lx_tracks')
 const changes=db.prepare('SELECT total_changes() AS n')
 const external=db.prepare('PRAGMA data_version')
 let cache
 return (local,charts,dedupe)=>{
  const extra=new Map()
  for(const chart of charts||[])for(const t of chart.tracks||[]){
   if(!validPlatform(t?.source)||!t.sourceId||!t.title)continue
   const id=t.id||trackId(t)
   if(!extra.has(id))extra.set(id,t)
  }
  if(!dedupe){
   const duplicates=extra.size?overlap.get(JSON.stringify([...extra.keys()])).n:0
   return local.length+count.get().n+extra.size-duplicates
  }
  // Reuse normalized names when polling. Saved metadata overrides chart aliases.
  const revision=changes.get().n,version=external.get().data_version
  let snapshot=cache
  if(!snapshot||snapshot.revision!==revision||snapshot.version!==version){
   const ids=new Set(),keys=new Set()
   for(const row of saved.iterate()){
    ids.add(row.id)
    keys.add(songGroupKey(row))
   }
   snapshot={ids,keys,revision,version}
   cache=ids.size<=50000?snapshot:null
  }
  const added=new Set()
  function include(row){
   const key=songGroupKey(row)
   if(!snapshot.keys.has(key))added.add(key)
  }
  for(const row of local)include(row)
  for(const [id,row] of extra)if(!snapshot.ids.has(id))include(row)
  return snapshot.keys.size+added.size
 }
}
