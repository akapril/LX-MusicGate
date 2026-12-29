import {validPlatform} from '../shared/lx-platforms.js'
// Only use allowlisted identifiers and files already indexed in the private library.
// No external script, platform cookie, custom URL or pathname is executed.
export {platforms} from '../shared/lx-platforms.js'
const text=value=>typeof value==='string'?value.trim():
  Number.isSafeInteger(value)&&value>=0?String(value):''
const simple=value=>/^[a-zA-Z0-9_-]{1,160}$/.test(text(value))?text(value):''
const number=value=>/^\d{1,24}$/.test(text(value))?text(value):''
const hash=value=>/^[a-fA-F0-9]{32}$/.test(text(value))?text(value).toUpperCase():''
const first=(...args)=>args.find(v=>v!=null&&v!=='')
const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
const key=s=>JSON.stringify([norm(s.artist),norm(s.title)])

export function platformInfo(row,meta){
  const source=row.source
  if(!validPlatform(source))throw new TypeError('Unsupported platform')
  const fallback=text(row.id).replace(new RegExp('^'+source+'_','i'),'')
  const refs={}
  function add(k,v){if(v)refs[k]=v}
  let id
  switch(source){
    case 'kg':{
      const pair=/^(\d+)_([a-f0-9]{32})$/i.exec(fallback)
      add('hash',hash(meta.hash)||hash(row.hash)||hash(pair?.[2])||hash(fallback))
      add('albumAudioId',number(meta.albumAudioId)||number(row.albumAudioId))
      id=first(meta.songId,row.songmid,row.sourceId,row.songId,pair?.[1],refs.hash,fallback)
      if(hash(id))id=hash(id)
      break
    }
    case 'kw':{
      id=first(meta.songId,row.songmid,row.sourceId,row.songId,meta.rid,row.rid,row.musicrid,fallback)
      id=text(id).replace(/^kw_/i,'').replace(/^MUSIC_/i,'')
      add('rid',number(id))
      break
    }
    case 'tx':{
      // In legacy exports songmid is the song MID and songId can be a numeric ID.
      const mid=first(meta.songmid,meta.songMid,row.songmid,row.songMid)
      id=first(mid,meta.songId,row.sourceId,fallback,row.songId)
      const num=number(meta.id)||number(row.songId)||number(id)
      if(!number(id))add('mid',simple(id))
      add('numericId',num)
      add('mediaMid',simple(meta.strMediaMid)||simple(row.strMediaMid))
      break
    }
    default:
      id=first(meta.songId,row.songmid,row.sourceId,row.songId,meta.copyrightId,row.copyrightId,fallback)
      break
  }
  const sourceId=simple(id)
  if(!sourceId)throw new TypeError('歌曲平台 ID 无效')
  return {sourceId,...(Object.keys(refs).length?{refs}:{})}
}

// File stems with explicit source keys are not candidates for a different provider.
export function fileKey(name){
  const match=/^(kg|tx|kw)_(.+)$/i.exec(name)
  if(!match)return null
  const source=match[1].toLowerCase(),id=match[2]
  if(source==='kg'&&hash(id))return 'kg_hash_'+hash(id)
  if(source==='kw'&&number(id.replace(/^MUSIC_/i,'')))return 'kw_'+id.replace(/^MUSIC_/i,'')
  if(source==='kg'&&number(id))return 'kg_'+id
  if(source==='kg'&&/^audio_\d+$/.test(id))return 'kg_'+id
  if(source==='tx'&&simple(id))return 'tx_'+id
  return null
}

function candidateKeys(track){
  const ref=track.refs||{},id=track.sourceId
  switch(track.source){
    case 'kg':return [ref.hash&&'kg_hash_'+ref.hash,ref.albumAudioId&&'kg_audio_'+ref.albumAudioId,
      hash(id)?'kg_hash_'+hash(id):'kg_'+id]
    case 'kw':return ['kw_'+(ref.rid||id)]
    case 'tx':return ['tx_'+(ref.mid||id),ref.mediaMid&&'tx_media_'+ref.mediaMid,ref.numericId&&'tx_'+ref.numericId]
    default:return []
  }
}

export function sourceIndex(files){
  const index=new Map()
  for(const f of files){
    if(!f.id.startsWith('local-'))continue
    const k=f.sourceKey||key(f)
    if(!index.has(k))index.set(k,[])
    index.get(k).push(f)
  }
  return track=>{
    for(const k of [...candidateKeys(track),key(track)]){
      if(!k||!index.has(k))continue
      const matches=index.get(k).filter(f=>!track.duration||Math.abs(track.duration-f.duration)<=3)
      if(matches.length===1)return matches[0]
      if(matches.length>1||k!==key(track))return null
    }
    return null
  }
}
