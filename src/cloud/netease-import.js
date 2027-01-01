import {refsForStorage} from '../shared/track-match.js'
import {playlistHeaders} from '../providers/playlist-search.js'
import {importPlaylistBatch} from '../providers/netease-batches.js'
import {searchAll} from './search.js'
import {importLiked} from './liked-sync.js'
import {evictUserTrack} from './track-store.js'
import {scriptList,enabledScripts} from '../lx/lx-scripts.js'
import {validPlatform} from '../shared/lx-platforms.js'

export async function cloudMatchPolicy(db){
 const fallback={keepNative:false,searchSources:['kw','tx','kg']}
 try{
  const {results}=await db.prepare("SELECT id,mode,script,profile FROM lx_scripts WHERE id IN ('active','scripts')").all()
  const row=results?.find(r=>r.id==='active')
  if(!row)return fallback
  const saved=results.find(r=>r.id==='scripts')
  const cfg={...row,profile:row.profile?JSON.parse(row.profile):null}
  if(saved?.script)cfg.scripts=scriptList({scripts:JSON.parse(saved.script)})
  const declared=enabledScripts(cfg,cfg.profile).flatMap(s=>Object.keys(s.profile?.sources||{}))
  const pool=[...new Set(['kw','tx','kg',...declared])]
  const list=pool.filter(s=>validPlatform(s)&&s!=='wy'&&enabledScripts(cfg,cfg.profile,s).length>0)
  return {keepNative:enabledScripts(cfg,cfg.profile,'wy').length>0,searchSources:list.length?list:fallback.searchSources}
 }catch{return fallback}
}

export async function supportsCloudNativeWy(db){
 return (await cloudMatchPolicy(db)).keepNative
}

export async function readJson(url,signal=AbortSignal.timeout(6000)){
 const res=await fetch(url,{headers:playlistHeaders(url),redirect:'manual',signal})
 if(res.status!==200||!res.body)throw Error('NETEASE_UNAVAILABLE')
 let size=0,text=''
 const decoder=new TextDecoder()
 for await(const chunk of res.body){
  size+=chunk.byteLength
  if(size>2*1024*1024)throw Error('NETEASE_TOO_LARGE')
  text+=decoder.decode(chunk,{stream:true})
 }
 return JSON.parse(text+decoder.decode())
}

export async function importCloudPlaylist(db,user,id,next,revision){
 const {keepNative,searchSources}=await cloudMatchPolicy(db)
 const store={
  load:prefix=>db.prepare('SELECT id,entries,importKey FROM user_playlists WHERE username=? AND importKey GLOB ?')
   .bind(user,prefix+'*').first(),
  async save({prefix,before,name,hits,assemble}){
   const now=new Date().toISOString()
   const listId=before?.id||'pl-'+crypto.randomUUID()
   const {entries,importKey}=assemble(hits.map(hit=>hit.track.id))
   // Conditional writes in the same D1 batch prevent simultaneous retries
   // from creating copies, replacing user edits or saving orphan tracks.
   // Permissions can change while matching a remote playlist. Check the current
   // account in the same transaction that writes the playlist.
   const guard=user==='lx'?'':' AND (SELECT revision FROM account_users WHERE username=?) IS ?'
   const manual=' AND NOT EXISTS(SELECT 1 FROM playlist_subscriptions WHERE username=? AND sourceId=?)'+guard
   const authorized=guard?[user,revision]:[]
   const write=before
    ?db.prepare('UPDATE user_playlists SET entries=?,importKey=?,changed=? WHERE username=? AND id=? AND entries=? AND importKey=?'+manual)
      .bind(entries,importKey,now,user,listId,before.entries,before.importKey,user,id,...authorized)
    :db.prepare(`INSERT INTO user_playlists(id,username,name,comment,shared,created,changed,entries,importKey)
      SELECT ?,?,?,'网易云公开歌单导入',0,?,?,?,?
      WHERE NOT EXISTS(SELECT 1 FROM user_playlists WHERE username=? AND importKey GLOB ?)`+manual)
      .bind(listId,user,name,now,now,entries,importKey,user,prefix+'*',user,id,...authorized)
   const tracks=hits.map(({track:r,coverUrl})=>db.prepare(`INSERT OR IGNORE INTO user_tracks
     (username,id,source,sourceId,title,artist,album,duration,refs,coverUrl,added)
     SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(
      SELECT 1 FROM user_playlists WHERE id=? AND username=? AND importKey=?)`)
    .bind(user,r.id,r.source,r.sourceId,r.title,r.artist,r.album||'',r.duration||0,
     JSON.stringify(refsForStorage(r)),coverUrl||r.coverUrl||null,now,listId,user,importKey))
   const stars=await importLiked(db,user,name,importKey,hits.map(hit=>hit.track.id),
    'EXISTS(SELECT 1 FROM user_playlists WHERE id=? AND username=? AND importKey=?)'+manual,
    [listId,user,importKey,user,id,...authorized])
   const [result]=await db.batch([write,...tracks,...stars])
   if(!(result.meta?.changes??result.changes))return false
   for(const {track} of hits)evictUserTrack(user,track.id)
   return true
  }
 }
 return importPlaylistBatch(id,next,{readJson,store,search:searchAll,keepNative,searchSources})
}
