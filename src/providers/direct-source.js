// Source pages are https://commons.wikimedia.org/wiki/File:<file>.
// Only reviewed public-domain editions are eligible. Resolve the current URL
// with the provider and check its file identity before requesting any audio.
import {cachedRecording,relayRecording} from './public-playback.js'
import {adapter} from './adapter.js'

const api='https://commons.wikimedia.org/w/api.php'
const reject=()=>{throw Error('RECORDING_UNAVAILABLE')}
const entries=[
 ['live-1910','Auld_Lang_Syne.ogg','73829e0e2d0037c74309063739c51e3170740e50',1943425,142,1910],
 ['live','MeekerBallGame.ogg','5028fdace9371f22cbdeea5623cdd09f95f20961',2601437,129,1908],
 ['commons-aida','Nicola_Zerola,_Giuseppe_Verdi,_La_fatal_pietra_(Aida)_unrestored.ogg','95c94a91a19650cf19001460285e198e9721ab79',1820139,211,1909,
   '阿依达 · La fatal pietra','Nicola Zerola','Victor 74225'],
 ['commons-ballo','Caruso_et_al_-_È_scherzo_od_è_follia_-_unrestored.ogg','d92236ba01b654af8157ddad15a4e91cb87d8482',2725803,225,1914,
   '假面舞会 · È scherzo od è follia','Enrico Caruso、Frieda Hempel 等','Victor C-14660'],
 ['commons-hymn','Battle_Hymn_of_the_Republic,_Frank_C._Stanley,_Elise_Stevenson_(unrestored).ogg','6e87b49400fc51c789d6d4fa5c1f1a189cc34d5d',3383603,258,1908,
   '共和国战歌 · Battle Hymn of the Republic','Frank C. Stanley、Elise Stevenson 等','Edison Amberol 79']
]
const byId=new Map(entries.map(([id,file,hash,size,duration,year])=>[id,{id,file,hash,size,duration,year}]))
export const directTracks=entries.filter(e=>e[6]).map(([id,,hash,size,duration,year,title,artist,album])=>({
 id,title:title+' 〔维基共享资源 · 在线公版〕',artist,album,albumId:'album-'+id,artistId:'artist-'+id,parent:'album-'+id,
 size,duration,year,bitRate:Math.round(size*8/duration/1000),suffix:'ogg',contentType:'application/ogg',
 type:'music',track:1,isDir:false,created:'2026-12-28T08:40:00.000Z',path:'Commons/'+hash+'.ogg'
}))
const query=id=>{
 const row=byId.get(id)
 if(!row)reject()
 return api+'?'+new URLSearchParams({action:'query',format:'json',formatversion:'2',prop:'imageinfo',
  iiprop:'url|size|mime|sha1|extmetadata',iiextmetadatafilter:'LicenseShortName|Copyrighted|DateTimeOriginal',
  titles:'File:'+row.file})
}
function valid(item,page){
 const info=page?.imageinfo?.[0],meta=info?.extmetadata
 if(page?.title?.replaceAll(' ','_')!=='File:'+item.file||info?.sha1!==item.hash||
  info.size!==item.size||Math.round(info.duration)!==item.duration||info.mime!=='application/ogg'||
  meta?.LicenseShortName?.value!=='Public domain'||meta?.Copyrighted?.value!=='False'||
  !String(meta?.DateTimeOriginal?.value).includes(String(item.year)))reject()
 const url=new URL(info.url)
 // Wikimedia may add analytics parameters. Never forward those on playback.
 for(const name of [...url.searchParams.keys()])if(name.startsWith('utm_'))url.searchParams.delete(name)
 if(url.origin!=='https://upload.wikimedia.org'||url.username||url.password||url.search||url.hash||
   !/^\/wikipedia\/commons\/[\da-f]\/[\da-f]{2}\/[^/]+$/.test(url.pathname)||
   decodeURIComponent(url.pathname.split('/').at(-1))!==item.file)reject()
 return {url:url.href,size:item.size,mime:info.mime,duration:info.duration,sha1:item.hash}
}
async function metadata(id,fetchImpl){
 const item=byId.get(id)
 if(!item)reject()
 const url=query(id)
 let res
 for(let i=0;i<2;i++){
  try{
   res=await fetchImpl(url,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(8000),
    headers:{Accept:'application/json','User-Agent':'LX-Subsonic/0.6 (private player, public domain audio; https://lxmusic.toside.cn/)'}})
   break
  }catch{if(i)reject()}
 }
 if(res.status!==200||!res.headers.get('Content-Type')?.startsWith('application/json')||
   Number(res.headers.get('content-length'))>65536){await res.body?.cancel();reject()}
 const chunks=[]
 let total=0
 for await(const part of res.body){
  total+=part.length
  if(total>65536)reject()
  chunks.push(part)
 }
 const bytes=new Uint8Array(total)
 let offset=0
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
 const pages=JSON.parse(new TextDecoder().decode(bytes)).query?.pages
 if(pages?.length!==1)reject()
 return valid(item,pages[0])
}
export function createDirectSource(fetchImpl=(...args)=>fetch(...args)){
 const pending=new Map(),audio=new Map()
 let resumeAt=0
 const limited=()=>new Response(null,{status:429,headers:{'Cache-Control':'no-store','X-LX-Error':'upstream-429',
   'Retry-After':String(Math.max(1,Math.ceil((resumeAt-Date.now())/1000)))}})
 async function info(id){
  if(!byId.has(id))reject()
  const current=pending.get(id)
  if(current?.until>Date.now())return current.work
  const entry={until:Date.now()+300000,work:metadata(id,fetchImpl)}
  pending.set(id,entry)
  try{return await entry.work}
  catch{if(pending.get(id)===entry)pending.delete(id);reject()}
 }
 // Guest requests cannot introduce arbitrary metadata parameters, URLs,
 // browser headers or authentication data to the upstream API.
 function bridge(id,library){
  if(!byId.has(id))return library
  const row=byId.get(id)
  let allowed
  return {
   async request(value,opts={}){
    if(!value.startsWith(api+'?'))return library.request(value,opts)
    const params=new URL(value).searchParams
    if((opts.method||'GET')!=='GET'||params.get('action')!=='query'||params.get('prop')!=='imageinfo'||
       params.get('titles')?.replaceAll(' ','_')!=='File:'+row.file)reject()
    const file=await info(id)
    allowed=file.url
    return {statusCode:200,headers:{'content-type':'application/json'},
     body:{query:{pages:[{title:'File:'+row.file.replaceAll('_',' '),imageinfo:[file]}]}}}
   },
   async approveUrl(url){
    if(allowed&&url===allowed)return id
    return library.approveUrl(url)
   }
  }
 }
 async function stream(req,track){
  try{
   const saved=audio.get(track.id)
   if(saved)return cachedRecording(req,saved)
   if(Date.now()<resumeAt)return limited()
   const file=await info(track.id)
   const open=async request=>{
    if(Date.now()<resumeAt)return limited()
    const result=await adapter(file.url).stream(request,track)
    if(result.status===429)resumeAt=Math.max(resumeAt,Date.now()+1000*Number(result.headers.get('retry-after')))
    return result
   }
   const result=await open(req)
   if(result.ok)result.headers.set('X-LX-Source','commons-api')
   return relayRecording(req,result,file,open,bytes=>{
    if(audio.has(track.id))return
    audio.set(track.id,bytes)
    const timer=setTimeout(()=>audio.delete(track.id),300000)
    timer?.unref?.()
   })
  }catch{return new Response(null,{status:502,headers:{'Cache-Control':'no-store','X-LX-Error':'source-metadata'}})}
 }
 return {info,bridge,stream}
}
export const directSource=createDirectSource()
