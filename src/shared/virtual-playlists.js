import {parsePlaylistSearchQuery,parseUserPlaylistQuery,parseVirtualPlaylistId,parseVirtualUserPlaylistId,searchPlaylistsBySource,searchUserPlaylists,findNeteaseUsers,fetchPlaylistTracksBySource,playlistSummary,importSearchedPlaylist} from '../providers/playlist-search.js'
import {platforms} from './lx-platforms.js'
import {formatSong} from './track.js'
import {publicSong} from './catalog.js'
import {blocksCatalogSearch,parseSearchTerm} from '../providers/search-routing.js'
import {keyword} from '../providers/provider-search.mjs'

export const virtualPlaylistActions=new Set(['search','search2','search3','getAlbum','getMusicDirectory','getCoverArt','star','unstar'])

function albumFor(row,legacy){
 const id='plsearch-'+row.source+'-'+row.id,name=row.name+' · '+row.trackCount+'首'
 return {id,name,artist:(row.creator||'公开歌单')+' · '+platforms[row.source]+'歌单',
  songCount:row.trackCount,duration:0,coverArt:id,...(legacy?{title:name,isDir:true}:{})}
}

function bulkAlbumFor(uid,rows,legacy){
 const id='plsearch-wyuser-'+uid,name='全部导入 · '+rows.length+'张公开歌单'
 const coverArt=rows[0]?'plsearch-wy-'+rows[0].id:id
 return {id,name,artist:'网易云用户 '+uid+' · 收藏此项批量导入',
  songCount:rows.length,duration:0,coverArt,...(legacy?{title:name,isDir:true}:{})}
}

function implicitPlaylistTerm(action,p,query,scope,display,method){
 if(display?.includePlaylistsInSearch===false||!['search2','search3'].includes(action)||
    p.get('albumCount')==='0'||(Number(p.get('albumOffset'))||0)!==0||
    (scope?.selected&&scope.selected!=='wy')||typeof query!=='string'||/\p{Cc}/u.test(query)||
    parsePlaylistSearchQuery(query)||parseUserPlaylistQuery(query))return ''
 const {selected,term}=parseSearchTerm(query)
 if((selected&&selected!=='wy')||term.length<2||blocksCatalogSearch(p,term,selected,method))return ''
 return keyword(term)
}

export function shouldImplicitPlaylistSearch(action,params,query,scope,display,method){
 return !!implicitPlaylistTerm(action,params,query,scope,display,method)
}

export async function implicitPlaylistSearch(action,p,display,method,readJson){
 const term=implicitPlaylistTerm(action,p,p.get('query'),null,display,method)
 if(!term)return []
 const controller=new AbortController()
 let timer
 const deadline=new Promise(resolve=>{
  timer=setTimeout(()=>{resolve(null);controller.abort()},1200)
 })
 // Also settle the cache loader when a transport ignores cancellation.
 const read=url=>Promise.race([readJson(url,controller.signal),deadline])
 try{
  const search=searchPlaylistsBySource('wy',term,read,5,readJson)
  return await Promise.race([search,deadline])||[]
 }catch{return []}
 finally{clearTimeout(timer)}
}

export function appendVirtualPlaylistAlbums(result,action,playlists,limit=5){
 const albums=action==='search2'?result?.searchResult2?.album:action==='search3'?result?.searchResult3?.album:null
 if(!Array.isArray(albums)||!Array.isArray(playlists)||!playlists.length)return result
 const ids=new Set(albums.map(a=>a.id))
 for(const row of playlists){
  if(limit<=0)break
  if(!row?.id||!platforms[row.source])continue
  const album=albumFor(row,action==='search2')
  if(ids.has(album.id))continue
  ids.add(album.id)
  albums.push(album)
  limit--
 }
 return result
}

async function search(action,p,method,readJson){
 const raw=action==='search'?p.get('any')||p.get('query')||[p.get('artist'),p.get('album'),p.get('title')].filter(Boolean).join(' '):p.get('query')
 const legacy=action==='search'
 const offset=Math.max(0,Number(p.get(legacy?'offset':'albumOffset'))||0)
 const count=Math.max(0,Number(p.get(legacy?'count':'albumCount')??15)||0)
 const local=method==='HEAD'||p.get('scope')==='local'||!['','0','1','-1'].includes(p.get('musicFolderId')||'')
 const userQuery=parseUserPlaylistQuery(raw)
 if(userQuery){
  if(userQuery.nickname){
   const users=local||!count?[]:await findNeteaseUsers(userQuery.nickname,readJson,Math.min(10,count))
   const album=users.map(u=>({id:'plsearch-wyuser-'+u.id,name:u.nickname+' · 网易云用户',
    artist:['UID '+u.id,u.signature].filter(Boolean).join(' · ')||'收藏批量导入',
    songCount:0,duration:0,coverArt:'plsearch-wyuser-'+u.id,...(action!=='search3'?{title:u.nickname+' · 网易云用户',isDir:true}:{})}))
   if(legacy)return {searchResult:{offset,totalHits:album.length,match:album}}
   return {[action==='search2'?'searchResult2':'searchResult3']:{artist:[],song:[],album}}
  }
  const rows=local||!count?[]:await searchUserPlaylists(userQuery.uid,readJson,Math.min(100,offset+count))
  const bulk=offset===0&&rows.length>1?[bulkAlbumFor(userQuery.uid,rows,action!=='search3')]:[]
  const album=bulk.concat(rows.slice(offset,offset+count).map(row=>albumFor(row,action!=='search3')))
  if(legacy)return {searchResult:{offset,totalHits:rows.length+bulk.length,match:album}}
  return {[action==='search2'?'searchResult2':'searchResult3']:{artist:[],song:[],album}}
 }
 const parsed=parsePlaylistSearchQuery(raw)
 if(!parsed)return null
 const rows=local||!count?[]:await searchPlaylistsBySource(parsed.source,parsed.query,readJson,Math.min(30,offset+count))
 const album=rows.slice(offset,offset+count).map(row=>albumFor(row,action!=='search3'))
 if(legacy)return {searchResult:{offset,totalHits:rows.length,match:album}}
 return {[action==='search2'?'searchResult2':'searchResult3']:{artist:[],song:[],album}}
}

const missing={error:{code:70,message:'Not found'}}
const denied={error:{code:50,message:'Not authorized'}}
// Return null to pass ordinary requests (including remaining IDs in mixed stars)
// through the regular catalog. All virtual IDs are consumed before that point.
export async function virtualPlaylists(action,p,method,{readJson,canImport,save,register,image,suffix}){
 try{
  if(['search','search2','search3'].includes(action))return await search(action,p,method,readJson)
  if(action==='star'||action==='unstar'){
   const ids=new Set(),fields=['id','id[]','albumId','albumId[]']
   for(const field of fields)for(const id of p.getAll(field))if(id.startsWith('plsearch-'))ids.add(id)
   if(['artistId','artistId[]'].some(field=>p.getAll(field).some(id=>id.startsWith('plsearch-'))))return missing
   if(!ids.size)return null
   if(!['GET','POST'].includes(method)||ids.size>10)return {error:{code:10,message:'Invalid request'}}
   const lists=[...ids].map(id=>parseVirtualUserPlaylistId(id)||parseVirtualPlaylistId(id))
   if(lists.some(list=>!list))return missing
   if(action==='star'){
    if(!canImport)return denied
    for(const item of lists){
     if(item.uid){
      const rows=await searchUserPlaylists(item.uid,readJson,50)
      let ok=0,failed=0
      for(const row of rows){
       try{await importSearchedPlaylist('wy',row.id,readJson,save);ok++}
       catch(e){if(e.code==='IMPORT_DENIED')throw e;failed++}
      }
      if(!ok&&rows.length)return missing
      if(failed)return {error:{code:0,message:'已导入 '+ok+' / '+rows.length+' 张公开歌单，'+failed+' 张失败，请重试收藏。'}}
     }else{
      if(!/^\d{1,20}$/.test(item.id))return missing
      await importSearchedPlaylist(item.source,item.id,readJson,save)
     }
    }
   }
   for(const field of fields)for(const id of ids)p.delete(field,id)
   return [...fields,'artistId','artistId[]'].some(field=>p.has(field))?null:{}
  }
  if(!['getAlbum','getMusicDirectory','getCoverArt'].includes(action))return null
  const virtual=p.get('id'),bulkUser=parseVirtualUserPlaylistId(virtual)
  if(bulkUser){
   const rows=await searchUserPlaylists(bulkUser.uid,readJson,50)
   if(action==='getCoverArt'){
    const url=rows[0]?.coverUrl
    return url&&await image(url)||missing
   }
   const album=bulkAlbumFor(bulkUser.uid,rows,action==='getMusicDirectory')
   return action==='getAlbum'?{album:{...album,song:[]}}:{directory:{...album,child:[]}}
  }
  const parsed=parseVirtualPlaylistId(virtual)
  if(!parsed)return null
  const {source,id}=parsed
  const summary=playlistSummary(source,id,readJson)
  if(action==='getCoverArt'){
   const url=summary?.coverUrl||(await fetchPlaylistTracksBySource(source,id,readJson)).coverUrl
   return url&&await image(url)||missing
  }
  const list=await fetchPlaylistTracksBySource(source,id,readJson)
  const tracks=await register(list.tracks)
  const song=tracks.map((row,i)=>({...publicSong(formatSong(row,null,suffix)),albumId:virtual,parent:virtual,track:i+1}))
  const album=albumFor(summary||{source,id,name:list.name,trackCount:song.length})
  album.songCount=song.length
  album.duration=song.reduce((sum,t)=>sum+t.duration,0)
  return action==='getAlbum'?{album:{...album,song}}:{directory:{...album,child:song}}
 }catch(e){
  return e.code==='IMPORT_DENIED'?denied:missing
 }
}
