import {matchesTrackMetadata,versionSignature} from './track-match.js'

// Metadata-only requests may omit the artist but must never cross recording versions.
export function lyricScorer(artist,title){
 const trim=s=>String(s||'').replace(/[|｜].*$/u,'').replace(/〔[^〕]*〕$/u,'').trim()
 const norm=s=>trim(s).normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
 const target=trim(title)
 return row=>{
  if(!row?.title||versionSignature(target)!==versionSignature(row.title))return -1
  if(!artist)return norm(row.title)===norm(target)?10:-1
  if(!matchesTrackMetadata({title:target,artist},row))return -1
  return 12+Number(norm(row.title)===norm(target))+Number(norm(row.artist)===norm(artist))
 }
}

const clean=value=>String(value??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/gu,'')
export function structuredLyrics(text,artist,title){
 const timed=[],plain=[]
 let offset=0
 for(const raw of clean(text).replace(/\r\n?/g,'\n').split('\n')){
  const line=raw.trim()
  if(!line)continue
  const off=/^\[offset:\s*([+-]?\d{1,7})\]$/i.exec(line)
  if(off){offset=Number(off[1]);continue}
  if(/^\[(?:ar|al|ti|by|length|re|ve|au|tool|language):.*\]$/i.test(line))continue
  const starts=[]
  let pos=0
  const tag=/\[(\d{1,4}):([0-5]\d)(?:[.:](\d{1,3}))?\]/y
  for(let stamp;(stamp=tag.exec(line));){
   starts.push((Number(stamp[1])*60+Number(stamp[2]))*1000+Number((stamp[3]||'0').padEnd(3,'0')))
   pos=tag.lastIndex
   if(starts.length>64)break
  }
  const value=line.slice(pos).trim()
  if(!starts.length)plain.push({value})
  else for(const start of starts)timed.push({start,value})
  if(plain.length+timed.length>4096)break
 }
 const synced=timed.length>0
 const line=synced?timed.sort((a,b)=>a.start-b.start):plain
 if(!line.length)return null
 return {lyricsList:{structuredLyrics:[{displayArtist:artist,displayTitle:title,lang:'und',offset,synced,line}]}}
}

function stamp(cs){
 const sec=Math.floor(cs/100)
 return '['+String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0')+'.'+String(cs%100).padStart(2,'0')+']'
}

export function kuwoLrc(list){
 if(!Array.isArray(list))return null
 return list.filter(x=>x?.time!=null&&Number.isFinite(Number(x.time))).map(x=>
  stamp(Math.round(Math.max(0,Number(x.time))*100))+clean(x.lineLyric||'').trim()).join('\n')||null
}

export function normalizeLrc(text){
 const parsed=structuredLyrics(text)?.lyricsList.structuredLyrics[0]
 if(!parsed?.synced)return clean(text).split(/\r\n?|\n/).map(l=>l.trim()).filter(Boolean).join('\n')
 return parsed.line.map(({start,value})=>stamp(Math.round(Math.max(0,start-parsed.offset)/10))+value).join('\n')
}

const htmlEntities={amp:'&',lt:'<',gt:'>',nbsp:' ',quot:'"',apos:"'"}
const decodeEntities=text=>text.replace(/&(amp|lt|gt|nbsp|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi,(_,name)=>{
 const n=name.toLowerCase()
 if(n[0]!=='#')return htmlEntities[n]
 const code=n.startsWith('#x')?parseInt(n.slice(2),16):Number(n.slice(1))
 return code>0&&code<=0x10ffff&&!(code>=0xd800&&code<=0xdfff)?String.fromCodePoint(code):''
})

export const decodeLyricText=value=>decodeEntities(clean(value)).trim()||null
