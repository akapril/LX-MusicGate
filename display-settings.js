export const chartNames={
 'chart-kw-hot':'酷我热歌榜','chart-kw-soar':'酷我飙升榜',
 'chart-kw-new':'酷我新歌榜','chart-kw-classic':'酷我经典榜',
 'chart-kw-western':'酷我欧美榜','chart-kw-short':'短视频热歌榜',
 'chart-tx-hot':'QQ音乐热歌榜','chart-tx-new':'QQ音乐新歌榜'
}

export function displaySettings(raw={},suffix=false){
 return {
  includeChartsInPlaylists:raw?.includeChartsInPlaylists!==false,
  titleSuffix:typeof raw?.titleSuffix==='boolean'?raw.titleSuffix:suffix,
  enabledCharts:Object.keys(chartNames).filter(id=>!Array.isArray(raw?.enabledCharts)||raw.enabledCharts.includes(id))
 }
}

export function validDisplay(raw){
 return typeof raw?.includeChartsInPlaylists==='boolean'&&typeof raw.titleSuffix==='boolean'&&
  Array.isArray(raw.enabledCharts)&&raw.enabledCharts.every(id=>typeof id==='string'&&Object.hasOwn(chartNames,id))
}
