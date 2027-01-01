import {mixes,mixPicker,dailyId,mixPlaylist,mixKey,readRecommendations} from '../shared/recommendations.js'
import {enabledScripts} from '../lx/lx-scripts.js'
import {loadPool} from './discovery.js'
import {getActiveScript} from './playback.js'
import {findTracks} from './track-store.js'
import {digest32} from './track.js'

async function snapshot(db,user){
 // Read both account snapshots and their policy together, including when
 // either mix has yet to be generated. Playback never needs this query.
 const query=()=>db.prepare(`SELECT raw,d.day,d.entries,r.day AS slot,r.entries AS roaming
  FROM (SELECT (SELECT script FROM lx_scripts WHERE id='recommendations') AS raw)
  LEFT JOIN user_daily d ON d.username=? LEFT JOIN user_roaming r ON r.username=?`).bind(user,user).first()
 try{return await query()}
 catch(error){
  if(!/no such table: (?:main\.)?user_(daily|roaming)\b/i.test(String(error.message)))throw error
  for(const table of ['user_daily','user_roaming']){
   await db.prepare(`CREATE TABLE IF NOT EXISTS ${table} (username TEXT PRIMARY KEY, day TEXT NOT NULL, entries TEXT NOT NULL)`).run()
  }
  return query()
 }
}

function supported(cfg){
 const platforms=new Map()
 return source=>{
  if(!platforms.has(source)){
   const matches=enabledScripts(cfg,cfg.profile,source)
   platforms.set(source,matches.some(s=>source!=='wy'||s.profile?.sources?.wy?.length))
  }
  return platforms.get(source)
 }
}

async function generate(db,user,pending,supports,ensureCharts,ensureStars,settings,raw){
 const [saved,stats,charts,pool,stars]=await Promise.all([
  db.prepare('SELECT id,source,title,artist,album,duration FROM user_tracks WHERE username=?').bind(user).all(),
  db.prepare('SELECT id,plays,lastMs,rating FROM user_stats WHERE username=?').bind(user).all(),
  settings.includeCharts?ensureCharts():[],settings.includePool?loadPool(db):{rows:[]},ensureStars()
 ])
 const personal=new Map(stats.results.map(s=>[s.id,s]))
 // Private metadata wins on duplicate IDs. Never write it into the public catalog.
 const unique=new Map()
 const chartRows=new Map()
 const groups=[saved.results,pool.rows,charts.flatMap(c=>c.tracks)]
 const groupStars=[...stars.keys()].some(id=>id.startsWith('lxa-')||id.startsWith('lxr-'))
 for(const group of groups){
  for(const row of group){
   if(!row.id||!row.title||unique.has(row.id)||!supports(row.source))continue
   const {id,title,artist,album,duration}=row
   const stats=personal.get(id)
   unique.set(id,{id,title,artist,album,duration,onlinePlayable:true,userRating:stats?.rating,playCount:stats?.plays,
    played:stats?.lastMs?new Date(stats.lastMs).toISOString():undefined,
    ...(groupStars?{artistId:'lxr-'+digest32(artist),albumId:'lxa-'+digest32([artist,album||''])}:album?{albumId:artist+'\0'+album}:{})})
   if(group===groups[2])chartRows.set(id,row)
  }
 }
 const pickMix=mixPicker([...unique.values()],stars,user,settings)
 const writes=[],selectedCharts=new Map()
 for(const state of pending){
  const {mix,stamp,key,table}=state
  const picks=pickMix(mix,stamp,state.ids)
  if(!picks.length)return
  for(const pick of picks)if(chartRows.has(pick.id))selectedCharts.set(pick.id,chartRows.get(pick.id))
  // Keep the first writer per account, time slot and policy. Don't overwrite
  // a newer snapshot after a simultaneous policy or time-slot change.
  writes.push(db.prepare(`INSERT INTO ${table}(username,day,entries)
   SELECT ?,?,? WHERE (SELECT script FROM lx_scripts WHERE id='recommendations') IS ?
   ON CONFLICT(username) DO UPDATE SET day=excluded.day,entries=excluded.entries
   WHERE day<>excluded.day AND substr(day,1,24)<=substr(excluded.day,1,24)`)
   .bind(user,key,JSON.stringify(picks.map(s=>s.id)),raw))
 }
 // Retain public chart metadata if the chart rotates. Batch the two sets
 // together so larger lists do not require one D1 statement per track.
 if(selectedCharts.size){
  const rows=[...selectedCharts.values()].map(r=>[r.id,r.source,r.sourceId,r.title,r.artist||'',r.album||'',
   r.duration||0,JSON.stringify(r.refs||{}),r.coverUrl||null])
  writes.unshift(db.prepare(`INSERT OR IGNORE INTO meta_tracks(id,source,sourceId,title,artist,album,duration,refs,coverUrl,updatedAt)
   SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),
    json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),
    json_extract(value,'$[6]'),json_extract(value,'$[7]'),json_extract(value,'$[8]'),? FROM json_each(?)`)
   .bind(Date.now(),JSON.stringify(rows)))
 }
 await db.batch(writes)
}

export async function cloudMixes(db,user,ensureCharts,ensureStars,toSong,id,detail=false){
 const now=Date.now()
 const cfg=await getActiveScript(db)
 if(!cfg?.script)return []
 const saved=await snapshot(db,user)
 const settings=readRecommendations(saved.raw)
 if(!settings.enabled)return []
 const supports=supported(cfg)
 const states=mixes.filter(m=>!id||m.id===id).map(mix=>{
  const stamp=mix.stamp(now),key=mixKey(mix,stamp,settings)
  const daily=mix.id===dailyId
  return {mix,stamp,key,table:daily?'user_daily':'user_roaming',
   current:key===(daily?saved.day:saved.slot),ids:JSON.parse((daily?saved.entries:saved.roaming)||'[]')}
 })
 const pending=states.filter(s=>!s.current)
 if(pending.length){
  await generate(db,user,pending,supports,ensureCharts,ensureStars,settings,saved.raw)
  const winner=await snapshot(db,user)
  if(winner.raw!==saved.raw)return []
  for(const state of pending){
   const daily=state.mix.id===dailyId
   state.ids=state.key===(daily?winner.day:winner.slot)?JSON.parse(daily?winner.entries:winner.roaming):[]
  }
 }
 const ids=states.flatMap(s=>s.ids)
 if(!ids.length)return []
 const [tracks,stats]=await Promise.all([
  findTracks(db,user,ids,{warm:detail}),
  detail?db.prepare(`SELECT j.value AS id,t.rating,t.plays,s.at AS starred FROM json_each(?) j
   LEFT JOIN user_stats t ON t.username=? AND t.id=j.value
   LEFT JOIN user_stars s ON s.username=? AND s.id=j.value`)
   .bind(JSON.stringify(ids),user,user).all():null
 ])
 const result=[]
 for(const state of states){
  const rows=state.ids.map(id=>tracks.get(id)).filter(r=>r&&supports(r.source))
  if(!rows.length)continue
  const playlist=mixPlaylist(user,state.stamp,rows.map(r=>toSong(r,r.added)),detail,settings,state.mix)
  if(detail){
   const personal=new Map(stats.results.map(s=>[s.id,s]))
   for(const song of playlist.entry){
    const current=personal.get(song.id)
    if(current?.starred)song.starred=current.starred
    if(current?.rating)song.userRating=song.averageRating=current.rating
    if(current?.plays)song.playCount=current.plays
   }
  }
  result.push({rows,playlist})
 }
 return result
}
