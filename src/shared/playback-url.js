export function toDirectHttpsUrl(rawUrl){
 if(typeof rawUrl!=='string')return null
 if(rawUrl.startsWith('https://'))return rawUrl
 if(!rawUrl.startsWith('http://'))return null
 try{
  const u=new URL(rawUrl)
  if(/(?:^|\.)(?:kuwo\.cn|qqmusic\.qq\.com|kugou\.com|music\.126\.net)$/i.test(u.hostname)){
   u.protocol='https:'
   return u.href
  }
 }catch{}
 return null
}
