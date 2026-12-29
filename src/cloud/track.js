import {createHash} from 'node:crypto'
import {platforms} from '../shared/lx-platforms.js'

export const digest32=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
export const clean=s=>String(s??'').replace(/[\x00-\x1f\x7f]/g,' ').trim()

const htmlEntities={amp:'&',lt:'<',gt:'>',nbsp:' ',quot:'"',apos:"'"}
export const decodeHtml=s=>String(s||'').replace(/\\(?:&|u0026)/gi,'&').replace(/<\/?em>/gi,'').replace(/&(amp|lt|gt|nbsp|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi,(_,n)=>{
 const k=n.toLowerCase()
 if(k[0]!=='#')return htmlEntities[k]
 const c=k.startsWith('#x')?parseInt(k.slice(2),16):Number(k.slice(1))
 return c>0&&c<=0x10ffff&&!(c>=0xd800&&c<=0xdfff)?String.fromCodePoint(c):''
}).replace(/\s+/gu,' ').trim()

export function formatSong(row,added,cloudTitleSuffix){
 const label=[platforms[row.source]||row.source,'LX 点播'].filter(Boolean).join(' · ')
 const title=cloudTitleSuffix&&label?row.title+' 〔'+label+'〕':row.title
 const artistId='lxr-'+digest32(row.artist),albumId='lxa-'+digest32([row.artist,row.album||''])
 return {
  id:row.id,source:row.source,title,artist:row.artist,artistId,
  album:row.album||'在线曲库',albumId,parent:albumId,type:'music',isDir:false,isVideo:false,
  duration:row.duration||0,coverArt:row.id,suffix:'mp3',contentType:'audio/mpeg',
  ...(added||row.added?{created:added||row.added}:{}),onlinePlayable:true
 }
}
