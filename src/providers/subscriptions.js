import {randomUUID,createHash} from 'node:crypto'
import {syncPlaylistBatch} from './playlist-sync.js'

export const subscriptionActions=['listSubscriptions','subscribePlaylist','syncSubscription','unsubscribePlaylist','pauseSubscription','resumeSubscription','retryFailedSubscriptions','retryUnmatchedSubscriptions','setPlaylistOrder']
const minute=60000,hour=60*minute,day=24*hour
const iso=ms=>new Date(ms).toISOString()
const failures={
 SYNC_PRIVATE:'无法读取私密歌单，请确认歌单已公开。',
 SYNC_MISSING:'找不到该歌单，请检查链接或 ID。',
 SYNC_EDITED:'本地歌单已编辑或删除，自动同步已暂停。请保留本地版本或取消订阅。',
 SYNC_CHANGED:'源歌单在同步期间发生变化，稍后会重新检查。',
 SYNC_INCOMPLETE:'未能取得完整的公开歌单，已保留原内容。',
 SYNC_TOO_LARGE:'歌单超过 10,000 首，已保留原内容。',
 SYNC_UNMATCHED:'未匹配到可用曲目，已保留原内容。',
 SYNC_EMPTY:'源歌单为空，已保留原内容。'
}
const unavailable='暂时无法读取或匹配公开歌单，稍后会重试。'
const busy='同步正在进行或已结束，请刷新列表查看。'
export const subscribed='此歌单已订阅，请在「我的订阅」中点击「立即同步」。'

function subscriptionId(input){
 const text=String(input||'').trim()
 if(!text||text.length>2048)return null
 if(/^\d+$/.test(text))return text
 // Parse the playlist route only. A song, album or user URL also carries an id.
 const link=/(?:^|\s|[：:])(?:https?:\/\/)?(?:[a-z0-9-]+\.)*music\.163\.com\/(?:#\/)?((?:m\/)?playlist[?\/][^\s]+)/i.exec(text)
 const route=link?.[1]||text
 const path=/^(?:m\/)?playlist\/(\d+)(?:[/?#]|$)/i.exec(route)
 if(path)return path[1]
 const query=/^(?:m\/)?playlist\?([^#]+)/i.exec(route)
 return query?new URLSearchParams(query[1]).get('id'):null
}

async function syncOne(id,service,{scheduled=false,continuation=false,initial=false,automatic=scheduled,revision}={}){
 const {store,readJson,search}=service
 const started=Date.now()
 const job=await store.claim(id,scheduled,continuation,revision)
 if(!job)return {message:busy}
 const {summary,progress}=job
 function record(next){
  const {status,message}=next
  const entry={status,message,automatic,lastRun:iso(started),durationMs:Math.max(0,Date.now()-started)}
  next.taskId??=randomUUID()
  next.history=[entry,...(summary.history||[])].slice(0,10)
 }
 try{
  const before=await store.find(id)
  if(summary.playlistId!==(before?.id??null)||
     progress.importKey&&before?.importKey!==progress.importKey)throw Error('SYNC_EDITED')
  const keepNative=typeof service.keepNative==='function'?!!await service.keepNative():!!service.keepNative
  const searchSources=typeof service.searchSources==='function'?await service.searchSources():service.searchSources
  const batch=await syncPlaylistBatch(id,{existing:before,...progress},{readJson,search,keepNative,searchSources})
  const tracks=batch.hits.map(store.snapshot)
  const {entries,importKey,saved,pending,matched,processed}=batch.finish(tracks.map(t=>t.id))
  const now=Date.now(),{total,name}=batch
  const next={...summary,name,matched,total,processed,
   playlistId:before?.id||(pending?null:'pl-'+randomUUID()),
   lastSync:pending?summary.lastSync:iso(now),
   nextSync:iso(now+(pending?minute:day)),
   status:pending?'syncing':'ready',
   message:pending?'已处理 '+processed+'/'+total+' 首，正在同步。':
    '已同步 '+matched+'/'+total+' 首。'+(matched<total?'未匹配的曲目将在下次重试。':'')}
  const state={pending,saved:saved||progress.saved,importKey:importKey||before?.importKey}
  record(next)
  if(!await store.save(job,next,state,{before,tracks,entries,importKey}))throw Error('SYNC_EDITED')
  if(!pending&&entries!==before?.entries)service.published?.(saved.slots)
  return {next:pending?id:null,message:next.message}
 }catch(error){
  const code=error.message
  const conflict=code==='SYNC_EDITED'
  const message=failures[code]||unavailable
  if(initial&&['SYNC_MISSING','SYNC_PRIVATE','SYNC_TOO_LARGE','SYNC_EMPTY'].includes(code)){
   await store.remove(id,job.token)
   return {invalid:true,message}
  }
  const reset=conflict||['SYNC_CHANGED','SYNC_INVALID','SYNC_UNMATCHED'].includes(code)
  const backoff=progress.backoff?Math.min(day,progress.backoff*2):hour
  const next={...summary,status:conflict?'conflict':'error',message,
   nextSync:conflict?null:iso(Date.now()+(code==='SYNC_TOO_LARGE'?day:backoff))}
  const retry={...progress,backoff}
  record(next)
  if(reset)retry.pending=null
  // A cancellation or another owner of the lease wins over this late reply.
  if(!await store.save(job,next,retry))return {message:busy}
  return {message}
 }
}

export async function subscriptionRequest(data,service,scheduled=true){
 const fail=(message,status=400)=>({status,body:{ok:false,message}})
 if(!service)return fail('当前账号的歌单库不可用。',503)
 const {store,search}=service
 try{
  const {action}=data
  const respond=async(result={})=>({status:200,body:{ok:true,next:null,...result,...(scheduled?{}:{automaticDisabled:true}),subscriptions:await store.list()}})
  if(action==='listSubscriptions')return await respond()
  if(action==='setPlaylistOrder'){
   if(data.moveId!==undefined){
    const pid=subscriptionId(data.moveId)
    const to=Number(data.to)
    if(typeof pid!=='string'||!/^[1-9]\d{0,19}$/.test(pid))return fail('无效的网易云歌单 ID。')
    if(!Number.isSafeInteger(to)||to<1||to>2000)return fail('请输入 1 至 2000 之间的排序位置。')
    if(!await store.has(pid))return fail('未找到此订阅。',404)
    const current=(await store.list()).map(r=>String(r.id)).filter(x=>x!==pid)
    const idx=Math.min(current.length,to-1)
    current.splice(idx,0,pid)
    const saved=await store.saveOrder(current)
    if(!saved)return fail('未能保存歌单顺序，请重试。',403)
    return await respond({saved,position:idx+1,message:idx===0?'已置顶该歌单，播放器刷新歌单列表后生效。':'已移动到第 '+(idx+1)+' 位，播放器刷新歌单列表后生效。'})
   }
   if(!Array.isArray(data.ids)||!data.ids.length||data.ids.length>2000)return fail('请提供 1 至 2000 个有效的网易云歌单 ID。')
   const ids=[],seen=new Set()
   for(const raw of data.ids){
    const pid=subscriptionId(raw)
    if(typeof pid!=='string'||!/^[1-9]\d{0,19}$/.test(pid))return fail('包含无效的网易云歌单 ID。')
    if(!seen.has(pid)){seen.add(pid);ids.push(pid)}
   }
   const saved=await store.saveOrder(ids)
   if(!saved)return fail('未能保存歌单顺序，请重试。',403)
   return await respond({saved,message:'已按网易云顺序记录 '+saved+' 张歌单，播放器刷新歌单列表后生效。'})
  }
  if(action==='retryFailedSubscriptions'){
   const retried=await store.retryFailed()
   const message=retried?
    (scheduled?'已将 '+retried+' 张失败订阅加入后台重试队列。':'已重置 '+retried+' 张失败订阅；自动同步已关闭，请点击「立即同步」。'):
    '当前没有需要重试的失败订阅。'
   return await respond({retried,message})
  }
  if(action==='retryUnmatchedSubscriptions'){
   const retried=await store.retryUnmatched()
   const message=retried?
    (scheduled?'已将 '+retried+' 张含未匹配曲目的已同步订阅加入后台重排队列。':'已重置 '+retried+' 张订阅；自动同步已关闭，请点击「立即同步」。'):
    '当前没有含未匹配曲目的已同步订阅。'
   return await respond({retried,message})
  }
  const add=action==='subscribePlaylist'
  if(add&&Array.isArray(data.inputs)){
   if(!search)return fail('当前未开启在线搜索。')
   if(!data.inputs.length||data.inputs.length>500)return fail('一次最多批量订阅 500 张公开歌单。')
   const ids=[],seen=new Set()
   for(const raw of data.inputs){
    const pid=subscriptionId(raw)
    if(typeof pid!=='string'||!/^[1-9]\d{0,19}$/.test(pid))return fail('包含无效的网易云歌单链接或 ID。')
    if(!seen.has(pid)){seen.add(pid);ids.push(pid)}
   }
   let added=0,existing=0
   for(const pid of ids){
    if(await store.add(pid))added++;else existing++
   }
   const message=added?'已将 '+added+' 张公开歌单加入订阅队列'+(existing?'（跳过 '+existing+' 张已订阅）':'')+(scheduled?'，后台将自动同步。':'，自动同步已关闭，可手动同步。'):
    '所选 '+existing+' 张歌单均已订阅，可在「我的订阅」查看。'
   return await respond({added,existing,message})
  }
  const id=add?subscriptionId(data.input):data.id
  if(typeof id!=='string'||!/^[1-9]\d{0,19}$/.test(id))return fail('请输入有效的网易云公开歌单链接或 ID。')
  if(action==='unsubscribePlaylist'){
   await store.remove(id)
   return await respond({message:'已取消订阅，保留已同步的歌单。'})
  }
  if(action==='pauseSubscription'||action==='resumeSubscription'){
   if(!await store.has(id))return fail('未找到此订阅。',404)
   const paused=action==='pauseSubscription'
   if(!await store.pause(id,paused))return fail('订阅状态已变化，请刷新列表。',409)
   return await respond({message:paused?'已暂停同步，保留当前进度。':scheduled?'已恢复同步，后台将继续处理。':'已恢复订阅，自动同步已关闭，可手动同步。'})
  }
  if(!search)return fail('当前未开启在线搜索。')
  if(add){
   if(!await store.add(id))return await respond({message:'已订阅此歌单，可在我的订阅中手动同步。'})
   if(data.defer===true)return await respond({message:scheduled?'已加入订阅队列，后台将自动同步。':'已加入订阅，自动同步已关闭，可手动同步。'})
  }else if(!await store.has(id))return fail('未找到此订阅。',404)
  const result=await syncOne(id,service,{initial:add,continuation:!add&&data.continue===true})
  if(result.invalid)return fail(result.message)
  return await respond(result)
 }catch{return fail('订阅操作未完成，请稍后重试。',503)}
}

// Rotate unfinished lists behind other due accounts. Workers use one batch
// per invocation since each song can consume three outbound requests.
export async function runDueSubscriptions(rows,getService,budget=1,beforeBatch){
 const start=Date.now(),queue=[...rows]
 let ran=0
 while(queue.length&&budget>0&&Date.now()-start<20000){
  if(beforeBatch&&!await beforeBatch())return true
  budget--
  const {username,sourceId,resume}=queue.shift()
  try{
   const service=getService(username)
   if(!service?.search)continue
   ran++
   const result=await syncOne(sourceId,service,resume?{continuation:true,automatic:true}:{scheduled:true})
   if(result.next)queue.push({username,sourceId,resume:true})
  }catch{console.warn('Playlist sync deferred')}
 }
 return ran>0&&(queue.length>0||budget<=0||Date.now()-start>=20000)
}

// The administrator can manage a subscription by an opaque task reference.
// No source URL, playlist name or track IDs leave the owner's account.
export function subscriptionTask(row,service){
 const s=JSON.parse(row.summary)
 const {history=[],paused=false}=s
 const previous=history[0]
 const active=row.leaseUntil>Date.now()
 const id='sub-'+createHash('sha256').update(row.username+'|'+(s.taskId||row.revision)).digest('hex')
 return {
  task:{id,name:'歌单订阅',owner:row.username,history,paused,
   status:active?'running':paused?'paused':s.status,message:s.message,
   started:active?iso(row.leaseUntil-90000):null,
   lastRun:previous?.lastRun??s.lastSync,nextRun:s.nextSync,
   durationMs:previous?.durationMs??null,processed:s.processed,total:s.total},
  async control(action){
   if(action==='runTask'){
    if(!service.search)return {completed:false,message:'当前未开启在线搜索。'}
    const result=await syncOne(s.id,service,{revision:row.revision})
    return {completed:Object.hasOwn(result,'next'),message:result.message}
   }
   const stop=action==='pauseTask'
   if(!await service.store.pause(s.id,stop,row.revision))return null
   return {message:stop?'已暂停订阅同步。':'已恢复订阅同步。'}
  }
 }
}
