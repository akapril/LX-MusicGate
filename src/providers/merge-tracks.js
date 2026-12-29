import {sourceRank,validPlatform} from '../shared/lx-platforms.js'
// Pure JS helper to merge duplicate recordings across music platforms in search results
// while preserving alternate candidates for faster parallel playback fallback.

const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
const stripParens=s=>String(s||'').replace(/[（(][^()（）]{0,48}[)）]/gu,' ').replace(/\s+/gu,' ').trim()
const normText=s=>norm(s).replace(/[()（）【】\[\]·・\-_,.，。!！?？'"“”‘’]/gu,'')
const versionTags=/(?:live|dj|remix|伴奏|纯音乐|翻唱|cover|3d|环绕|现场|演唱会|ktv|instrumental|acoustic|demo|sped|slowed|电音|降调|升调|钢琴版|吉他版|笛子版|合唱版|对唱版|男女对唱)/i


function versionSignature(title){
 const m=String(title||'').toLowerCase().match(new RegExp(versionTags.source,'gi'))
 return m?[...new Set(m)].sort().join(','):''
}

export function canMergeTracks(a,b){
 if(!a||!b)return false
 if(versionSignature(a.title)!==versionSignature(b.title))return false
 const af=normText(a.title),bf=normText(b.title)
 const ab=normText(stripParens(a.title)),bb=normText(stripParens(b.title))
 if((!af||af!==bf)&&(!ab||!bb||ab!==bb))return false
 const aa=normText(stripParens(a.artist)||a.artist),ba=normText(stripParens(b.artist)||b.artist)
 if(aa&&ba&&!ba.includes(aa)&&!aa.includes(ba))return false
 if(a.duration>0&&b.duration>0&&Math.abs(a.duration-b.duration)>5)return false
 return true
}

function compactAlt(row){
 const {alts:_ignored,...rest}=row
 return {
  id:rest.id,
  source:rest.source,
  sourceId:rest.sourceId,
  title:rest.title,
  artist:rest.artist,
  album:rest.album||'',
  duration:rest.duration||0,
  refs:rest.refs?{...rest.refs}:{},
  ...(rest.coverUrl?{coverUrl:rest.coverUrl}:{})
 }
}

// Groups identical recordings across platforms into one entry (preferring kw as primary)
// while keeping the original relative position of each group's first match.
export function mergeSearchRows(rows){
 if(!Array.isArray(rows))return []
 const groups=[]
 for(const row of rows){
  if(!validPlatform(row?.source)||!row?.sourceId)continue
  let matched=null
  for(const g of groups){
   if(g.some(x=>canMergeTracks(x,row))){matched=g;break}
  }
  if(matched)matched.push(row)
  else groups.push([row])
 }
 return groups.map(group=>{
  if(group.length===1)return group[0]
  const sorted=[...group].sort((a,b)=>(sourceRank[a.source]??9)-(sourceRank[b.source]??9))
  const primary={...sorted[0]}
  if(!primary.coverUrl)primary.coverUrl=sorted.find(x=>x.coverUrl)?.coverUrl||null
  if(!primary.album)primary.album=sorted.find(x=>x.album)?.album||''
  if(!primary.duration)primary.duration=sorted.find(x=>x.duration>0)?.duration||0
  const alts=sorted.slice(1).map(compactAlt)
  return {...primary,alts}
 })
}
