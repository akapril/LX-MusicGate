export function normalizeLrc(text){
 const lines=String(text||'').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split('\n')
 let offset=0
 const timed=[]
 for(const raw of lines){
  const line=raw.trim()
  const off=/^\[offset:([+-]?\d{1,6})\]$/i.exec(line)
  if(off){offset=Number(off[1]);continue}
  const m=/^\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\](.*)$/.exec(line)
  if(!m)continue
  const ms=Number((m[3]||'0').padEnd(3,'0'))
  const tMs=Math.max(0,(Number(m[1])*60+Number(m[2]))*1000+ms-offset)
  const cs=Math.round(tMs/10)
  const sec=Math.floor(cs/100)
  timed.push({t:cs,line:`[${String(Math.floor(sec/60)).padStart(2,'0')}:${String(sec%60).padStart(2,'0')}.${String(cs%100).padStart(2,'0')}]${m[4].trim()}`})
 }
 if(!timed.length)return lines.map(l=>l.trim()).filter(Boolean).join('\n')
 return timed.sort((a,b)=>a.t-b.t).map(x=>x.line).join('\n')
}
