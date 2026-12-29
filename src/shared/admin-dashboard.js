// Only 24 counters per account. Use the server receipt time (China Standard
// Time), including for offline clients submitting multiple reports together.
export const countersSchema=`CREATE TABLE IF NOT EXISTS admin_plays (
 username TEXT NOT NULL, hour INTEGER NOT NULL, day INTEGER NOT NULL, hits INTEGER NOT NULL,
 PRIMARY KEY (username,hour))`
export const countPlay=`INSERT INTO admin_plays(username,hour,day,hits) VALUES(?,?,?,?)
 ON CONFLICT(username,hour) DO UPDATE SET day=excluded.day,
 hits=excluded.hits+CASE WHEN day=excluded.day THEN hits ELSE 0 END WHERE day<=excluded.day`

export function clock(now=Date.now()){
 const hour=Math.floor(now/3600000)+8
 return {day:Math.floor(hour/24),hour:hour%24}
}

export function dashboard(runtime,users,counts,hours,scripts,pool,{playback,health}){
 const hourly=Array(24).fill(0)
 for(const {hour,hits} of hours)hourly[hour]+=hits
 const enabled=scripts.filter(s=>s.enabled!==false)
 return {
  runtime,updatedAt:new Date(Date.now()).toISOString(),users,...counts,
  plays:hourly.reduce((n,x)=>n+x,0),hourly,
  scripts:{total:scripts.length,enabled:enabled.length,
   platforms:new Set(enabled.flatMap(s=>Object.keys(s.profile?.sources||{}))).size,
   deferred:health.filter(s=>s.remainingMs>0).length},
  pool:{count:pool.count||0,updatedAt:pool.updatedAt||null},playback
 }
}

export function nodeTotals(names,account){
 const counts={playlists:0,tracks:0,subscriptions:0,taskErrors:0,unavailable:0}
 const hours=[],{day}=clock()
 for(const user of names){
  try{
   const rows=account(user)?.dashboardCounts?.(day)
   if(!rows)continue
   counts.playlists+=rows.playlists
   counts.tracks+=rows.tracks
   counts.subscriptions+=rows.subscriptions
   counts.taskErrors+=rows.taskErrors
   hours.push(...rows.hours)
  }catch{counts.unavailable++}
 }
 return {counts,hours}
}
