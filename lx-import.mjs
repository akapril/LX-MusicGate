// LX export format, verified against these upstream trees:
// https://github.com/lyswhut/lx-music-desktop/tree/84b463818107c13933505d937519f3554225f537/src
// common/utils/nodejs.ts, common/utils/tools.ts, common/types/music.d.ts,
// renderer/views/Setting/components/SettingBackup.vue and List/MyList/useShare.ts.
// https://github.com/lyswhut/lx-music-mobile/tree/c7ea485b7c4009fb708c043b4003269ddbe1b54f/src
// utils/tools.ts, screens/Home/Views/Setting/settings/Backup/actions.ts and types/list.d.ts.
// Accept UTF-8 JSON and .lxmc gzip. Never evaluate JS, open paths or retain
// extra fields (backup settings, lyric/cover URLs, cookies and source scripts).
import {platformInfo,platforms} from './lx-sources.mjs'
import {gunzipSync} from 'node:zlib'

const limit=32*1024*1024
const online=new Set(['wy','tx','kg','kw','mg','bd'])
const record=x=>x!==null && typeof x==='object' && !Array.isArray(x)
function check(ok,message='洛雪歌单结构无效'){
  if(!ok)throw new TypeError(message)
}
function json(s){
  // Never propagate JSON.parse diagnostics containing fragments of a private backup.
  try{return JSON.parse(s)}catch{throw new TypeError('洛雪文件不是有效的 JSON')}
}
function label(x,max=512){
  if(x==null)return ''
  check(typeof x==='string' && x.length<=max,'歌单或歌曲文字字段无效')
  const value=x.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu,' ').trim()
  check(!/(?:[a-z][a-z0-9+.-]{0,20}:\/\/|(?:^|\s)(?:file|javascript|data):|(?:^|\s)(?:bearer\s+|(?:cookie|token|api[_-]?key|password|secret)\s*[:=]))/i.test(value),'歌单文字含地址或凭据，请先移除')
  return value
}
function seconds(v){
  if(v==null||v==='')return 0
  if(typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=604800)return Math.round(v)
  check(typeof v==='string'&&/^\d{1,6}(?::[0-5]?\d){0,2}$/.test(v),'歌曲时长无效')
  const result=v.split(':').reduce((total,x)=>total*60+Number(x),0)
  check(result<=604800,'歌曲时长超出范围')
  return result
}
function track(row){
  check(record(row),'洛雪歌曲记录无效')
  const source=row.source
  if(source==='local')return null
  check(online.has(source),'歌曲来源缺失或不支持')
  const meta=typeof row.meta==='string'?json(row.meta):row.meta??{}
  check(record(meta),'歌曲元数据无效')
  // v2 meta.songId, v1 songmid. Do not confuse QQ's numeric songId with
  // its string MID, or pass local paths or temporary media links through.
  const fallback=typeof row.id==='string'&&row.id.startsWith(source+'_')?row.id.slice(source.length+1):row.id
  const provider=Object.hasOwn(platforms,source)?platformInfo(row,meta):null
  const id=provider?.sourceId??meta.songId??row.songmid??row.sourceId??row.songId??
    (source==='mg'?meta.copyrightId??row.copyrightId:source==='kg'?meta.hash??row.hash:null)??fallback
  check((typeof id==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(id))||
    (Number.isSafeInteger(id)&&id>=0),'歌曲平台 ID 无效')
  const title=label(row.name??row.title)
  check(title,'歌曲名称为空')
  return {source,sourceId:String(id),...provider,title,artist:label(row.singer??row.artist),
    album:label(meta.albumName??row.albumName??row.album),duration:seconds(row.interval??row.duration)}
}
export function parseRows(lists){
  check(Array.isArray(lists)&&lists.length>0&&lists.length<=1000,'歌单数量需在 1 到 1000 之间')
  let count=0
  return lists.map(list=>{
    check(record(list))
    const rows=list.list??list.tracks
    check(Array.isArray(rows),'歌单中缺少歌曲列表')
    count+=rows.length
    check(count<=100000,'导入歌曲总数超过 100000')
    const favorite=list.id==='love'||list.favorite===true
    const name=label(list.name,256)||(favorite?'我的收藏':list.id==='default'?'试听列表':'')
    check(name,'缺少歌单名称')
    const tracks=[]
    for(const row of rows){
      const item=track(row)
      if(item)tracks.push(item)
    }
    const skippedLocal=rows.length-tracks.length
    return {name,tracks,...(favorite?{favorite:true}:{}),...(skippedLocal?{skippedLocal}:{})}
  })
}
function builtin(id,rows){
  check(record(rows)||Array.isArray(rows))
  return Array.isArray(rows)?{id,list:rows}:{id,name:rows.name,list:rows.list??rows.tracks}
}
function unpack(value){
  if(Array.isArray(value))return value
  check(record(value))
  switch(value.type){
    case 'playListPart':case 'playListPart_v2':return [value.data]
    case 'playList':case 'playList_v2':return value.data
    case 'allData':case 'allData_v2':
      return value.playList??[builtin('default',value.defaultList)]
    case 'defautlList':case 'defaultList':return [builtin('default',value.data)]
    case 'myList':check(record(value.data));value=value.data;break
    case undefined:break
    default:throw new TypeError('不支持此文件类型，请用洛雪导出的歌单或完整备份')
  }
  if(Array.isArray(value.list)||Array.isArray(value.tracks))return [value]
  if(Array.isArray(value.playList))return value.playList
  check(value.userList===undefined||Array.isArray(value.userList))
  const lists=[]
  if(value.defaultList!==undefined)lists.push(builtin('default',value.defaultList))
  if(value.loveList!==undefined)lists.push(builtin('love',value.loveList))
  return lists.concat(value.userList??[])
}
export function parseLX(buffer){
  check(typeof buffer==='string'||Buffer.isBuffer(buffer),'请输入洛雪导出文件')
  check(Buffer.byteLength(buffer)<=limit,'洛雪文件超过 32 MiB')
  let text=buffer
  if(Buffer.isBuffer(buffer)){
    if(buffer[0]===0x1f&&buffer[1]===0x8b){
      try{buffer=gunzipSync(buffer,{maxOutputLength:limit})}
      catch{throw new TypeError('洛雪压缩包损坏或解压后超过 32 MiB')}
    }
    try{text=new TextDecoder('utf-8',{fatal:true}).decode(buffer)}
    catch{throw new TypeError('洛雪文件编码无效，请使用 UTF-8')}
  }
  let value=json(text.replace(/^\uFEFF/,''))
  if(typeof value==='string')value=json(value) // Desktop v1.14.0 double JSON.
  return parseRows(unpack(value))
}
