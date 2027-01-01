export const fillCard=`<details class="card" id="fillCard" hidden>
 <summary>按需补齐备用音源</summary>
 <p class="note">只保存匹配的歌曲标识和元数据，不下载音频。备用标识不保证每次都能播放。</p>
 <label class="choice">记录播放时成功解析的备用源<input type="checkbox" role="switch" id="fillLearn"><span class="switch"></span></label>
 <label class="choice">空闲时自动补齐常听歌曲<input type="checkbox" role="switch" id="fillAuto"><span class="switch"></span></label>
 <p class="note">自动任务优先收藏、最近播放和常听歌曲。主动补齐会向已选平台搜索歌名和歌手。指定歌单优先，暂停会同时暂停两种后台搜索。</p>
 <p id="fillState" class="note"></p>
 <select id="fillList" aria-label="选择待补齐歌单"></select>
 <div class="tools">
  <button type="button" id="fillPreview">预览歌单</button>
  <button type="button" id="fillStart">开始补齐</button>
  <button type="button" id="fillPause">暂停</button>
  <button type="button" id="fillReload" class="quiet">刷新</button>
 </div>
 <p class="result" role="status" id="fillResult"></p>
</details>`

export const fillJs=`
function bindFill(api){
 const get=name=>document.getElementById('fill'+name)
 const card=get('Card'),learn=get('Learn'),auto=get('Auto'),list=get('List'),msg=get('Result')
 let session=0,busy=false,status=null,preview=''
 function controls(){
  learn.checked=!!status?.learn
  auto.checked=!!status?.auto
  learn.disabled=auto.disabled=busy||!status
  list.disabled=get('Preview').disabled=busy||!list.value
  get('Start').disabled=busy||!status?.available||!preview||preview!==list.value||!!status.list
  get('Pause').hidden=!status?.list&&!status?.auto&&!status?.paused
  get('Pause').disabled=get('Reload').disabled=busy
  get('Pause').textContent=status?.paused?'继续':'暂停'
 }
 function render(s){
  status=s
  const name=Array.from(list.options).find(o=>o.value===s.list)?.textContent
  const mode=s.list?'指定歌单 · '+(name||'已移除'):s.auto?'自动补齐':'无后台任务'
  const state=s.paused?'已暂停':!s.available?'请启用在线搜索和可用的洛雪音源':s.used>=s.limit?'明日继续':
   s.retryAt>Date.now()?'检索失败，稍后重试':s.waiting?'等待空闲':''
  const limits=(s.cooldowns||[]).map(({source,until})=>{
   const date=new Date(until).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})
   return (names[source]||source)+' 后台搜索限流，预计 '+date+' 恢复'
  })
  get('State').textContent=[mode,state,...limits,'已处理 '+s.checked+' 首，新增 '+s.added+' 首，异常 '+s.errors+' 次',
   '本机今日已用 '+s.used+' / '+s.limit+' 首，所有账号共享'].filter(Boolean).join(' · ')
 }
 function clear(){preview='';msg.textContent='';controls()}
 async function run(action,fields={}){
  if(busy||card.hidden)return
  const current=session
  busy=true
  clear()
  try{
   const result=await api('fallback'+action,fields)
   if(session!==current)return
   if(action==='Lists'){
    const previous=list.value
    list.replaceChildren(...result.lists.map(r=>new Option(r.name,r.id)))
    const target=result.status.list||previous
    if(result.lists.some(r=>r.id===target))list.value=target
    if(!list.value)msg.textContent='暂无已保存的歌单。'
   }
   render(result.status)
   if(action==='Preview'){
    const p=result.preview
    if(p.pending)preview=fields.id
    msg.textContent='在线曲目 '+p.total+' 首，已有备用 '+p.covered+' 首，待补齐 '+p.pending+' 首。'
   }
   msg.dataset.kind='ok'
  }catch(e){
   if(session===current){
    msg.textContent=e.publicMessage||'操作失败，请刷新后重试。'
    msg.dataset.kind='err'
   }
  }finally{if(session===current){busy=false;controls()}}
 }
 card.ontoggle=()=>{if(card.open)run('Lists')}
 get('Reload').onclick=()=>run('Lists')
 learn.onchange=auto.onchange=()=>run('Save',{learn:learn.checked,auto:auto.checked})
 get('Preview').onclick=()=>run('Preview',{id:list.value})
 get('Start').onclick=()=>run('Start',{id:list.value})
 get('Pause').onclick=()=>run('Pause',{paused:!status.paused})
 list.onchange=clear
 return enabled=>{
  session++
  status=null
  card.hidden=!enabled
  card.open=busy=false
  list.replaceChildren()
  get('State').textContent=''
  clear()
 }
}
`
