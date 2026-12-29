import {countersSchema,countPlay,clock,dashboard} from '../shared/admin-dashboard.js'
import {cloudSubscriptions} from './subscriptions.js'
import {getActiveScript,playback,sourceHealth} from './playback.js'
import {poolStatus} from './discovery.js'
import {scriptList,enabledScripts} from '../lx/lx-scripts.js'

// Existing installations create the table on first use, without an extra
// schema round trip on the normal scrobble path.
async function withCounters(db,run){
 try{return await run()}
 catch(error){
  if(!/no such table: (?:main\.)?admin_plays\b/i.test(String(error.message)))throw error
  await db.prepare(countersSchema).run()
  return run()
 }
}

export async function savePlay(db,user,stats,now){
 const {hour,day}=clock(now)
 await withCounters(db,()=>db.batch([stats,db.prepare(countPlay).bind(user,hour,day,1)]))
}

export async function cloudDashboard(db,names){
 const users=JSON.stringify(names)
 const active='username IN (SELECT value FROM json_each(?))'
 const {day}=clock()
 await cloudSubscriptions(db,'lx')
 const [cfg,pool,counts,hours]=await Promise.all([
  getActiveScript(db),poolStatus(db),
  db.prepare(`SELECT
    (SELECT COUNT(*) FROM user_playlists WHERE ${active}) AS playlists,
    (SELECT COUNT(*) FROM user_tracks WHERE ${active}) AS tracks,
    (SELECT COUNT(*) FROM playlist_subscriptions WHERE ${active}) AS subscriptions,
    (SELECT COUNT(*) FROM playlist_subscriptions WHERE ${active}
      AND json_extract(summary,'$.status') IN ('error','conflict')) AS taskErrors`).bind(users,users,users,users).first(),
  withCounters(db,()=>db.prepare(`SELECT hour,SUM(hits) AS hits FROM admin_plays
   WHERE ${active} AND day=? GROUP BY hour`).bind(users,day).all())
 ])
 return dashboard('Cloudflare',names.length,counts,hours.results,scriptList(cfg),pool,
  {playback:playback.snapshot(),health:sourceHealth.snapshot(enabledScripts(cfg))})
}
