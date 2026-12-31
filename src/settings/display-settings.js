export const neteaseCharts=[
 {id:'chart-wy-hot',name:'网易云热歌榜',topId:'3778678'},
 {id:'chart-wy-new',name:'网易云新歌榜',topId:'3779629'},
 {id:'chart-wy-soar',name:'网易云飙升榜',topId:'19723756'},
 {id:'chart-wy-orig',name:'网易云原创榜',topId:'2884035'}
].map(chart=>({...chart,source:'wy',comment:'网易云公开榜单（自动定时刷新，只读）'}))

export const kugouCharts=[
 {id:'chart-kg-top500',name:'酷狗 TOP500',rankId:'8888'},
 {id:'chart-kg-soar',name:'酷狗飙升榜',rankId:'6666'},
 {id:'chart-kg-new',name:'酷狗新歌榜',rankId:'74534'},
 {id:'chart-kg-cn',name:'酷狗内地榜',rankId:'31308'}
].map(chart=>({...chart,source:'kg',comment:'酷狗公开榜单（自动定时刷新，只读）'}))

export const chartNames={
 'chart-kw-hot':'酷我热歌榜','chart-kw-soar':'酷我飙升榜',
 'chart-kw-new':'酷我新歌榜','chart-kw-classic':'酷我经典榜',
 'chart-kw-western':'酷我欧美榜','chart-kw-short':'短视频热歌榜',
 'chart-tx-hot':'QQ音乐热歌榜','chart-tx-new':'QQ音乐新歌榜',
 ...Object.fromEntries([...neteaseCharts,...kugouCharts].map(c=>[c.id,c.name]))
}

const catalogDefaults={dedupeTracks:false,includePoolInSearch:true,includePlaylistsInSearch:true}

export function displaySettings(raw={},suffix=false){
 const display={
  includeChartsInPlaylists:raw?.includeChartsInPlaylists!==false,
  titleSuffix:typeof raw?.titleSuffix==='boolean'?raw.titleSuffix:suffix,
  enabledCharts:Object.keys(chartNames).filter(id=>!Array.isArray(raw?.enabledCharts)||raw.enabledCharts.includes(id))
 }
 // Keep legacy JSON and backups unchanged until a toggle is explicitly saved.
 for(const [key,fallback] of Object.entries(catalogDefaults)){
  if(typeof raw?.[key]==='boolean')display[key]=raw[key]
  else Object.defineProperty(display,key,{value:fallback,writable:true,configurable:true})
 }
 return display
}

export function validDisplay(raw){
 return typeof raw?.includeChartsInPlaylists==='boolean'&&typeof raw.titleSuffix==='boolean'&&
  Object.keys(catalogDefaults).every(key=>!Object.hasOwn(raw,key)||typeof raw[key]==='boolean')&&
  Array.isArray(raw.enabledCharts)&&raw.enabledCharts.every(id=>typeof id==='string'&&Object.hasOwn(chartNames,id))
}
