import {countersSchema,countPlay,daysSchema,seedDay,countDay,playTotals,summarizePlays,clock,dashboard} from '../shared/admin-dashboard.js'
import {cloudSubscriptions} from './subscriptions.js'
import {getActiveScript,playback,sourceHealth} from './playback.js'
import {poolStatus} from './discovery.js'
import {scriptList,enabledScripts} from '../lx/lx-scripts.js'

// Existing installations create the tables on first use, without an extra
// schema round trip on the normal scrobble path.
async function withCounters(db,run){
 try{return await run()}
 catch(error){
  if(!/no such table: (?:main\.)?admin_play(?:s|_days)\b/i.test(String(error.message)))throw error
  await db.prepare(countersSchema).run()
  await db.prepare(daysSchema).run()
  await db.prepare(seedDay).bind(clock().day).run()
  return run()
 }
}

export async function savePlay(db,user,stats,now){
 const {hour,day}=clock(now)
 await withCounters(db,()=>db.batch([stats,db.prepare(countPlay).bind(user,hour,day,1),db.prepare(countDay).bind(user,day%90,day,1)]))
}

export async function cloudDashboard(db,names){
 const users=JSON.stringify(names)
 const active='username IN (SELECT value FROM json_each(?))'
 const {day}=clock()
 await cloudSubscriptions(db,'lx')
 const [cfg,pool,counts,reports]=await Promise.all([
  getActiveScript(db),poolStatus(db),
  db.prepare(`SELECT
    (SELECT COUNT(*) FROM user_playlists WHERE ${active}) AS playlists,
    (SELECT COUNT(*) FROM user_tracks WHERE ${active}) AS tracks,
    (SELECT COUNT(*) FROM playlist_subscriptions WHERE ${active}) AS subscriptions,
    (SELECT COUNT(*) FROM playlist_subscriptions WHERE ${active}
      AND json_extract(summary,'$.status') IN ('error','conflict')) AS taskErrors`).bind(users,users,users,users).first(),
  withCounters(db,()=>db.prepare(playTotals).bind(users,day-89,day,day).all())
 ])
 const {hours,trend}=summarizePlays(day,reports.results)
 return dashboard('Cloudflare',names.length,{...counts,trend},hours,scriptList(cfg),pool,
  {playback:playback.snapshot(),health:sourceHealth.snapshot(enabledScripts(cfg))})
}
