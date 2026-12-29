export const platforms=Object.freeze({__proto__:null,kw:'酷我',tx:'QQ音乐',kg:'酷狗',wy:'网易云',mg:'咪咕'})
export const sourceRank=Object.freeze({__proto__:null,kw:0,tx:1,kg:2,wy:3,mg:4})
export function validPlatform(id){
 return typeof id==='string'&&/^[a-z0-9_-]{1,16}$/.test(id)&&id!=='__proto__'&&id!=='constructor'&&id!=='prototype'
}

// Capture intrinsics before the guest runs. Null prototypes avoid inherited toJSON hooks.
export const inspectSourcesJs=`
 const names=Object.getOwnPropertyNames,create=Object.create
 function inspectSources(sources){
  if(!sources||typeof sources!=='object'||isArray(sources))deny()
  const keys=names(sources),result=create(null)
  for(let n=0;n<keys.length&&n<16;n++){
   const key=keys[n]
   if(!/^[a-z0-9_-]{1,16}$/.test(key)||key==='__proto__'||key==='constructor'||key==='prototype')continue
   const decl=own(sources,key),actions=own(decl,'actions')
   if(!isArray(actions)||actions.length>128)continue
   let ok=false
   for(let i=0;i<actions.length;i++)if(own(actions,i)==='musicUrl')ok=true
   if(!ok)continue
   const values=own(decl,'qualitys')
   if(values===undefined){result[key]='128k';continue}
   if(!isArray(values)||values.length>128)continue
   let list=''
   for(let j=0;j<4;j++)for(let i=0;i<values.length;i++){
    if(own(values,i)===qualities[j]){list+=(list?',':'')+qualities[j];break}
   }
   if(list)result[key]=list
  }
  return encode(result)
 }
`

export function decodeSources(data,qualities){
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('LX_REJECTED')
 const keys=Object.keys(data)
 if(!keys.length||keys.length>16)throw Error('LX_REJECTED')
 const result={}
 for(const id of keys.sort((a,b)=>(sourceRank[a]??9)-(sourceRank[b]??9))){
  if(!validPlatform(id)||typeof data[id]!=='string')throw Error('LX_REJECTED')
  const list=data[id].split(',')
  if(!list.every(q=>qualities.includes(q)))throw Error('LX_REJECTED')
  result[id]=list
 }
 return result
}
