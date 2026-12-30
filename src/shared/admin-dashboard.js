// Only 24 hourly and 90 daily counters per account. Use the server receipt time (China Standard
// Time), including for offline clients submitting multiple reports together.
export const countersSchema=`CREATE TABLE IF NOT EXISTS admin_plays (
 username TEXT NOT NULL, hour INTEGER NOT NULL, day INTEGER NOT NULL, hits INTEGER NOT NULL,
 PRIMARY KEY (username,hour))`
export const countPlay=`INSERT INTO admin_plays(username,hour,day,hits) VALUES(?,?,?,?)
 ON CONFLICT(username,hour) DO UPDATE SET day=excluded.day,
 hits=excluded.hits+CASE WHEN day=excluded.day THEN hits ELSE 0 END WHERE day<=excluded.day`

export const daysSchema=`CREATE TABLE IF NOT EXISTS admin_play_days (
 username TEXT NOT NULL, slot INTEGER NOT NULL, day INTEGER NOT NULL, hits INTEGER NOT NULL,
 PRIMARY KEY (username,slot))`
// Only today's pre-upgrade hourly counts are complete. Previous days can
// have missing hours because the old counters reused their slots.
export const seedDay=`INSERT INTO admin_play_days(username,slot,day,hits)
 SELECT username,day%90,day,SUM(hits) FROM admin_plays WHERE day=? GROUP BY username,day
 ON CONFLICT(username,slot) DO UPDATE SET hits=excluded.hits WHERE day=excluded.day AND hits<excluded.hits`
export const countDay=`INSERT INTO admin_play_days(username,slot,day,hits) VALUES(?,?,?,?)
 ON CONFLICT(username,slot) DO UPDATE SET day=excluded.day,
 hits=excluded.hits+CASE WHEN day=excluded.day THEN hits ELSE 0 END WHERE day<=excluded.day`

// The last day on which each user reported a play contributes exactly
// once to every range that includes them. Read both time scales in a
// single snapshot, aggregating before returning at most 114 rows from D1.
export const playTotals=`WITH enabled AS (SELECT value FROM json_each(?))
 SELECT NULL AS hour,day,SUM(hits) AS hits,COUNT(*) AS active,SUM(day=lastDay) AS latest
 FROM (SELECT day,hits,MAX(day) OVER (PARTITION BY username) AS lastDay
  FROM admin_play_days WHERE username IN enabled AND day BETWEEN ? AND ?)
 GROUP BY day
 UNION ALL
 SELECT hour,NULL,SUM(hits),NULL,NULL FROM admin_plays
 WHERE username IN enabled AND day=? GROUP BY hour`

export function summarizePlays(today,rows){
 const hours=[]
 const days=Array.from({length:90},(_,i)=>({
  date:new Date((today-89+i)*86400000).toISOString().slice(0,10),plays:0,active:0
 }))
 const active={7:0,30:0,90:0}
 for(const row of rows){
  if(row.hour!=null){hours.push(row);continue}
  const age=today-row.day,entry=days[89-age]
  entry.plays+=row.hits
  entry.active+=row.active
  for(const range of [7,30,90])if(age<range)active[range]+=row.latest
 }
 return {hours,trend:{days,active}}
}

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
 const reports=[],{day}=clock()
 for(const user of names){
  try{
   const rows=account(user)?.dashboardCounts?.(day)
   if(!rows)continue
   counts.playlists+=rows.playlists
   counts.tracks+=rows.tracks
   counts.subscriptions+=rows.subscriptions
   counts.taskErrors+=rows.taskErrors
   reports.push(...rows.reports)
  }catch{counts.unavailable++}
 }
 const {hours,trend}=summarizePlays(day,reports)
 return {counts:{...counts,trend},hours}
}
