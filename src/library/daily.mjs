import {daily,dailyStamp,dailyPlaylist,playable,dailyKey} from '../shared/recommendations.js'

// This table lives in the account's SQLite file. Keep only one day and enough
// public metadata to play a selected item even after the pool or charts rotate.
export function dailySnapshot(db,username){
 db.exec(`CREATE TABLE IF NOT EXISTS discovery_daily (
  slot INTEGER PRIMARY KEY CHECK(slot=1), day TEXT NOT NULL, entries TEXT NOT NULL)`)
 const saved=db.prepare('SELECT day,entries FROM discovery_daily WHERE slot=1').get()
 const write=db.prepare('INSERT OR REPLACE INTO discovery_daily(slot,day,entries) VALUES(1,?,?)')
 let key=saved?.day
 let entries=saved?JSON.parse(saved.entries):[]
 const rows=new Map(entries.filter(t=>t.source).map(t=>[t.id,t]))
 const current=(stamp,settings)=>key===dailyKey(stamp,settings)
 function get(songs,stars,available,publicRows,detail,stamp,settings){
  if(!current(stamp,settings)){
   const picked=daily(songs,stars,username,stamp,settings)
   if(!picked.length)return null
   const next=picked.map(({id,coverArt})=>{
    const row=publicRows.get(id)
    if(!row)return {id,coverArt}
    const {source,sourceId,title,artist,album,duration,refs,alts,added}=row
    return {id,coverArt,source,sourceId,title,artist,album,duration,refs,alts,added}
   })
   const nextKey=dailyKey(stamp,settings)
   write.run(nextKey,JSON.stringify(next))
   key=nextKey
   entries=next
   rows.clear()
   for(const row of entries)if(row.source)rows.set(row.id,row)
  }
  return render(available,detail,stamp,settings)
 }
 function render(available,detail,stamp,settings){
  const list=entries.map(t=>available.get(t.id)).filter(t=>t&&playable(t))
  return list.length?dailyPlaylist(username,stamp,list,detail,settings):null
 }
 return {rows,get,render,ids:()=>entries.map(t=>t.id),current,
  cover:()=>key?.split('|')[0]===dailyStamp()?entries.find(t=>t.coverArt)?.coverArt:null}
}
