import {validPlatform} from '../shared/lx-platforms.js'
// Shared by the private server and Worker. Only the active source is exposed to the legacy editor.
export function scriptList(cfg,profile=cfg?.profile){
 if(Array.isArray(cfg?.scripts))return [...cfg.scripts].sort((a,b)=>a.priority-b.priority)
 if(!cfg?.script?.trim())return []
 return [{id:'active',script:cfg.script,profile,name:profile?.name||cfg.name||'',version:profile?.version||cfg.version||'',
  enabled:true,priority:0,updatedAt:cfg.updatedAt||null}]
}

export function enabledScripts(cfg,profile,source){
 return scriptList(cfg,profile).filter(s=>s.enabled!==false&&(source===undefined||validPlatform(source)&&(!s.profile?.sources||Object.hasOwn(s.profile.sources,source)&&s.profile.sources[source]?.length)))
}

export const metadata=(list,stats)=>list.map(item=>{
 const {id,name,version,enabled,priority,updatedAt,profile}=item
 const sources=Object.keys(profile?.sources||{}).filter(validPlatform).slice(0,16)
 const qualities=Object.fromEntries(sources.map(key=>[key,profile.sources[key]]))
 return {id,name,version,enabled,priority,updatedAt,sources,qualities,stats:stats?.(item)||null,
  linked:!!item.origin,canAuto:item.origin?.startsWith('https://')||false,autoUpdate:!!item.autoUpdate,
  previousVersion:item.previous?(item.previous.version||'未标注版本'):null,
  checkedAt:item.checkedAt||null,updateStatus:item.updateStatus||null}
})

export const scriptActions=['addScript','saveScript','toggleScript','moveScript','deleteScript',
 'checkScriptUpdate','applyScriptUpdate','setScriptAutoUpdate','rollbackScript']

export const revision=old=>new Date(Math.max(Date.now(),(Date.parse(old)||0)+1)).toISOString()

// Keep one previous body, never a recursive chain of older downloads.
export function replaceScript(old,script,profile,origin){
 if(old?.script===script&&old.profile&&!origin)return old
 const previous=old&&{script:old.script,version:old.version,origin:old.origin}
 return {id:old?.id||crypto.randomUUID(),name:profile.name||'',version:profile.version||'',
  script,profile,enabled:old?.enabled??true,updatedAt:revision(old?.updatedAt),
  priority:old?.priority,origin,previous}
}

export function updateScripts(list,data,profile){
 const next=[...list]
 const i=data.id==null?next.findIndex(s=>s.enabled!==false):next.findIndex(s=>s.id===data.id)
 if(i<0&&data.id!=null)throw Error('找不到脚本')
 if(data.action==='saveScript'||data.action==='addScript'){
  const index=data.action==='addScript'?-1:i
  const old=next[index]
  const item=replaceScript(old,data.script,profile,data.url?importAddress(data.url):undefined)
  if(old)next[index]=item
  else next.push(item)
 }else{
  if(!data.id||i<0)throw Error('请选择脚本')
  if(data.action==='deleteScript')next.splice(i,1)
  else if(data.action==='toggleScript'){
   if(typeof data.enabled!=='boolean')throw Error('无效的启用状态')
   next[i]={...next[i],enabled:data.enabled,updatedAt:revision(next[i].updatedAt)}
  }else if(data.action==='moveScript'){
   const to=data.position??i+(data.direction==='up'?-1:data.direction==='down'?1:0)
   if(!Number.isInteger(to)||to===i||!next[to])throw Error('无法移动脚本')
   next.splice(to,0,...next.splice(i,1))
  }else throw Error('无效操作')
 }
 return next.map((s,priority)=>({...s,priority,updatedAt:s.priority===priority?s.updatedAt:revision(s.updatedAt)}))
}

export function checkSource(script){
 if(typeof script!=='string'||!script.trim()||script.includes('\0')||new TextEncoder().encode(script).length>262144)
  throw Error('请输入有效脚本，最大 256 KiB')
 return script
}

// Both transports use a single hop. Count actual bytes even for chunked responses.
export async function readSource(body,status,size){
 if(status!==200||Number(size)>262144||!body)throw Error('无法导入脚本')
 const decoder=new TextDecoder('utf-8',{fatal:true})
 let bytes=0,text=''
 for await(const chunk of body){
  bytes+=chunk.byteLength
  if(bytes>262144)throw Error('脚本超过 256 KiB')
  text+=decoder.decode(chunk,{stream:true})
 }
 return checkSource(text+decoder.decode())
}

export function importAddress(value){
 if(typeof value!=='string'||!/^https?:\/\/[^/?#@]+(?:[/?]|$)/i.test(value)||/[\s\\]/.test(value))throw Error('无效地址')
 const url=new URL(value)
 if(!url.hostname.includes('.')||url.port||url.hash||url.hostname.startsWith('[')||/\.$|(?:^|\.)(?:localhost|internal|local|lan|localdomain|ts\.net|arpa|onion|invalid|test)$/i.test(url.hostname)||
  /^(?:0|10|127|169\.254|192\.(?:168|0|88\.99)|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|198\.(?:18|19|51\.100)|203\.0\.113|22[4-9]|2[3-5]\d)\./.test(url.hostname))
  throw Error('请使用公开 HTTP(S) 直链')
 return url.href
}
