export const likedSyncCard=`<details class="card" id="likedSyncCard">
 <summary>网易云喜欢歌单自动收藏</summary>
 <label class="choice">自动收藏歌曲
  <input type="checkbox" role="switch" id="likedSync" aria-describedby="likedSyncHint" disabled>
  <span class="switch"></span>
 </label>
 <p class="note" id="likedSyncHint">仅对当前账号生效，默认开启。适用于名称以「喜欢的音乐」或「喜欢的歌」结尾的网易云歌单。开启时会将已导入的歌曲补入收藏，后续同步只收藏新增歌曲。手动取消的收藏不会自动恢复，关闭后保留已有收藏。</p>
 <p class="result" role="status" id="likedSyncMessage"></p>
 <button type="button" id="retryLikedSync" hidden>重试</button>
</details>`

export const likedSyncJs=`
function bindLikedSync(api){
 const card=document.getElementById('likedSyncCard'),toggle=document.getElementById('likedSync')
 const message=document.getElementById('likedSyncMessage'),retry=document.getElementById('retryLikedSync')
 let session=0,enabled=null,busy=false
 async function update(save=false){
  if(busy)return
  const current=session
  busy=true
  toggle.disabled=retry.hidden=true
  message.dataset.kind='ok'
  message.textContent=save?'正在保存…':'正在读取…'
  try{
   const result=save?await api('saveLikedSync',{enabled:toggle.checked}):await api('readLikedSync')
   if(current!==session)return
   if(!result?.ok||typeof result.enabled!=='boolean')throw Error(result?.message||'设置响应无效，请重试。')
   enabled=result.enabled
   message.textContent=save?(enabled?'自动收藏已开启。':'自动收藏已关闭。'):''
  }catch(e){
   if(current!==session)return
   message.dataset.kind='err'
   message.textContent=e.publicMessage||(e.name==='Error'&&e.message)||'网络连接失败，请重试。'
   if(!save)enabled=null
   retry.hidden=save
  }finally{
   if(current===session){
    busy=false
    toggle.checked=enabled===true
    toggle.disabled=enabled===null
   }
  }
 }
 card.ontoggle=()=>{if(card.open)update()}
 retry.onclick=()=>update()
 toggle.onchange=()=>update(true)
 return ()=>{
  session++
  enabled=null
  busy=false
  card.open=toggle.checked=false
  retry.hidden=toggle.disabled=true
  message.textContent=''
 }
}
`
