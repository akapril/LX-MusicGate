// Shared native chart metadata for Node and Cloudflare.
export function neteaseRow({wyId,...metadata},digest){
 return {id:'lx-'+digest(['wy',wyId]),source:'wy',sourceId:wyId,...metadata,refs:{wyId}}
}

export function kugouUrl(rankId){
 return 'http://mobilecdnbj.kugou.com/api/v3/rank/song?version=9108&ranktype=1&plat=0&pagesize=100&area_code=1&page=1&rankid='+rankId+'&with_res_tag=0'
}

export function kugouRows(data,digest,limit=100){
 const rows=[]
 for(const item of (data?.data?.info||[]).slice(0,limit)){
  const hash=String(item?.hash||'').toUpperCase()
  if(!/^[0-9A-F]{32}$/.test(hash))continue
  const sourceId=String(item.audio_id||item.album_audio_id||'')||hash
  const filename=String(item.filename||'')
  const split=filename.indexOf(' - ')
  const title=String(item.songname||'').trim()||(split<0?filename:filename.slice(split+3)).trim()
  const artist=String(item.singername||'').trim()||(split<0?'':filename.slice(0,split).trim())
  if(!title||!artist)continue
  const image=String(item.trans_param?.union_cover||item.album_img||'').trim()
  const coverUrl=/^https?:\/\//i.test(image)?image.replace('{size}','400').replace(/^http:/i,'https:'):null
  rows.push({id:'lx-'+digest(['kg',sourceId]),source:'kg',sourceId,title,artist,
   album:String(item.album_name||item.remark||'').trim(),duration:Math.round(Number(item.duration)||0),
   refs:{hash,albumAudioId:String(item.album_audio_id||'')},coverUrl})
 }
 return rows
}
