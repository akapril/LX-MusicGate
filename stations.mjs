// Private radio directory. Only the client opens station URLs.
import {randomUUID} from 'node:crypto'
const reject=code=>{throw Object.assign(new Error(code===70?'Station not found':'Invalid station'),{apiCode:code})}
function url(value){
 if(!value||value.length>2048||/[\x00-\x20\x7f]/u.test(value))reject(10)
 let parsed
 try{parsed=new URL(value)}catch{reject(10)}
 if(!['https:','http:'].includes(parsed.protocol)||parsed.username||parsed.password)reject(10)
 return parsed.href
}
export function stations(db){
 db.exec('CREATE TABLE IF NOT EXISTS radio_stations(id TEXT PRIMARY KEY,name TEXT NOT NULL,streamUrl TEXT NOT NULL,homePageUrl TEXT)')
 const all=db.prepare('SELECT * FROM radio_stations ORDER BY rowid')
 const insert=db.prepare('INSERT INTO radio_stations VALUES(?,?,?,?)')
 const update=db.prepare('UPDATE radio_stations SET name=?,streamUrl=?,homePageUrl=? WHERE id=?')
 const remove=db.prepare('DELETE FROM radio_stations WHERE id=?')
 return (action,p)=>{
  if(action==='getInternetRadioStations'){
   const items=all.all().map(({homePageUrl,...row})=>homePageUrl?{...row,homePageUrl}:row)
   return {internetRadioStations:{internetRadioStation:items}}
  }
  const id=p.get('id')||''
  if(action==='deleteInternetRadioStation'){
   if(!remove.run(id).changes)reject(70)
   return {}
  }
  if(!['createInternetRadioStation','updateInternetRadioStation'].includes(action))return null
  const name=(p.get('name')||'').trim()
  if(!name||name.length>256||/[\x00-\x1f\x7f]/u.test(name))reject(10)
  const stream=url(p.get('streamUrl')),home=p.get('homePageUrl')?url(p.get('homePageUrl')):null
  if(action==='createInternetRadioStation')insert.run('radio-'+randomUUID(),name,stream,home)
  else if(!update.run(name,stream,home,id).changes)reject(70)
  return {}
 }
}
