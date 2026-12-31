import {createHash} from 'node:crypto'
import {kugouRows,kugouUrl,neteaseRow} from './chart-tracks.js'
import {defaultHeaders,readNeteasePlaylist} from './netease-core.js'
import {kugouCharts,neteaseCharts} from '../settings/display-settings.js'

export const poolDay=86400000
export const poolDue=({updatedAt},now=Date.now())=>!(Date.parse(updatedAt)>now-poolDay)
export const poolActions=new Set(['getAlbumList','getAlbumList2','getArtists','getArtist','getAlbum','getIndexes','search','search2','search3','getScanStatus'])
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
const norm=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
const sources=['kw','tx','kg','wy']

export function mergePool(rows,limit=5000){
 const ids=new Set(),names=new Set(),selected=new Set()
 for(const source of sources){
  for(const row of rows){
   if(row.source!==source||!row.id||!row.title||!row.artist)continue
   const key=norm(row.title)+'\0'+norm(row.artist)
   if(ids.has(row.id)||names.has(key))continue
   ids.add(row.id)
   names.add(key)
   selected.add(row)
  }
 }
 // Resolve source conflicts before truncating in freshness order.
 const out=[]
 for(const row of rows){
  if(out.length>=limit)break
  if(selected.delete(row))out.push(row)
 }
 return out
}

function distinct(items,field,excluded,limit){
 const ids=new Set()
 for(const item of items||[]){
  const id=String(item?.[field])
  if(/^\d{1,20}$/.test(id)&&!excluded.has(id))ids.add(id)
  if(ids.size===limit)break
 }
 return [...ids]
}

export async function fetchPool({cloud=false,request=fetch}={}){
 const ranks=cloud?6:10,perCategory=cloud?1:2
 const cats=['华语','欧美','日语','粤语','流行'].slice(0,cloud?3:5)
 const kgCore=new Set(kugouCharts.map(c=>c.rankId))
 const wyCore=new Set(neteaseCharts.map(c=>c.topId))
 async function read(url){
  const headers=url.startsWith('https://music.163.com/')?defaultHeaders:{}
  const res=await request(url,{headers,redirect:'manual',signal:AbortSignal.timeout(4000)})
  if(res.status!==200)throw Error('Unavailable')
  return res.json()
 }
 const safe=async fn=>{try{return await fn()}catch{return []}}
 const [kg,wy,...lists]=await Promise.all([
  safe(async()=>distinct((await read('http://mobilecdnbj.kugou.com/api/v3/rank/list?version=9108&plat=0&showtype=2&parentid=0&apiver=6&area_code=1&withsong=0')).data.info,'rankid',kgCore,ranks)),
  safe(async()=>distinct((await read('https://music.163.com/api/toplist')).list,'id',wyCore,ranks)),
  ...cats.map(cat=>safe(async()=>{
   const data=await read('https://music.163.com/api/playlist/list?cat='+encodeURIComponent(cat)+'&order=hot&limit='+perCategory+'&offset=0')
   return distinct(data.playlists,'id',wyCore,perCategory)
  }))
 ])
 // Avoid extra song/detail subrequests on Workers (20 public requests maximum).
 const playlistJson=url=>cloud&&url.includes('/song/detail')?{}:read(url)
 const groups=await Promise.all([
  ...kg.map(id=>safe(async()=>kugouRows(await read(kugouUrl(id)),digest))),
  ...[...new Set([...wy,...lists.flat()])].map(id=>safe(async()=>{
   const pl=await readNeteasePlaylist(id,playlistJson,100)
   return pl.tracks.map(t=>neteaseRow(t,digest))
  }))
 ])
 return mergePool(groups.flat(),cloud?2500:5000)
}
