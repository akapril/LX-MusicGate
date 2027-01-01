// Require a provider-owned import key as well as the conventional playlist suffix.
export function isNeteaseLiked(name,importKey){
 return typeof name==='string'&&/喜欢的(?:音乐|歌)$/.test(name.trim())&&
  typeof importKey==='string'&&/^(?:wy:\d{1,20}:|plsearch:wy:\d{1,20}$)/.test(importKey)
}
