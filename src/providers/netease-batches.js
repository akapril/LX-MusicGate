import {createHash} from 'node:crypto'
import {readPlaylistIndex,readPlaylistTracks,matchNeteaseSlots} from './netease-core.js'

// Each batch can use three search endpoints per song. Leave room for playlist
// metadata and storage, and stay below the settings client's request timeout.
const batchSize=9,maxEntries=10000,indexLimit=200
const digest=ids=>createHash('sha256').update(JSON.stringify(ids)).digest('hex').slice(0,32)
const conflict=message=>({ok:false,message})
const changed=()=>conflict('歌单曲目已变更，已保留现有歌单。请检查歌单后再导入。')

// Cache only the public index between consecutive batches. A new import always
// reads the source again. A cold Worker can reconstruct it from the playlist ID.
const indexes=new Map()
async function indexFor(id,next,readJson){
 const cached=indexes.get(id)
 if(next&&cached?.until>Date.now()&&cached.revision===next.revision)return cached
 const {name,total,ids,tracksById}=await readPlaylistIndex(id,readJson,indexLimit)
 const order=ids.slice(0,maxEntries)
 const index={name,total,ids:order,tracksById,revision:digest(order),until:Date.now()+180000}
 if(indexes.size>=8)indexes.delete(indexes.keys().next().value)
 indexes.set(id,index)
 return index
}

export async function importPlaylistBatch(id,next,{readJson,search,store,keepNative=false,searchSources}){
 const prefix='wy:'+id+':'
 const {name,total,ids,revision,tracksById}=await indexFor(id,next,readJson)
 if(!ids.length)return conflict('歌单为空或设为私密，未创建歌单。')
 const start=next?.offset??0
 if(next&&(!Number.isSafeInteger(start)||start<=0||start>=ids.length||next.revision!==revision))return changed()
 const before=await store.load(prefix)
 if(next?.saved&&!before)return changed()
 // The importKey bitmap maps source positions to entries. Both digests protect
 // user edits, even if a track is removed or reordered during a later retry.
 const slots=new Array(ids.length).fill(null)
 if(before){
  const [sourceHash,entryHash,bits]=before.importKey.slice(prefix.length).split(':')
  const prev=JSON.parse(before.entries)
  if(!/^[01]{1,10000}$/.test(bits)||bits.length>ids.length||
     sourceHash!==digest(ids.slice(0,bits.length))||entryHash!==digest(prev))return changed()
  let k=0
  for(let i=0;i<bits.length;i++)if(bits[i]==='1')slots[i]=prev[k++]
  if(k!==prev.length)return changed()
 }
 const positions=[]
 for(let i=start;i<ids.length&&positions.length<batchSize;i++)if(!slots[i])positions.push(i)
 const tracks=await readPlaylistTracks(positions.map(i=>ids[i]),new Map(tracksById),readJson)
 const results=await matchNeteaseSlots(tracks,search,3,{keepNative,searchSources})
 const hits=results.filter(Boolean)
 if(hits.length){
  // Storage assigns native track IDs. Save the bitmap together with the entries.
  const assemble=trackIds=>{
   let k=0
   results.forEach((item,i)=>{if(item)slots[positions[i]]=trackIds[k++]})
   const entries=slots.filter(Boolean)
   const importKey=prefix+revision+':'+digest(entries)+':'+slots.map(x=>x?'1':'0').join('')
   return {entries:JSON.stringify(entries),importKey}
  }
  const saved=await store.save({prefix,before,name,hits,assemble})
  if(!saved)return conflict('歌单已在其他请求中更新，已保留现有内容，请重新导入。')
 }
 const offset=positions.length?positions.at(-1)+1:ids.length
 const pending=slots.indexOf(null,offset)
 const matched=slots.filter(Boolean).length
 const unmatched=slots.slice(0,offset).filter(x=>!x).length
 const unprocessed=total-matched-unmatched
 const more=pending>=0?{offset:pending,revision,saved:matched>0}:null
 const note=more?'正在继续导入…':(unprocessed?'未处理部分超出本次可读取范围。':'')+
  (unmatched?'再次导入可重试未匹配曲目。':'')+(!matched?'未创建空歌单。':'')
 const message='《'+name+'》共 '+total+' 首，已匹配 '+matched+' 首，未匹配 '+unmatched+' 首，未处理 '+unprocessed+' 首。'+note
 return {ok:!!(more||matched),name,total,matched,unmatched,unprocessed,next:more,message,
  stats:{created:Number(!before&&!!hits.length),skipped:Number(!!before&&!hits.length),entries:hits.length}}
}
