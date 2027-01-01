import {publicSong} from './catalog.js'

export const dailyId='auto-daily'
export const mixes=[
 {id:dailyId,name:'每日推荐',stamp:dailyStamp,pick:daily},
 {id:'auto-roaming',name:'私人漫游',stamp:roamingStamp,pick:roaming}
]
export const isMix=id=>mixes.some(m=>m.id===id)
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
export function mixKey(mix,stamp,settings){
 if(mix.id===dailyId)return dailyKey(stamp,settings)
 // Changing the daily reserve must not evict an in-progress roaming set.
 const {limit,includePool,includeCharts}=settings
 return stamp+'|'+[Math.min(30,limit),+includePool,+includeCharts].join('.')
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
export function recommend(songs,stars,random,candidates=unique(songs)){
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

function stableShuffle(stamp,username){
 let seed=2166136261
 for(const ch of stamp+'/'+username+'/')seed=Math.imul(seed^ch.codePointAt(0),16777619)
 return id=>{
  let n=seed
  for(const ch of id)n=Math.imul(n^ch.codePointAt(0),16777619)
  n=Math.imul(n^(n>>>16),0x7feb352d)
  n=Math.imul(n^(n>>>15),0x846ca68b)
  return ((n^(n>>>16))>>>0)/4294967296
 }
}

// Both mixes learn from the entire history, but deduplicate candidates once.
export function mixPicker(songs,stars,username,settings){
 const candidates=unique(songs)
 return (mix,stamp,previous)=>mix.pick(songs,stars,username,stamp,settings,{candidates,previous})
}

export function daily(songs,stars=new Map(),username='lx',day=dailyStamp(),settings=defaultRecommendations,{candidates}={}){
 if(!settings.enabled)return []
 const ranked=recommend(songs,stars,stableShuffle(day,username),candidates)

 // On large public catalogs the personal part of the mix would vanish.
 const chosen=new Set(ranked.filter(song=>taste(song,stars)>0).slice(0,settings.personal))
 for(const song of ranked){
  if(chosen.size===settings.limit)break
  chosen.add(song)
 }
 return ranked.filter(song=>chosen.has(song))
}

export function mixPlaylist(username,day,songs,detail,settings,mix){
 const coverArt=songs.find(s=>s.coverArt)?.coverArt
 return {id:mix.id,name:mix.name,owner:username,public:false,created:day,changed:day,
  comment:mix.id!==dailyId?'根据听歌偏好探索相似歌曲，每两小时更新，最多 '+Math.min(settings.limit,30)+' 首。':
   '根据收藏、评分和播放记录，每天为你推荐最多 '+settings.limit+' 首歌。',
  songCount:songs.length,duration:songs.reduce((sum,s)=>sum+(s.duration||0),0),
  ...(coverArt?{coverArt}:{}),...(detail?{entry:songs.map(publicSong)}:{})}
}

export function roamingStamp(now=Date.now()){
 const interval=2*3600000
 return new Date(Math.floor(now/interval)*interval).toISOString()
}

export function roaming(songs,stars,username,stamp,settings,{previous,candidates=unique(songs)}={}){
 if(!settings.enabled)return []
 const artists=new Map(),albums=new Map(),genres=new Map()
 const recent=new Set(),last=new Set(previous)
 const since=Date.parse(stamp)-86400000
 const random=stableShuffle('roaming/'+stamp,username)
 const remember=(map,key,value)=>{if(key)map.set(key,Math.max(value,map.get(key)||0))}
 for(const song of songs){
  if(song.played&&Date.parse(song.played)>=since)recent.add(song.fileId||song.id)
  const affinity=taste(song,stars)
  if(!affinity)continue
  remember(artists,norm(song.artist),affinity)
  remember(albums,song.albumId,affinity)
  remember(genres,norm(song.genre),affinity)
 }

 // Fill from fresh tracks first. A small catalog can reuse the last set,
 // then recently played songs, without duplicating recordings in this set.
 const buckets=Array.from({length:3},()=>[[],[]])
 for(const song of candidates){
  const artist=norm(song.artist)
  const match=(artists.get(artist)||0)+(albums.get(song.albumId)||0)+(genres.get(norm(song.genre))||0)*.25
  const score=2*match+random(song.id)+(song.playCount?0:1)
  const tier=recent.has(song.fileId||song.id)?2:last.has(song.id)?1:0
  buckets[tier][match?0:1].push({song,artist,score})
 }
 const result=[]
 const limit=Math.min(settings.limit,30)
 let prior
 for(const queues of buckets){
  for(const queue of queues)queue.sort((a,b)=>b.score-a.score)
  while(result.length<limit&&(queues[0].length||queues[1].length)){
   // Reserve every third turn for exploration. Prefer switching artists
   // over taking a second song from the same artist in succession.
   const first=result.length%3===2?1:0
   let queue=queues[first],index=queue.findIndex(t=>t.artist!==prior)
   if(index<0){
    const other=queues[1-first]
    index=other.findIndex(t=>t.artist!==prior)
    if(index>=0||!queue.length)queue=other
   }
   const [next]=queue.splice(Math.max(index,0),1)
   result.push(next.song)
   prior=next.artist
  }
  if(result.length===limit)break
 }
 return result
}
