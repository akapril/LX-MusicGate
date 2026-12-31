export const subscribeButton='<button type="button" id="subscribePlaylist">订阅歌单</button>'
export const subscriptionPanel=`<details class="card" id="mySubscriptions">
 <summary>我的订阅<span id="subscriptionCount"></span></summary>
 <p class="note" id="accessNote" hidden></p>
 <p class="note" id="subscriptionHint">开启自动同步后，订阅每天更新。手动修改曲目后会暂停同步，取消订阅会保留歌单。</p>
 <p id="subscriptionMessage" class="result" role="status"></p>
 <button type="button" id="subscriptionBackground" hidden>后台继续</button>
 <fieldset id="subscriptionActions" disabled>
  <button type="button" class="quiet" id="reloadSubscriptions">刷新列表</button>
  <div id="subscriptionList"></div>
 </fieldset>
</details>`

export const subscriptionJs=`
function bindSubscriptions(api,inputId){
 const el=id=>document.getElementById(id)
 const input=el(inputId),controls=el('subscriptionControls'),panel=el('mySubscriptions')
 const background=el('subscriptionBackground')
 const message=el('subscriptionMessage'),list=el('subscriptionList'),count=el('subscriptionCount')
 const labels={ready:'已同步',syncing:'同步中',error:'同步失败',conflict:'已暂停'}
 let session=0,signedIn=false,loaded=false,automatic=true,subIds=new Set(),onlyIssues=false,filterText='',page=1
 const pageSize=20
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
  subIds=new Set(rows.map(r=>String(r.id)))
  list.replaceChildren()
  const missOf=r=>r.status==='ready'?Math.max(0,(r.total||0)-(r.matched||0)):Math.max(0,(r.processed||0)-(r.matched||0))
  const isIssue=r=>r.status==='error'||r.status==='conflict'||missOf(r)>0
  let syncing=0,errors=0,retryableErrors=0,totalMiss=0,issueLists=0
  for(const r of rows){
   if(!r.paused&&r.status==='syncing')syncing++
   if(r.status==='error'||r.status==='conflict')errors++
   if(!r.paused&&r.status==='error')retryableErrors++
   totalMiss+=missOf(r)
   if(isIssue(r))issueLists++
  }
  const bits=[]
  if(syncing)bits.push('同步中 '+syncing)
  if(errors)bits.push('异常 '+errors)
  if(totalMiss)bits.push('未匹配 '+totalMiss+' 首')
  count.textContent=' · '+rows.length+(bits.length?'（'+bits.join('，')+'）':'')
  if(!rows.length){list.append(node('small','还没有订阅。输入网易云公开歌单链接或 ID 即可添加。'));return}
  const needle=filterText.trim().toLowerCase()
  const filtered=rows.filter(r=>{
   if(onlyIssues&&issueLists<rows.length&&!isIssue(r))return false
   if(needle&&!String(r.name||'').toLowerCase().includes(needle)&&!String(r.id||'').includes(needle))return false
   return true
  })
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize))
  if(page>pages)page=pages
  if(page<1)page=1
  if(rows.length>pageSize||issueLists){
   const bar=document.createElement('div')
   bar.className='line subToolbar'
   const search=document.createElement('input')
   search.type='search'
   search.value=filterText
   search.placeholder='筛选名称或 ID'
   search.setAttribute('aria-label','筛选订阅')
   search.oninput=()=>{filterText=search.value;page=1;render(rows);const next=list.querySelector('input[type=search]');if(next){next.focus();next.setSelectionRange(next.value.length,next.value.length)}}
   bar.append(search)
   if(issueLists&&issueLists<rows.length){
    const toggle=node('button',onlyIssues?'显示全部 ('+rows.length+')':'只看异常/未匹配 ('+issueLists+')')
    toggle.type='button'
    toggle.onclick=()=>{onlyIssues=!onlyIssues;page=1;render(rows)}
    bar.append(toggle)
   }
   if(retryableErrors){
    const retry=node('button','重试失败 ('+retryableErrors+')')
    retry.type='button'
    retry.onclick=()=>run('retryFailedSubscriptions')
    bar.append(retry)
   }
   list.append(bar)
  }
  const start=(page-1)*pageSize,slice=filtered.slice(start,start+pageSize)
  if(!slice.length)list.append(node('small','没有匹配的订阅。'))
  for(const row of slice){
   const miss=missOf(row)
   const item=document.createElement('article')
   item.dataset.status=row.status
   item.setAttribute('aria-label',row.name||'网易云歌单 '+row.id)
   const title=document.createElement('div')
   title.className='line'
   title.append(node('strong',row.name||'网易云歌单 '+row.id),node('span',row.paused?'已暂停':labels[row.status]||'待同步'))
   const progress='已匹配 '+row.matched+' / '+row.total+' 首'+(miss?' · 未匹配 '+miss+' 首':'')+(row.status==='syncing'?' · 已处理 '+row.processed+' 首':'')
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
  if(pages>1){
   const pager=document.createElement('div')
   pager.className='line subPager'
   const prev=node('button','上一页')
   prev.type='button';prev.disabled=page<=1
   prev.onclick=()=>{page--;render(rows);list.scrollIntoView({block:'nearest'})}
   const next=node('button','下一页')
   next.type='button';next.disabled=page>=pages
   next.onclick=()=>{page++;render(rows);list.scrollIntoView({block:'nearest'})}
   pager.append(prev,node('small','第 '+page+' / '+pages+' 页（共 '+filtered.length+' 条）'),next)
   list.append(pager)
  }
 }
 async function run(name,fields={},options={}){
  if(!signedIn||controls.matches(':disabled'))return false
  const current=session
  let ok=false
  lock(true)
  loaded=true
  panel.open=true
  notice(name==='listSubscriptions'?'正在读取订阅…':name==='unsubscribePlaylist'?'正在取消订阅…':name==='retryFailedSubscriptions'?'正在加入重试队列…':'正在同步歌单…')
  try{
   let result=await api(name,fields),processed=-1
   while(current===session){
    if(!result.ok||!Array.isArray(result.subscriptions))throw Error(result.message||'无法读取订阅，请刷新列表。')
    schedule(!result.automaticDisabled)
    render(result.subscriptions)
    const id=result.next
    notice(result.message||(id?'正在同步歌单…':''))
    if(!id||name==='listSubscriptions'||name==='unsubscribePlaylist'||name==='retryFailedSubscriptions'){ok=true;break}
    const row=result.subscriptions.find(r=>r.id===id)
    if(!row||!Number.isSafeInteger(row.processed)||row.processed<=processed)throw Error('同步进度未更新，请稍后继续。')
    processed=row.processed
    background.hidden=!automatic
    result=await api('syncSubscription',{id,continue:true})
   }
   return ok
  }catch(e){
   if(current===session)notice(e.publicMessage||(e.name==='Error'&&e.message)||'网络连接中断，请刷新列表后继续同步。',true)
   if(options.rethrow)throw e
   return false
  }finally{if(current===session)lock(false)}
 }
 function subscribe(value,options){
  const raw=String(value||'').trim()
  if(!raw){notice('请先粘贴网易云歌单链接或歌单 ID。',true);input.focus();return Promise.resolve(false)}
  return run('subscribePlaylist',{input:raw,...(options?.defer?{defer:true}:{})},options)
 }
 function subscribeMany(values){
  const inputs=Array.isArray(values)?values.map(v=>String(v||'').trim()).filter(Boolean):[]
  if(!inputs.length){notice('没有可订阅的公开歌单。',true);return Promise.resolve(false)}
  return run('subscribePlaylist',{inputs},{rethrow:true})
 }
 async function ids(){
  if(!signedIn)return new Set()
  if(loaded)return new Set(subIds)
  try{
   const result=await api('listSubscriptions')
   if(result?.ok&&Array.isArray(result.subscriptions)){
    schedule(!result.automaticDisabled)
    render(result.subscriptions)
    loaded=true
   }
  }catch{}
  return new Set(subIds)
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
  subIds=new Set()
  onlyIssues=false
  filterText=''
  page=1
  count.textContent=''
  list.replaceChildren()
  notice('')
 }
 return {subscribe,subscribeMany,ids,reset,lock}
}
`
