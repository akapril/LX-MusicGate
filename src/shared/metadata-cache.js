// Keep resolved data, never a consumable Response. Detaching an entry also
// prevents an earlier request from repopulating it after a reset or re-import.
export function metadataCache({entries=240,ttl=600000,missTtl=15000,bytes=8*1024*1024}={}){
 const items=new Map(),pending=new Map()
 let used=0
 function drop(key){
  const item=items.get(key)
  if(item){used-=item.size;items.delete(key)}
 }
 function put(key,value){
  pending.delete(key)
  drop(key)
  const size=typeof value==='string'?value.length*2:value?.data?.byteLength||0
  if(size>bytes)return
  while(items.size>=entries||used+size>bytes)drop(items.keys().next().value)
  items.set(key,{value,size,until:Date.now()+(value==null?missTtl:ttl)})
  used+=size
 }
 function get(key){
  const item=items.get(key)
  if(item?.until>Date.now())return item.value
  drop(key)
 }
 async function load(key,read){
  const hit=get(key)
  if(hit!==undefined)return hit
  if(pending.has(key))return pending.get(key)
  if(pending.size>=entries)return null
  const job=Promise.resolve().then(read).catch(()=>null)
  pending.set(key,job)
  const value=await job
  if(pending.get(key)===job)put(key,value??null)
  return value
 }
 return {get,put,load,clear(){items.clear();pending.clear();used=0}}
}

export function metadataKey(row,user=row.username||''){
 const refs=row.refs||{}
 return JSON.stringify([user,row.source,row.sourceId,refs.hash,refs.mid,refs.rid,refs.wyId])
}

export function imageResponse(image){
 if(!image)return null
 return new Response(image.data,{headers:{'Content-Type':image.type,'Content-Length':String(image.data.byteLength),
  'Cache-Control':'private, max-age=600','X-Content-Type-Options':'nosniff'}})
}
