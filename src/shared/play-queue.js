// Keep the exact occurrence for index-based clients. The older ID-based API
// can only identify the first occurrence of a repeated song.
export function queueSelection(ids,indexed,get){
 if(ids.length>50000||ids.some(id=>!id))return null
 const integer=text=>/^\d+$/.test(text)&&Number.isSafeInteger(+text)?+text:-1
 const position=integer(get('position')||'0')
 if(position<0)return null
 if(!ids.length)return {idx:0,position:0}
 const idx=indexed?integer(get('currentIndex')):ids.indexOf(get('current'))
 if(idx<0||idx>=ids.length)return null
 return {idx,position}
}

export function restoreQueue(username,state,ids,indexed,songFor){
 const entry=[]
 const value={username,position:0,entry}
 if(!state)return value
 value.changed=state.changed
 value.changedBy=state.changedBy
 let current=0
 for(const [i,id] of ids.entries()){
  const song=songFor(id)
  if(!song)continue
  // Filtering missing songs shifts later indices. Never apply a missing
  // song's position to the one that happens to take its old index.
  if(i===state.idx){
   current=entry.length
   if(Number.isSafeInteger(state.position)&&state.position>=0)value.position=state.position
  }
  entry.push(song)
 }
 if(entry.length){
  if(indexed)value.currentIndex=current
  else value.current=entry[current].id
 }
 return value
}
