// Private service only. The index chooses the audio paths. No client-supplied
// string is ever used as a filename or as an FFmpeg input.
import {constants} from 'node:fs'
import {open,realpath,stat} from 'node:fs/promises'
import {basename,dirname,extname,isAbsolute,join,normalize} from 'node:path'
import {spawn} from 'node:child_process'
import {ffmpeg} from '../shared/ffmpeg.mjs'
import {metadataCache,imageResponse} from '../shared/metadata-cache.js'

const maxText=256*1024,maxImage=12*1024*1024,maxAudio=2*1024**3
const formats='mp3,mov,mp4,m4a,3gp,3g2,mj2,flac,ogg,aac,wav'
const imageTypes={'.jpg':'jpeg_pipe','.jpeg':'jpeg_pipe','.png':'png_pipe','.webp':'webp_pipe'}
const covers=metadataCache({entries:240,bytes:32*1024*1024,ttl:30*60000,missTtl:10*60000})
const clean=value=>String(value??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/gu,'')
async function useFile(path,limit,read){
 let fd
 try{
  if(await realpath(path)!==path)return null
  fd=await open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW)
  const entry=await fd.stat()
  if(!entry.isFile()||!entry.size||entry.size>limit||(limit!==maxAudio&&entry.nlink!==1))return null
  if(await realpath(path)!==path)return null
  const current=await stat(path)
  if(entry.ino!==current.ino||entry.dev!==current.dev)return null
  return await read(fd,entry.size,entry)
 }catch{return null}
 finally{await fd?.close().catch(()=>{})}
}

async function textFile(fd,size){
 const bytes=Buffer.alloc(size)
 let at=0
 while(at<size){
  const {bytesRead}=await fd.read(bytes,at,size-at,at)
  if(!bytesRead)return null
  at+=bytesRead
 }
 const bom=size>=2?bytes.readUInt16BE(0):0
 const encoding=bom===0xfffe?'utf-16le':bom===0xfeff?'utf-16be':'utf-8'
 const text=new TextDecoder(encoding,{fatal:true}).decode(bytes)
 if(text.includes('\0'))return null
 return clean(text).replace(/\r\n?/g,'\n').trim()||null
}

function structured(text,artist,title){
 const timed=[],plain=[]
 let offset=0,total=0
 for(const raw of text.split('\n')){
  const line=raw.trim()
  if(!line)continue
  const match=/^\[offset:\s*([+-]?\d{1,7})\]$/i.exec(line)
  if(match){offset=Number(match[1]);continue}
  if(/^\[(?:ar|al|ti|by|length|re|ve|au|tool|language):.*\]$/i.test(line))continue
  const starts=[]
  let pos=0
  const tag=/\[(\d{1,4}):([0-5]\d)(?:[.:](\d{1,3}))?\]/y
  for(let stamp; (stamp=tag.exec(line));){
   starts.push((Number(stamp[1])*60+Number(stamp[2]))*1000+Number((stamp[3]||'0').padEnd(3,'0')))
   pos=tag.lastIndex
   if(starts.length>128)return null
  }
  const value=line.slice(pos).trim()
  if(!starts.length)plain.push({value})
  else for(const start of starts)timed.push({start,value})
  total+=value.length*Math.max(1,starts.length)
  if(plain.length+timed.length>4096||total>maxText)return null
 }
 const synced=timed.length>0
 const line=synced?timed.sort((a,b)=>a.start-b.start):plain
 if(!line.length)return null
 return {lyricsList:{structuredLyrics:[{displayArtist:artist,displayTitle:title,lang:'und',offset,synced,line}]}}
}

// The inherited descriptor is seekable, so m4a files with a trailing index
// work without reopening the path. FFmpeg cannot load local or network URLs.
// Album grids commonly request many thumbnails at once. Bound concurrent
// decoders and queued descriptors separately, sharing the request deadline.
const waiting=new Set()
let slots=4
function reserve(deadline){
 if(slots>0){slots--;return true}
 if(waiting.size>=32||Date.now()>=deadline)return false
 return new Promise(resolve=>{
  const take=()=>{clearTimeout(timer);resolve(true)}
  const timer=setTimeout(()=>{waiting.delete(take);resolve(false)},deadline-Date.now())
  waiting.add(take)
 })
}
function release(){
 const next=waiting.values().next().value
 if(next){waiting.delete(next);next()}
 else slots++
}
async function image(fd,demuxer,size,deadline){
 const input=demuxer?['-f',demuxer]:['-format_whitelist',formats]
 const args=['-nostdin','-v','error','-max_alloc','134217728','-protocol_whitelist','fd',
   ...input,'-max_pixels','24000000','-threads','1','-i','fd:',
   '-map',demuxer?'0:v:0':'0:v:disp:attached_pic','-map_metadata','-1','-frames:v','1',
   '-vf',"scale=w='min("+size+",iw)':h='min("+size+",ih)':force_original_aspect_ratio=decrease",
   '-threads','1','-c:v','png','-f','image2pipe','pipe:1']
 if(!await reserve(deadline))return null
 try{
  const timeout=Math.min(2400,deadline-Date.now())
  if(timeout<1)return null
  return await new Promise(resolve=>{
   const child=spawn(ffmpeg,args,{
    stdio:[fd.fd,'pipe','ignore'],timeout,killSignal:'SIGKILL',env:{LC_ALL:'C'}
   })
   let length=0
   const chunks=[]
   child.on('error',()=>resolve(null))
   child.stdout.on('error',()=>child.kill('SIGKILL'))
   child.stdout.on('data',data=>{
    length+=data.length
    if(length>maxImage)child.kill('SIGKILL')
    else chunks.push(data)
   })
   child.on('close',code=>{
    if(code!==0||length<24||length>maxImage)return resolve(null)
    const data=Buffer.concat(chunks)
    resolve(data.toString('hex',0,8)==='89504e470d0a1a0a'?data:null)
   })
  })
 }finally{release()}
}

async function lookup(action,p,files,checkOnly=false,embedded){
 const cover=action==='getCoverArt'
 if(!cover&&action!=='getLyrics'&&action!=='getLyricsBySongId')return null
 if(!Array.isArray(files))return null
 const end=Date.now()+4000
 const requested=Number(p.get('size'))
 const size=checkOnly?16:Number.isSafeInteger(requested)&&requested>0?Math.min(2048,requested):2048
 const artist=clean(p.get('artist')).slice(0,512),title=clean(p.get('title')).slice(0,512)
 for(const file of files.slice(0,64)){
  if(Date.now()>=end)break
  if(typeof file!=='string'||!isAbsolute(file)||normalize(file)!==file||basename(file).startsWith('.')||
    !/\.(?:mp3|m4a|flac|ogg|opus|aac|wav)$/i.test(file))continue
  const stem=file.slice(0,-extname(file).length)
  const result=await useFile(file,maxAudio,async (audio,_,entry)=>{
   if(cover){
    if(checkOnly&&embedded===true)return true
    // Authorize the audio before every hit. A replaced track or a newly
    // added sidecar must also bypass any negative result from the last scan.
    const dir=dirname(file)
    const key=JSON.stringify([file,entry.dev,entry.ino,entry.ctimeMs,(await stat(dir)).mtimeMs,size,embedded!==false])
    return covers.load(key,async()=>{
     const paths=Object.keys(imageTypes).map(ext=>stem+ext)
     paths.push(join(dir,'cover.jpg'))
     for(const path of paths){
      if(Date.now()>=end)return null
      const data=await useFile(path,maxImage,fd=>image(fd,imageTypes[extname(path)],size,end))
      if(data)return {data,type:'image/png'}
     }
     const data=embedded===false?null:await image(audio,null,size,end)
     return data?{data,type:'image/png'}:null
    })
   }
   for(const ext of ['.lrc','.txt']){
    const value=await useFile(stem+ext,maxText,textFile)
    if(!value)continue
    if(action==='getLyrics')return {lyrics:{artist,title,value}}
    const lyrics=structured(value,artist,title)
    if(lyrics)return lyrics
   }
   return null
  })
  if(result)return result
 }
 return null
}

export async function hasCover(path,embedded){
 return !!await lookup('getCoverArt',new URLSearchParams(),[path],true,embedded)
}
export async function readExtra(action,p,files){
 const result=await lookup(action,p,files)
 if(!result||action!=='getCoverArt')return result
 const response=imageResponse(result)
 response.headers.set('Cache-Control','private, max-age=3600')
 return response
}
