import {createHash} from 'node:crypto'
import {checkSource,importAddress,updateScripts,replaceScript,revision} from './lx-scripts.js'

const day=86400000,hour=3600000
const reject=()=>{throw Error('SCRIPT_CHANGED')}
function newer(version,base){
 const parts=text=>/^v?\d{1,9}(?:\.\d{1,9}){0,4}$/i.test(text)?text.replace(/^v/i,'').split('.').map(Number):null
 const a=parts(version),b=parts(base)
 if(!a||!b)return false
 for(let i=0;i<Math.max(a.length,b.length);i++){
  const diff=(a[i]||0)-(b[i]||0)
  if(diff)return diff>0
 }
 return false
}

function compatible(old,profile){
 return old.name===profile.name&&Object.entries(old.profile?.sources||{}).every(([key,qualities])=>
  qualities.every(q=>profile.sources[key]?.includes(q)))
}

// Scheduled callers pass null. Advance at most one due HTTPS entry per tick.
// Manual updates are bound to the exact reviewed bytes and the local revision.
export async function changeScripts(list,data,{importer,describe,previous=entry=>entry.previous}){
 const scheduled=data===null
 if(scheduled){
  const due=list.filter(s=>s.enabled&&s.autoUpdate&&s.origin?.startsWith('https://')&&(s.nextCheck||0)<=Date.now())
   .sort((a,b)=>(a.nextCheck||0)-(b.nextCheck||0))[0]
  if(!due)return null
  data={action:'applyScriptUpdate',id:due.id,updatedAt:due.updatedAt}
 }
 const {action,id}=data
 if(['addScript','saveScript','toggleScript','moveScript','deleteScript'].includes(action)){
  let profile
  if(action==='addScript'||action==='saveScript'){
   const script=checkSource(data.url?await importer(importAddress(data.url)):data.script)
   profile=await describe(script)
   data={...data,script}
  }
  return {scripts:updateScripts(list,data,profile)}
 }
 const entry=list.find(s=>s.id===id)
 if(!entry||data.updatedAt!==entry.updatedAt)reject()
 const result=(item,metadataOnly=false)=>({scripts:list.map(old=>old===entry?item:old),metadataOnly})
 if(action==='rollbackScript'){
  if(!entry.previous)reject()
  const backup=await previous(entry)
  const profile=await describe(checkSource(backup.script))
  return result(replaceScript(entry,backup.script,profile,backup.origin))
 }
 if(!entry.origin)reject()
 if(action==='setScriptAutoUpdate'){
  if(!entry.origin.startsWith('https://')||typeof data.enabled!=='boolean')reject()
  return result({...entry,autoUpdate:data.enabled,nextCheck:0,updatedAt:revision(entry.updatedAt)},true)
 }
 const checked=(item,updateStatus)=>({...item,checkedAt:new Date().toISOString(),updateStatus,
  nextCheck:Date.now()+(updateStatus==='failed'?hour:day)})
 try{
  const script=checkSource(await importer(importAddress(entry.origin)))
  const changed=entry.script!==script
  const profile=changed?await describe(script):entry.profile
  const digest=createHash('sha256').update(script).digest('hex')
  if(action==='checkScriptUpdate'){
   return {preview:{changed,digest,name:profile.name,version:profile.version,compatible:compatible(entry,profile)}}
  }
  if(action!=='applyScriptUpdate'||(!scheduled&&digest!==data.digest))reject()
  if(!changed)return result(checked(entry,'current'),true)
  if(scheduled&&(!newer(profile.version,entry.version)||!compatible(entry,profile)))reject()
  const item=replaceScript(entry,script,profile,entry.origin)
  return result(checked({...item,autoUpdate:entry.autoUpdate&&compatible(entry,profile)},'updated'))
 }catch(error){
  if(!scheduled)throw error
  return result(checked(entry,'failed'),true)
 }
}
