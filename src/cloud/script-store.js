import {randomUUID} from 'node:crypto'
import {scriptList,revision} from '../lx/lx-scripts.js'
import {changeScripts} from '../lx/script-updates.js'
import {getActiveScript,clearPlaybackCache,sourceHealth} from './playback.js'

const key=id=>'previous-script:'+id
const guard="EXISTS(SELECT 1 FROM lx_scripts WHERE id='scripts' AND updatedAt=?)"

export async function changeCloudScripts(db,data,tools){
 const cfg=await getActiveScript(db,true)
 const list=scriptList(cfg)
 const previous=async entry=>{
  const row=await db.prepare('SELECT script FROM lx_scripts WHERE id=?').bind(key(entry.id)).first()
  return JSON.parse(row.script)
 }
 const result=await changeScripts(list,data,{...tools,previous})
 if(!result||result.preview)return result
 const {scripts,metadataOnly}=result
 const primary=scripts.find(s=>s.enabled)
 const quality=['auto','128k','320k','flac','flac24bit'].includes(data?.quality)?data.quality:cfg?.quality||'auto'
 const streamMode=['proxy','redirect'].includes(data?.streamMode)?data.streamMode:cfg?.streamMode||'redirect'
 const stamp=revision(cfg?.updatedAt)
 const token=randomUUID()
 // Keep backups in separate rows. Playback never reads historical script bodies.
 const body=JSON.stringify(scripts.map(({previous,...entry})=>({...entry,previous:previous&&{version:previous.version}})))
 // A stale network response cannot replace an intervening edit in another isolate.
 // A single conditional D1 batch ties all side effects to this write.
 const batch=[db.prepare(`INSERT OR REPLACE INTO lx_scripts(id,script,updatedAt)
  SELECT 'scripts',?,? WHERE (SELECT updatedAt FROM lx_scripts WHERE id='scripts') IS ?
  AND (SELECT updatedAt FROM lx_scripts WHERE id='active') IS ?`)
  .bind(body,token,cfg?.scriptsRevision??null,cfg?.updatedAt??null)]
 for(const entry of scripts){
  if(entry.previous?.script)batch.push(db.prepare(
   'INSERT OR REPLACE INTO lx_scripts(id,script,updatedAt) SELECT ?,?,? WHERE '+guard)
   .bind(key(entry.id),JSON.stringify(entry.previous),stamp,token))
 }
 for(const entry of list){
  if(entry.previous&&!scripts.some(s=>s.id===entry.id))batch.push(
   db.prepare('DELETE FROM lx_scripts WHERE id=? AND '+guard).bind(key(entry.id),token))
 }
 if(!metadataOnly){
  batch.push(db.prepare(`INSERT OR REPLACE INTO lx_scripts(id,name,version,mode,quality,streamMode,script,profile,updatedAt)
   SELECT 'active',?,?,'lx',?,?,?,?,? WHERE `+guard)
   .bind(primary?.name||'',primary?.version||'',quality,streamMode,primary?.script||'',JSON.stringify(primary?.profile||null),stamp,token))
  batch.push(db.prepare("DELETE FROM track_cache WHERE key NOT GLOB '__circuit__:*' AND "+guard).bind(token))
 }
 const [write]=await db.batch(batch)
 if(!(write.meta?.changes??write.changes)){
  if(!data)return null
  throw Error('SCRIPT_CHANGED')
 }
 if(!metadataOnly){
  clearPlaybackCache()
  sourceHealth.reset()
 }
 return result
}
