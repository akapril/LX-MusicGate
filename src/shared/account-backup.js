import {isMix} from './recommendations.js'
import {validPlatform} from './lx-platforms.js'
import {displaySettings,validDisplay} from '../settings/display-settings.js'

export const backupActions=['exportBackup','previewBackup','restoreBackup']
const metadata=['source','sourceId','title','artist','album','duration','refs']
const refNames=['rid','mid','numericId','mediaMid','hash','albumAudioId','wyId','copyrightId','contentId','songId','albumId']
const maxBytes=3840*1024 // Leave room for the authenticated JSON envelope on Node.
class InvalidBackup extends Error{}
function check(condition){
 if(!condition)throw new InvalidBackup()
}
const record=v=>v&&typeof v==='object'&&!Array.isArray(v)
const integer=n=>Number.isSafeInteger(n)&&n>=0
const text=(s,max=1024)=>typeof s==='string'&&s.length<=max&&!s.includes('\0')
const id=s=>typeof s==='string'&&/^[a-z0-9_.:-]{1,256}$/i.test(s)
const stamp=s=>text(s,40)&&Number.isFinite(Date.parse(s))
const fields=(obj,keys)=>record(obj)&&Object.keys(obj).every(k=>keys.includes(k))
const sequence=a=>Array.isArray(a)&&a.length<=50000&&a.every(id)
const tables=['tracks','playlists','stars','stats','marks']

// Omit transient playback links, private file paths, script text and provider credentials.
// Preserve only provider identifiers and one level of alternate recordings.
function cleanRefs(raw){
 const out={}
 for(const k of refNames)if(raw?.[k]!=null&&id(String(raw[k])))out[k]=String(raw[k])
 return out
}
export function exportedTrack(row){
 const {id,source,sourceId,title,artist,album,duration,added}=row
 const raw=JSON.parse(row.refs||'{}')
 const refs=cleanRefs(raw)
 if(Array.isArray(raw?._alts)&&raw._alts.length){
  refs._alts=raw._alts.map(alt=>({
   source:alt.source,sourceId:alt.sourceId,title:alt.title,artist:alt.artist,album:alt.album||'',
   duration:alt.duration||0,refs:cleanRefs(alt.refs)
  }))
 }
 return {id,source,sourceId,title,artist,album,duration,added:added||null,refs}
}
function validateTrack(t,alt=false){
 check(fields(t,alt?metadata:[...metadata,'id','added']))
 check(validPlatform(t.source)&&id(t.sourceId)&&text(t.title)&&t.title.trim()&&text(t.artist)&&text(t.album))
 check(integer(t.duration)&&t.duration<=604800&&record(t.refs))
 if(!alt)check(t.id.startsWith('lx-')&&(t.added===null||stamp(t.added)))
 for(const [k,value] of Object.entries(t.refs)){
  if(!alt&&k==='_alts'){
   check(Array.isArray(value)&&value.length<=32)
   for(const item of value)validateTrack(item,true)
  }else check(refNames.includes(k)&&id(value))
 }
}
function validate(b){
 check(fields(b,['format','version','username','createdAt',...tables,'queue','settings']))
 check(b.format==='lx-music-gate'&&b.version===1&&stamp(b.createdAt))
 for(const name of tables){
  check(Array.isArray(b[name])&&b[name].length<=50000)
  const ids=new Set()
  for(const row of b[name]){
   check(id(row?.id)&&!ids.has(row.id))
   ids.add(row.id)
  }
 }
 for(const t of b.tracks)validateTrack(t)
 const keys=new Set()
 for(const p of b.playlists){
  check(fields(p,['id','name','comment','created','changed','shared','entries','importKey']))
  check(!p.id.startsWith('chart-')&&!isMix(p.id)&&text(p.name,256)&&p.name.trim()&&text(p.comment,4096))
  check(stamp(p.created)&&stamp(p.changed)&&[0,1].includes(p.shared)&&sequence(p.entries))
  if(p.importKey!==null){
   check(text(p.importKey,10100)&&/^(?:[a-f0-9]{32}|plsearch:(?:wy|tx|kg):\d{1,20}|wy:\d{1,20}:[a-f0-9]{32}:[a-f0-9]{32}:[01]{1,10000})$/.test(p.importKey))
   check(!keys.has(p.importKey))
   keys.add(p.importKey)
  }
 }
 for(const s of b.stars)check(fields(s,['id','at'])&&stamp(s.at))
 for(const s of b.stats)check(fields(s,['id','plays','lastMs','rating'])&&integer(s.plays)&&
  (s.lastMs===null||integer(s.lastMs)&&s.lastMs<=8640000000000000)&&integer(s.rating)&&s.rating<=5)
 for(const m of b.marks)check(fields(m,['id','position','comment','created','changed'])&&integer(m.position)&&
  text(m.comment,4096)&&stamp(m.created)&&stamp(m.changed))
 const q=b.queue
 if(q!==null)check(fields(q,['ids','idx','position','changed','changedBy'])&&sequence(q.ids)&&
  integer(q.idx)&&q.idx<Math.max(1,q.ids.length)&&integer(q.position)&&stamp(q.changed)&&text(q.changedBy,256))
 if(b.settings!==undefined){
  const s=b.settings
  check(fields(s,['display','quality','streamMode'])&&fields(s.display,['titleSuffix','includeChartsInPlaylists','enabledCharts','dedupeTracks','includePoolInSearch','includePlaylistsInSearch'])&&validDisplay(s.display))
  check(['auto','proxy','redirect'].includes(s.streamMode)&&['auto','128k','320k','flac','flac24bit'].includes(s.quality))
 }
}
export function fromStorage({tracks,playlists,stars,stats,marks,queue}){
 return {
  tracks:tracks.map(exportedTrack),playlists:playlists.map(row=>({...row,entries:JSON.parse(row.entries)})),
  stars,stats,marks,queue:queue?{...queue,ids:JSON.parse(queue.ids)}:null
 }
}

export async function accountBackup(request,username,store){
 const fail=(message,status=400)=>({body:{ok:false,message},status})
 const ok=body=>({body:{ok:true,...body},status:200})
 const exporting=request.action==='exportBackup'
 try{
  const admin=username==='lx'
  const b=exporting?{
   format:'lx-music-gate',version:1,username,createdAt:new Date().toISOString(),
   ...await store.read(),...(admin?{settings:await store.settings()}:{}),
  }:request.backup
  if(!record(b))return fail('请选择有效的 LX-MusicGate 备份文件。')
  if(b.username!==username)return fail('只能恢复当前账号的备份。',403)
  if(!admin&&(b.settings!==undefined||request.restoreSettings))return fail('仅主账号可恢复全局设置。',403)
  if(new TextEncoder().encode(JSON.stringify(b)).length>maxBytes)return fail('备份超过 3.75 MiB，未写入任何数据。',413)
  validate(b)
  if(exporting)return ok({backup:b})
  if(request.action==='previewBackup'){
   const counts=Object.fromEntries(tables.map(k=>[k,b[k].length]))
   return ok({counts:{...counts,queue:b.queue?1:0},hasSettings:!!b.settings})
  }
  check(request.action==='restoreBackup'&&request.confirm===true)
  if(request.restoreSettings===true)check(b.settings)
  if(request.restoreSettings&&b.settings?.streamMode==='auto'&&!store.autoPlayback)
   return fail('当前服务不支持自动播放模式，请取消恢复全局设置后再试。')
  const settings=request.restoreSettings===true?{...b.settings,display:displaySettings(b.settings.display)}:null
  await store.merge(b,settings)
  return ok({message:'已补入缺失的数据，保留了已有记录。'+(settings?'已恢复全局显示、音质和播放方式。':'')})
 }catch(error){
  if(error instanceof InvalidBackup)return fail(exporting?'账号数据不符合备份格式，未导出。':'备份格式、版本或记录无效，未写入任何数据。')
  return fail(exporting?'导出失败，请检查账号数据。':'恢复未完成，请检查存储状态后重试。',500)
 }
}
