import {daily,dailyStamp,dailyPlaylist,dailyKey,readRecommendations} from '../shared/recommendations.js'
import {enabledScripts} from '../lx/lx-scripts.js'
import {loadPool} from './discovery.js'
import {getActiveScript} from './playback.js'
import {findTracks} from './track-store.js'
import {digest32} from './track.js'

async function snapshot(db,user){
 // A single read gets the current policy and a matching account, even before
 // the first daily playlist exists. Playback requests never need this query.
 const query=()=>db.prepare(`SELECT raw,day,entries
  FROM (SELECT (SELECT script FROM lx_scripts WHERE id='recommendations') AS raw)
  LEFT JOIN user_daily ON username=?`).bind(user).first()
 try{return await query()}
 catch(error){
  // Existing D1 deployments may predate this table.
  if(!/no such table: (?:main\.)?user_daily\b/i.test(String(error.message)))throw error
  await db.prepare('CREATE TABLE IF NOT EXISTS user_daily (username TEXT PRIMARY KEY, day TEXT NOT NULL, entries TEXT NOT NULL)').run()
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

async function generate(db,user,stamp,supports,ensureCharts,ensureStars,settings,raw){
 const [saved,stats,charts,pool,stars]=await Promise.all([
  db.prepare('SELECT id,source,title,artist,album,duration FROM user_tracks WHERE username=?').bind(user).all(),
  db.prepare('SELECT id,plays,rating FROM user_stats WHERE username=?').bind(user).all(),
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
    ...(groupStars?{artistId:'lxr-'+digest32(artist),albumId:'lxa-'+digest32([artist,album||''])}:{})})
   if(group===groups[2])chartRows.set(id,row)
  }
 }
 const picks=daily([...unique.values()],stars,user,stamp,settings)
 if(!picks.length)return null
 const writes=[]
 // A chart can change before the day is over. Retain its selected public
 // identifiers so stream, artwork, favorites and queue survive a cold Worker.
 const now=Date.now()
 for(const pick of picks){
  const row=chartRows.get(pick.id)
  if(!row)continue
  writes.push(db.prepare(`INSERT OR IGNORE INTO meta_tracks(id,source,sourceId,title,artist,album,duration,refs,coverUrl,updatedAt)
   VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(row.id,row.source,row.sourceId,row.title,row.artist||'',row.album||'',
   row.duration||0,JSON.stringify(row.refs||{}),row.coverUrl||null,now))
 }
 // A concurrent settings change must not let the old generator replace
 // a newer snapshot. Keep the first writer for each account/day/policy.
 const key=dailyKey(stamp,settings)
 writes.push(db.prepare(`INSERT INTO user_daily(username,day,entries)
  SELECT ?,?,? WHERE (SELECT script FROM lx_scripts WHERE id='recommendations') IS ?
  ON CONFLICT(username) DO UPDATE SET day=excluded.day,entries=excluded.entries
  WHERE day<>excluded.day AND substr(day,1,24)<=substr(excluded.day,1,24)`)
  .bind(user,key,JSON.stringify(picks.map(s=>s.id)),raw))
 await db.batch(writes)
 return db.prepare('SELECT entries FROM user_daily WHERE username=? AND day=?').bind(user,key).first()
}

export async function cloudDaily(db,user,ensureCharts,ensureStars,toSong,detail=false){
 const stamp=dailyStamp()
 const cfg=await getActiveScript(db)
 if(!cfg?.script)return null
 const saved=await snapshot(db,user)
 const settings=readRecommendations(saved.raw)
 if(!settings.enabled)return null
 const supports=supported(cfg)
 const state=saved.day===dailyKey(stamp,settings)?saved:
  await generate(db,user,stamp,supports,ensureCharts,ensureStars,settings,saved.raw)
 if(!state)return null
 const ids=JSON.parse(state.entries)
 const [tracks,stats]=await Promise.all([
  findTracks(db,user,ids,{warm:detail}),
  detail?db.prepare('SELECT id,rating,plays FROM user_stats WHERE username=? AND id IN (SELECT value FROM json_each(?))')
   .bind(user,state.entries).all():null
 ])
 const rows=ids.map(id=>tracks.get(id)).filter(r=>r&&supports(r.source))
 if(!rows.length)return null
 const playlist=dailyPlaylist(user,stamp,rows.map(r=>toSong(r,r.added)),detail,settings)
 if(detail){
  const personal=new Map(stats.results.map(s=>[s.id,s]))
  for(const song of playlist.entry){
   const current=personal.get(song.id)
   if(current?.rating)song.userRating=song.averageRating=current.rating
   if(current?.plays)song.playCount=current.plays
  }
 }
 return {rows,playlist}
}
