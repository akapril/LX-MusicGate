import {createProviderSearch} from '../providers/provider-search.mjs'
import {digest32} from './track.js'

// Keep Cloud's existing IDs and cover hints, including those of fallback recordings.
function cloudTrack(track,raw){
 const {source,sourceId}=track
 let coverUrl=null
 if(source==='kw'){
  const path=raw.web_albumpic_short
  if(typeof path==='string'&&/^[0-9a-zA-Z/_.-]+\.(?:jpg|jpeg|png|webp)$/i.test(path)){
   coverUrl='https://img4.kuwo.cn/star/albumcover/'+path.replace(/^120\//,'300/')
  }
 }else if(source==='tx'){
  if(typeof raw.albummid==='string'&&/^[A-Za-z0-9]{4,40}$/.test(raw.albummid)){
   coverUrl='https://y.gtimg.cn/music/photo_new/T002R300x300M000'+raw.albummid+'.jpg'
  }
 }else if(source==='kg'&&typeof raw.Image==='string'&&/^https?:\/\//i.test(raw.Image)){
  coverUrl=raw.Image.replace('{size}','400').replace(/^http:\/\//i,'https://')
 }
 return {...track,id:'lx-'+digest32([source,sourceId]),coverUrl}
}

// Workers accept manual redirects, but not the browser credentials option.
// The shared reader still requires an unredirected 200 response.
function createSearch(){
 return createProviderSearch({decorate:cloudTrack,fetchImpl:(url,{headers,signal})=>
  fetch(url,{headers:{'User-Agent':'Mozilla/5.0',...headers},redirect:'manual',signal})})
}
let search=createSearch()

export function searchProvider(source,query){
 return search(query,[source])
}
export function searchAll(query,sources){
 return search(query,sources)
}
export function clearSearchCache(){
 // Outstanding queries can only populate their own previous cache.
 search=createSearch()
}
