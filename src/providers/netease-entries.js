import {createHash} from 'node:crypto'

export const digest=items=>createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0,32)
export const localId=id=>typeof id==='string'&&/^[a-z0-9_.:-]{1,64}$/i.test(id)

// A bitmap bit points to one visible entry. Keep the full source order and
// matching state in the subscription, even when several slots share a track.
export function visibleSlots(slots){
 const seen=new Set()
 return slots.map(id=>{
  if(!id||seen.has(id))return null
  seen.add(id)
  return id
 })
}

export function neteaseEntries(id,revision,slots){
 const visible=visibleSlots(slots)
 const entries=visible.filter(Boolean)
 const bits=visible.map(s=>s?'1':'0').join('')
 return {entries:JSON.stringify(entries),importKey:'wy:'+id+':'+revision+':'+digest(entries)+':'+bits}
}

export function readNeteaseEntries(row){
 const marker=/^wy:(\d{1,20}):([a-f0-9]{32}):([a-f0-9]{32}):([01]{1,10000})$/.exec(row.importKey)
 if(!marker)return null
 const [,id,revision,signature,bits]=marker
 let entries
 try{entries=JSON.parse(row.entries)}catch{return null}
 if(!Array.isArray(entries)||entries.length>bits.length||!entries.every(localId)||digest(entries)!==signature)return null
 let i=0
 const slots=Array.from(bits,bit=>bit==='1'?entries[i++]:null)
 if(i!==entries.length)return null
 const count=new Set(entries).size
 return {id,revision,slots,count,duplicates:count!==entries.length}
}
