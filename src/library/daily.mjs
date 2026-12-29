import {daily,dailyStamp,dailyPlaylist,playable} from '../shared/recommendations.js'

// This table lives in the account's SQLite file. Keep only one day and enough
// public metadata to play a selected item even after the pool or charts rotate.
export function dailySnapshot(db,username){
 db.exec(`CREATE TABLE IF NOT EXISTS discovery_daily (
  slot INTEGER PRIMARY KEY CHECK(slot=1), day TEXT NOT NULL, entries TEXT NOT NULL)`)
 const saved=db.prepare('SELECT day,entries FROM discovery_daily WHERE slot=1').get()
 const write=db.prepare('INSERT OR REPLACE INTO discovery_daily(slot,day,entries) VALUES(1,?,?)')
 let day=saved?.day
 let entries=saved?JSON.parse(saved.entries):[]
 const rows=new Map(entries.filter(t=>t.source).map(t=>[t.id,t]))
 function get(songs,stars,available,publicRows,detail,stamp){
  if(stamp!==day){
   const picked=daily(songs,stars,username,stamp)
   if(!picked.length)return null
   const next=picked.map(({id,coverArt})=>{
    const row=publicRows.get(id)
    if(!row)return {id,coverArt}
    const {source,sourceId,title,artist,album,duration,refs,alts,added}=row
    return {id,coverArt,source,sourceId,title,artist,album,duration,refs,alts,added}
   })
   write.run(stamp,JSON.stringify(next))
   day=stamp
   entries=next
   rows.clear()
   for(const row of entries)if(row.source)rows.set(row.id,row)
  }
  const list=entries.map(t=>available.get(t.id)).filter(t=>t&&playable(t))
  return list.length?dailyPlaylist(username,day,list,detail):null
 }
 return {rows,get,ids:()=>entries.map(t=>t.id),current:stamp=>stamp===day,
  cover:()=>day===dailyStamp()?entries.find(t=>t.coverArt)?.coverArt:null}
}
