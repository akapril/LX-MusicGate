import {failure} from '../shared/diagnostics.js'
import {validPlatform} from '../shared/lx-platforms.js'
import {resolveWithinBudget} from '../shared/playback-policy.js'

// Resolve exactly one declared platform/quality. Never traverse the normal
// fallback chain, warm playback caches, reveal signed links or request media.
export async function probeScript(list,data,search,resolve){
 const entry=list.find(item=>item.id===data.id)
 const {source,probeQuality:quality}=data
 const query=typeof data.query==='string'?data.query.trim():''
 if(!entry||!query||query.length>120||!validPlatform(source)||!entry.profile?.sources?.[source]?.includes(quality))
  return {ok:false,message:'请选择脚本支持的平台、音质，并填写测试歌曲。'}
 const start=Date.now()
 const finish=reason=>({ok:true,result:{ok:!reason,reason,source,quality,ms:Date.now()-start}})
 if(!search)return finish('no-search')
 return resolveWithinBudget(async signal=>{
  try{
   const rows=await search(query,[source])
   const row=rows.find(r=>r.source===source)
   if(!row)return finish('no-match')
   signal.throwIfAborted()
   const hit=await resolve(entry,row,quality,signal)
   return finish(hit?'':'unavailable')
  }catch(e){return finish(failure(e))}
 },()=>finish('timeout'))
}
