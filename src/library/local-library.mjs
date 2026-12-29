import {readExtra,hasCover} from './extras.mjs'
import {ffprobe} from '../shared/ffmpeg.mjs'
import {fileKey} from './lx-sources.mjs'
import {constants} from 'node:fs'
import {open,opendir,realpath,stat} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {homedir} from 'node:os'
import {join,extname,basename} from 'node:path'
import {createHash} from 'node:crypto'
import {Readable} from 'node:stream'

const probe=promisify(execFile)
const formats=new Map(Object.entries({
  mp3:'audio/mpeg',m4a:'audio/mp4',flac:'audio/flac',ogg:'audio/ogg',opus:'audio/ogg',aac:'audio/aac',wav:'audio/wav'
}))
const hash=s=>createHash('sha256').update(s).digest('hex').slice(0,28)
const clean=s=>String(s??'').normalize('NFC').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,256)
const roots=[join(homedir(),'LX-Subsonic','音乐')]
async function* walk(dir){
  for await(const ent of await opendir(dir)){
    if(/^[.@#]/.test(ent.name)||ent.isSymbolicLink())continue
    const path=join(dir,ent.name)
    if(ent.isDirectory())yield* walk(path)
    else if(ent.isFile()&&formats.has(extname(path).slice(1).toLowerCase()))yield path
  }
}

async function describe(path,st){
  const suffix=extname(path).slice(1).toLowerCase()
  const {stdout}=await probe(ffprobe,[
    '-loglevel','error','-protocol_whitelist','file','-format_whitelist','mp3,mov,mp4,m4a,3gp,3g2,mj2,flac,ogg,aac,wav',
    '-show_entries','stream=codec_type:stream_disposition=attached_pic:format=duration,bit_rate:format_tags=title,artist,album,track,disc,date,genre','-of','json',path
  ],{timeout:12000,maxBuffer:65536})
  const {format,streams}=JSON.parse(stdout)
  if(!streams?.some(stream=>stream.codec_type==='audio')||!(Number(format.duration)>0))throw Error('Invalid audio')
  const tags=Object.fromEntries(Object.entries(format.tags||{}).map(([k,v])=>[k.toLowerCase(),clean(v)]))
  const name=clean(basename(path,extname(path)))
  const sourceKey=fileKey(name)
  const pieces=name.split(/\s+-\s+/)
  const title=tags.title||(pieces.length===2?pieces[1]:name)
  const artist=tags.artist||(pieces.length===2?pieces[0]:'未知歌手')
  const album=tags.album||'私人曲库'
  const artistId='artist-'+hash(artist),albumId='album-'+hash(JSON.stringify([artist,album]))
  const row={id:'local-'+hash(path),title,artist,artistId,album,albumId,parent:albumId,isDir:false,type:'music',
    duration:Math.max(1,Math.round(+format.duration)),size:st.size,contentType:formats.get(suffix),suffix,
    created:new Date(st.mtimeMs).toISOString(),bitRate:Math.round((+format.bit_rate||8*st.size/format.duration)/1000)}
  if(sourceKey)row.sourceKey=sourceKey
  if(await hasCover(path,streams.some(stream=>stream.disposition?.attached_pic)))row.coverArt=row.id
  if(tags.genre)row.genre=tags.genre
  for(const [key,value] of [['track',tags.track],['discNumber',tags.disc],['year',tags.date]]){
    const n=parseInt(value,10)
    if(n>0&&n<10000)row[key]=n
  }
  return row
}
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs].join(':')
export function library(dirs=roots){
  let files=new Map(),active=false
  async function refresh(){
    if(active)return
    active=true
    try{
      const fresh=new Map()
      for(const dir of dirs){
        try{
          if(await realpath(dir)!==dir)continue
          for await(const path of walk(dir)){
            try{
              const st=await stat(path)
              if(!st.isFile()||!st.size||await realpath(path)!==path)continue
              const id='local-'+hash(path)
              const old=files.get(id)
              fresh.set(id,old?.stamp===stamp(st)?old:{path,stamp:stamp(st),row:await describe(path,st)})
            }catch{/* Ignore unfinished, unsupported or unreadable files. */}
          }
        }catch{/* A disconnected share must not break login. */}
      }
      files=fresh
    }finally{active=false}
  }
  async function stream(req,id){
    const item=files.get(id)
    if(!item)return null
    let file
    try{
      if(await realpath(item.path)!==item.path)return null
      file=await open(item.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      const st=await file.stat()
      if(!st.isFile()||stamp(st)!==item.stamp)return null
      const n=st.size, range=req.headers.get('Range')
      const headers={'Content-Type':item.row.contentType,'Accept-Ranges':'bytes','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}
      let start=0,end=n-1
      if(range!==null){
        const m=/^bytes=(\d*)-(\d*)$/.exec(range)
        if(m){
          start=m[1]?Number(m[1]):Math.max(0,n-Number(m[2]))
          if(m[1]&&m[2])end=Math.min(n-1,Number(m[2]))
        }
        if(!m||start>end)return new Response(null,{status:416,headers:{...headers,'Content-Range':'bytes */'+n}})
        headers['Content-Range']='bytes '+start+'-'+end+'/'+n
      }
      headers['Content-Length']=String(end-start+1)
      let body=null
      if(req.method!=='HEAD'){
        body=Readable.toWeb(file.createReadStream({start,end,autoClose:true}))
        file=null
      }
      return new Response(body,{status:range?206:200,headers})
    }catch{return null}
    finally{if(file)await file.close().catch(()=>{})}
  }
  async function extra(action,p,id){
    const candidates=[],params=new URLSearchParams(p)
    const norm=s=>String(s??'').normalize('NFKC').trim().toLowerCase()
    const ordered=action==='getCoverArt'?[...files.values()].sort((a,b)=>Number(!!b.row.coverArt)-Number(!!a.row.coverArt)):files.values()
    for(const item of ordered){
      const {row,path}=item
      const matched=action==='getCoverArt'?[row.id,row.artistId,row.albumId].includes(id):
        action==='getLyricsBySongId'?row.id===id:
        norm(row.title)===norm(p.get('title'))&&(!p.get('artist')||norm(row.artist)===norm(p.get('artist')))
      if(!matched)continue
      try{
        if(await realpath(path)!==path||stamp(await stat(path))!==item.stamp)continue
        if(!candidates.length){
          params.set('title',row.title)
          params.set('artist',row.artist)
        }
        candidates.push(path)
        if(candidates.length===8)break
      }catch{/* Missing audio cannot authorize a sidecar. */}
    }
    if(!candidates.length)return null
    return readExtra(action,params,candidates)
  }
  return {refresh,stream,extra,get scanning(){return active},tracks:()=>Array.from(files.values(),f=>f.row)}
}
