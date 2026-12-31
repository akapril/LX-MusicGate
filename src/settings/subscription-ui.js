export const subscribeButton='<button type="button" id="subscribePlaylist">订阅歌单</button>'
export const subscriptionPanel=`<p class="note" id="accessNote" hidden></p>
 <p class="note" id="subscriptionHint">开启自动同步后，订阅每天更新。手动修改曲目后会暂停同步，取消订阅会保留歌单。</p>
 <p id="subscriptionMessage" class="result" role="status"></p>
 <button type="button" id="subscriptionBackground" hidden>后台继续</button>
 <fieldset id="subscriptionActions" disabled>
 <details id="mySubscriptions">
  <summary>我的订阅<span id="subscriptionCount"></span></summary>
  <button type="button" class="quiet" id="reloadSubscriptions">刷新列表</button>
  <div id="subscriptionList"></div>
 </details>
 </fieldset>`

export const subscriptionJs=`
function bindSubscriptions(api,inputId){
 const el=id=>document.getElementById(id)
 const input=el(inputId),controls=el('subscriptionControls'),panel=el('mySubscriptions')
 const background=el('subscriptionBackground')
 const message=el('subscriptionMessage'),list=el('subscriptionList'),count=el('subscriptionCount')
 const labels={ready:'已同步',syncing:'同步中',error:'同步失败',conflict:'已暂停'}
 let session=0,signedIn=false,loaded=false,automatic=true
 const hint=el('subscriptionHint'),originalHint=hint.textContent
 function schedule(enabled){
  automatic=enabled
  hint.textContent=enabled?originalHint:'自动同步已关闭，可在此手动同步。取消订阅会保留已同步的歌单。'
  if(!enabled)background.hidden=true
 }
 el('tab-playlists').addEventListener('syncpolicy',e=>{
  if(!signedIn)return
  schedule(e.detail)
  if(panel.open)run('listSubscriptions')
  else loaded=false
 })
 function lock(active){
  controls.disabled=el('subscriptionActions').disabled=active
  background.hidden=true
 }
 function notice(text,error=false){
  message.textContent=text||''
  message.dataset.kind=error?'err':'ok'
 }
 function node(tag,text){
  const item=document.createElement(tag)
  item.textContent=text
  return item
 }
 function time(iso,empty){
  const date=new Date(iso)
  if(!iso||!Number.isFinite(date.getTime()))return empty
  const result=node('time',date.toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}))
  result.dateTime=iso
  return result
 }
 function action(text,name,id){
  const button=node('button',text)
  button.type='button'
  button.onclick=()=>run(name,{id})
  return button
 }
 function render(rows){
  list.replaceChildren()
  count.textContent=' · '+rows.length
  if(!rows.length)list.append(node('small','还没有订阅。输入网易云公开歌单链接或 ID 即可添加。'))
  for(const row of rows){
   const item=document.createElement('article')
   item.dataset.status=row.status
   item.setAttribute('aria-label',row.name||'网易云歌单 '+row.id)
   const title=document.createElement('div')
   title.className='line'
   title.append(node('strong',row.name||'网易云歌单 '+row.id),node('span',row.paused?'已暂停':labels[row.status]||'待同步'))
   const progress='已匹配 '+row.matched+' / '+row.total+' 首'+(row.status==='syncing'?' · 已处理 '+row.processed+' 首':'')
   const dates=node('small','')
   dates.className='syncDates'
   const last=node('span','上次同步 '),next=node('span','下次检查 ')
   last.append(time(row.lastSync,'未完成'))
   next.append(time(row.nextSync,'待定'))
   dates.append(last)
   if(automatic)dates.append(next)
   item.append(title,node('small',progress),dates)
   if((row.status==='error'||row.status==='conflict')&&row.message)item.append(node('p',row.message))
   const tools=document.createElement('div')
   tools.className='tools'
   if(!row.paused)tools.append(action(row.status==='syncing'?'继续同步':'立即同步','syncSubscription',row.id))
   if(row.status!=='conflict')tools.append(row.paused?action('恢复同步','resumeSubscription',row.id):
    action('暂停同步','pauseSubscription',row.id))
   tools.append(action('取消订阅','unsubscribePlaylist',row.id))
   item.append(tools)
   list.append(item)
  }
 }
 async function run(name,fields={}){
  if(!signedIn||controls.matches(':disabled'))return
  const current=session
  lock(true)
  loaded=true
  panel.open=true
  notice(name==='listSubscriptions'?'正在读取订阅…':name==='unsubscribePlaylist'?'正在取消订阅…':'正在同步歌单…')
  try{
   let result=await api(name,fields),processed=-1
   while(current===session){
    if(!result.ok||!Array.isArray(result.subscriptions))throw Error(result.message||'无法读取订阅，请刷新列表。')
    schedule(!result.automaticDisabled)
    render(result.subscriptions)
    const id=result.next
    notice(result.message||(id?'正在同步歌单…':''))
    if(!id||name==='listSubscriptions'||name==='unsubscribePlaylist')break
    const row=result.subscriptions.find(r=>r.id===id)
    if(!row||!Number.isSafeInteger(row.processed)||row.processed<=processed)throw Error('同步进度未更新，请稍后继续。')
    processed=row.processed
    background.hidden=!automatic
    result=await api('syncSubscription',{id,continue:true})
   }
  }catch(e){
   if(current===session)notice(e.publicMessage||(e.name==='Error'&&e.message)||'网络连接中断，请刷新列表后继续同步。',true)
  }finally{if(current===session)lock(false)}
 }
 function subscribe(value){
  const raw=String(value||'').trim()
  if(!raw){notice('请先粘贴网易云歌单链接或歌单 ID。',true);input.focus();return}
  return run('subscribePlaylist',{input:raw})
 }
 // The server keeps the last completed batch. Ignore late replies from a
 // detached loop, including any next cursor it could otherwise submit.
 background.onclick=()=>{
  session++
  lock(false)
  notice('后台将按计划继续同步。可刷新列表查看进度，或点击「继续同步」立即处理。')
 }
 el('subscribePlaylist').onclick=()=>subscribe(input.value)
 panel.ontoggle=()=>{if(panel.open&&!loaded)run('listSubscriptions')}
 el('reloadSubscriptions').onclick=()=>run('listSubscriptions')
 function reset(active=false,permissions={}){
  session++
  const noSubscription=permissions.subscriptions===false,noImport=permissions.import===false
  signedIn=active&&!noSubscription
  schedule(true)
  for(const id of ['wyBtn','importNetease','listNetease','neteaseSearch','importHint'])if(el(id))el(id).hidden=noImport
  el('playlistSource').value='wy'
  el('neteaseQuery').value=''
  el('neteaseList').replaceChildren()
  el('neteaseList').hidden=true
  controls.hidden=noImport&&noSubscription
  el('subscribePlaylist').hidden=el('subscriptionActions').hidden=el('subscriptionHint').hidden=noSubscription
  const disabled=Object.keys(permissions).filter(key=>!permissions[key]).map(key=>accessLabels[key])
  el('accessNote').hidden=!disabled.length
  el('accessNote').textContent=disabled.length?'此账号未开放'+disabled.join('、')+'。':''
  el('guestNote').querySelector('[data-go=playlists]').hidden=noImport
  el('openBackup').hidden=permissions.backup===false
  el('openSubscriptions').hidden=noSubscription
  const welcome=el('guestNote').querySelector('.note')
  if(!welcome.dataset.description)welcome.dataset.description=welcome.textContent
  welcome.textContent=disabled.length?el('accessNote').textContent:welcome.dataset.description
  lock(!active)
  loaded=panel.open=false
  count.textContent=''
  list.replaceChildren()
  notice('')
 }
 return {subscribe,reset,lock}
}
`
