import {publicSong} from './catalog.js'

export const dailyId='auto-daily'
export const defaultRecommendations=Object.freeze({enabled:true,limit:30,personal:10,includePool:true,includeCharts:true})

export function validRecommendations(value){
 return value!=null&&Object.keys(value).length===5&&
  typeof value.enabled==='boolean'&&typeof value.includePool==='boolean'&&typeof value.includeCharts==='boolean'&&
  Number.isInteger(value.limit)&&value.limit>=1&&value.limit<=50&&
  Number.isInteger(value.personal)&&value.personal>=0&&value.personal<=value.limit
}

export function readRecommendations(raw){
 if(raw){
  try{
   const settings=JSON.parse(raw)
   if(validRecommendations(settings))return settings
  }catch{}
 }
 return defaultRecommendations
}

// Preserve today's existing snapshot on upgrade. Only the private cache key
// includes policy fields. Subsonic dates and the ranking seed stay ISO dates.
export function dailyKey(stamp,settings=defaultRecommendations){
 const fields=Object.keys(defaultRecommendations)
 return fields.every(k=>settings[k]===defaultRecommendations[k])?stamp:
  stamp+'|'+fields.map(k=>Number(settings[k])).join('.')
}
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
export const playable=s=>s.playable!==false&&(!s.id.startsWith('lx-')||!!s.fileId||!!s.onlinePlayable)
const recording=s=>JSON.stringify([norm(s.artist),norm(s.displayTitle||s.title).replace(/(?:〔[^〕]*〕|\((?:在线公版|mp3)\))$/u,''),s.duration])
const prefer=s=>s.fileId?0:s.suffix==='mp3'?2:1
export function unique(songs,seed){
 // A linked imported track and a local track can have different names and
 // album ids. Deduplicate the file first, then the two public encodings.
 const byFile=new Map(),byTitle=new Map()
 for(const s of songs){
  if(!playable(s))continue
  const key=s.fileId||s.id
  if(seed&&key===(seed.fileId||seed.id))continue
  const prev=byFile.get(key)
  if(!prev||prefer(s)>prefer(prev))byFile.set(key,s)
 }
 const skip=seed&&recording(seed)
 for(const s of byFile.values()){
  const key=recording(s)
  if(key===skip)continue
  const prev=byTitle.get(key)
  if(!prev||prefer(s)>prefer(prev))byTitle.set(key,s)
 }
 return [...byTitle.values()]
}

export function taste(s,stars){
 return (stars.has(s.id)?3:0)+(stars.has(s.albumId)?1:0)+(stars.has(s.artistId)?1:0)+
  (s.userRating||0)*.6+Math.min(3,Math.log1p(s.playCount||0))
}
export function rank(songs,score){
 return songs.map(song=>({song,value:score(song)})).sort((a,b)=>b.value-a.value).map(r=>r.song)
}
export function recommend(songs,stars,random){
 const candidates=unique(songs)
 const artists=new Map(),genres=new Map()
 for(const s of songs){
  const affinity=taste(s,stars)
  if(affinity){
   artists.set(s.artist,Math.max(affinity,artists.get(s.artist)||0))
   if(s.genre)genres.set(s.genre,Math.max(affinity,genres.get(s.genre)||0))
  }
 }
 // Weighted sampling without replacement. Keep an exploration component for
 // unheard tracks, and use separate entropy for shuffle and the daily mix.
 return rank(candidates,s=>{
  const weight=1+(!s.playCount?1:0)+taste(s,stars)+(artists.get(s.artist)||0)*.5+(genres.get(s.genre)||0)*.25
  return Math.log(Math.max(Number.EPSILON,random(s.id)))/weight
 })
}

// Shanghai midnight expressed in UTC, independent of the server timezone.
export function dailyStamp(now=Date.now()){
 const day=86400000,offset=8*3600000
 return new Date(Math.floor((now+offset)/day)*day-offset).toISOString()
}

export function daily(songs,stars=new Map(),username='lx',day=dailyStamp(),settings=defaultRecommendations){
 if(!settings.enabled)return []
 const ranked=recommend(songs,stars,id=>{
  // A stable shuffle per account and day. The result is saved on first use.
  let n=2166136261
  for(const ch of day+'/'+username+'/'+id)n=Math.imul(n^ch.codePointAt(0),16777619)
  n=Math.imul(n^(n>>>16),0x7feb352d)
  n=Math.imul(n^(n>>>15),0x846ca68b)
  return ((n^(n>>>16))>>>0)/4294967296
 })

 // On large public catalogs the personal part of the mix would vanish.
 const chosen=new Set(ranked.filter(song=>taste(song,stars)>0).slice(0,settings.personal))
 for(const song of ranked){
  if(chosen.size===settings.limit)break
  chosen.add(song)
 }
 return ranked.filter(song=>chosen.has(song))
}

export function dailyPlaylist(username,day,songs,detail,settings=defaultRecommendations){
 const coverArt=songs.find(s=>s.coverArt)?.coverArt
 return {id:dailyId,name:'每日推荐',owner:username,public:false,created:day,changed:day,
  comment:'根据收藏、评分和播放记录，每天为你推荐最多 '+settings.limit+' 首歌。',
  songCount:songs.length,duration:songs.reduce((sum,s)=>sum+(s.duration||0),0),
  ...(coverArt?{coverArt}:{}),...(detail?{entry:songs.map(publicSong)}:{})}
}
