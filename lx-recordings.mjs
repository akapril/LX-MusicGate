// Verified catalog associations, not copies of the platforms' audio.
// Never use a search result alone as permission to contact its media URL.
import {publicId,sample} from './panel-library.mjs'
const [stanley]=sample({tracks:()=>[]})
const album='They all played and sang: Auld Lang Syne (Recordings of 1905 - 1946)'
const hash='9E7515FC96D55D6D3AC582C9291433F1'
const records=[
 {...stanley,refs:{rid:'325730424'}},
 {...stanley,source:'tx',sourceId:'000VxYYB1oVrEu',refs:{mid:'000VxYYB1oVrEu',numericId:'457515046',mediaMid:'000VxYYB1oVrEu'}},
 {...stanley,source:'kg',sourceId:'309587967',refs:{hash,albumAudioId:'584092151'}}
]
export function recording(row){
 const known=records.find(t=>t.source===row?.source&&t.sourceId===row.sourceId)
 if(!known||publicId(row)!=='live-1910')return null
 if(row.refs&&Object.entries(known.refs).some(([k,v])=>row.refs[k]&&row.refs[k]!==v))return null
 return known
}
const aliases=new Set(['友谊地久天长','auldlangsyne','frankc.stanleyauldlangsyne','auldlangsynefrankc.stanley'])
export function knownResults(query,sources,remote){
 if(!aliases.has(query.normalize('NFKC').replace(/\s+/gu,'').toLowerCase()))return remote
 const extra=records.filter(r=>sources.includes(r.source)&&
  !remote.some(t=>t.source===r.source&&t.sourceId===r.sourceId))
 // Keep live metadata intact, including conflicts. Make room for exact
 // matches before routeSearch applies its combined result limit.
 const first=extra.map(t=>({...t,album,refs:{...t.refs}})),other=[]
 for(const t of remote){
  if(recording(t))first.push(t)
  else other.push(t)
 }
 return first.concat(other)
}
