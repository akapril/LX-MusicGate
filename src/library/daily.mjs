import {dailyId,dailyPlaylist,playable,dailyKey} from '../shared/recommendations.js'

// This table lives in the account's SQLite file. Keep one mix and enough
// public metadata to play a selected item even after the pool or charts rotate.
export function mixSnapshot(db,username,mix){
 const table=mix.id===dailyId?'discovery_daily':'discovery_roaming'
 db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
  slot INTEGER PRIMARY KEY CHECK(slot=1), day TEXT NOT NULL, entries TEXT NOT NULL)`)
 const saved=db.prepare(`SELECT day,entries FROM ${table} WHERE slot=1`).get()
 const write=db.prepare(`INSERT OR REPLACE INTO ${table}(slot,day,entries) VALUES(1,?,?)`)
 let key=saved?.day
 let entries=saved?JSON.parse(saved.entries):[]
 const rows=new Map(entries.filter(t=>t.source).map(t=>[t.id,t]))
 const ids=()=>entries.map(t=>t.id)
 function request(now,settings){
  const stamp=mix.stamp(now)
  const nextKey=dailyKey(stamp,settings)
  const current=key===nextKey
  function generate(songs,stars,publicRows){
   const picked=mix.pick(songs,stars,username,stamp,settings,ids())
   if(!picked.length)return null
   const next=picked.map(({id,coverArt})=>{
    const row=publicRows.get(id)
    if(!row)return {id,coverArt}
    const {source,sourceId,title,artist,album,duration,refs,alts,added}=row
    return {id,coverArt,source,sourceId,title,artist,album,duration,refs,alts,added}
   })
   write.run(nextKey,JSON.stringify(next))
   key=nextKey
   entries=next
   rows.clear()
   for(const row of entries)if(row.source)rows.set(row.id,row)
  }
  function render(available,detail){
   if(key!==nextKey)return null
   const list=entries.map(t=>available.get(t.id)).filter(t=>t&&playable(t))
   return list.length?dailyPlaylist(username,stamp,list,detail,settings,mix):null
  }
  return {current,rows,generate,render,ids}
 }
 return {id:mix.id,rows,request,cover:()=>key?.split('|')[0]===mix.stamp()?entries.find(t=>t.coverArt)?.coverArt:null}
}
