import {parseKuwo} from './provider-search.mjs'
import {decodeHtml} from '../shared/track.js'
import {metadataCache} from '../shared/metadata-cache.js'
import {isSafePublicHttpUrl} from '../shared/public-url.js'

const maxBioLen=2000
const maxArtistLen=80
const multiArtist=/[、&/]|(?:\s+(?:feat(?:uring)?|ft)\.?\s+)/iu

export function kuwoArtistInfoUrl(name){
 return 'https://search.kuwo.cn/r.s?stype=artistinfo&artist='+encodeURIComponent(name)+'&encoding=utf8&rformat=json'
}

export function cleanArtistName(raw){
 if(typeof raw!=='string')return ''
 const name=raw.normalize('NFKC').trim().replace(/\s+/gu,' ')
 if(!name||name.length>maxArtistLen||/[\p{Cc}\p{Cf}]/u.test(name)||multiArtist.test(name))return ''
 return name
}

function safeArtistImage(raw){
 if(typeof raw!=='string'||raw.length>2048)return null
 const url=raw.trim().replace(/^http:\/\//i,'https://')
 if(!/^https:\/\//i.test(url)||!isSafePublicHttpUrl(url))return null
 try{
  const host=new URL(url).hostname
  return /(?:^|\.)kuwo\.cn$/i.test(host)&&!host.startsWith('[')?url:null
 }catch{return null}
}

export function parseArtistInfoText(text){
 if(typeof text!=='string'||!text.trim())return null
 let data
 try{data=parseKuwo(text)}catch{return null}
 if(!data||typeof data!=='object'||data.total==='0'||!data.name)return null
 const rawBio=typeof data.desc==='string'&&data.desc.trim()?data.desc:(typeof data.info==='string'?data.info:'')
 const lines=rawBio.split(/\r?\n+/).map(line=>decodeHtml(line)).filter(Boolean)
 const biography=lines.join('\n').slice(0,maxBioLen).trim()
 const imageUrl=safeArtistImage(data.hts_pic)
 if(!biography&&!imageUrl)return null
 return {biography:biography||null,imageUrl}
}

export function createArtistInfoFetcher({readText,ttl=6*60*60*1000,missTtl=30*60*1000,entries=300}={}){
 const cache=metadataCache({entries,ttl,missTtl,bytes:2*1024*1024})
 return async function fetchArtistInfo(rawName){
  const name=cleanArtistName(rawName)
  if(!name||!readText)return null
  const key='artist:'+name.toLowerCase()
  return cache.load(key,async()=>{
   const text=await readText(kuwoArtistInfoUrl(name))
   return parseArtistInfoText(text)
  })
 }
}
