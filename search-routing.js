// Only authenticated, explicit text searches may leave the private service.
// Synchronisation and local-only queries must never be sent to catalog providers.
const providers={酷我:'kw',酷我音乐:'kw',qq:'tx',qq音乐:'tx',酷狗:'kg',酷狗音乐:'kg',本地:'local'}
export async function routeSearch(action,p,remote,method){
 if(!['search','search2','search3'].includes(action))return
 let q=(action==='search'?p.get('any')||[p.get('artist'),p.get('album'),p.get('title')].filter(Boolean).join(' '):p.get('query'))||''
 q=q.normalize('NFKC').trim().replace(/^[*"“《]+|[*"”》]+$/gu,'').trim()
 const playable=/^可播放(?:$|\s+|:\s*)/u.exec(q)
 if(playable)q=q.slice(playable[0].length).trim()
 const service=/^授权(?:曲库)?(?:(?:\s+|:\s*)(.*))?$/u.exec(q)
 if(service){
  p.set('query',(service[1]||'').trim())
  return {selected:'service',rows:[],...(playable?{playable:true}:{})}
 }
 const m=/^(酷我音乐|QQ音乐|酷狗音乐|酷我|QQ|酷狗|本地)(?:\s+|:\s*)(.+)$/iu.exec(q)
 const selected=m&&providers[m[1].toLowerCase()]
 if(selected)q=m[2].trim()
 p.set('query',q)
 const scope={selected,rows:[],...(playable?{playable:true}:{})}
 if(!q||/(?:^|[^0-9])302(?:[^0-9]|$)|直连/u.test(q)||selected==='local'||!remote||method==='HEAD'||p.get('scope')==='local'||
    !['','0','1','-1'].includes(p.get('musicFolderId')||'')||
    q.length>96||/[\x00-\x1f\x7f/\\@=]/u.test(q)||
    /(?:^|\s)(?:cookie|token|secret|bearer|api[_-]?key|password|密码|密钥|口令)\b|\d{10,}|[A-Za-z0-9_-]{36,}/iu.test(q)||
    ['本地','维基共享资源','在线公版','私人曲库','仅记录','音乐库','酷我','酷狗','QQ音乐','每日推荐'].includes(q)||
    (q.length<2&&/^[\x00-\x7f]$/.test(q)))return scope
 try{
  const rows=await remote(q,selected?[selected]:['kw','tx','kg'])
  if(Array.isArray(rows))scope.rows=rows.slice(0,60)
 }catch{/* A catalog outage must not break the user's own library. */}
 return scope
}
