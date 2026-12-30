export const taskCard=`<div class="card" id="taskOverview">
 <div class="line"><h2>后台任务</h2><button id="reloadTasks" type="button" class="quiet">刷新列表</button></div>
 <p class="note">暂停榜单或发现池的定时刷新后，正在执行的任务仍会完成。订阅任务每次推进一批，暂停后保留进度。</p>
 <p id="taskNotice" role="status" hidden></p>
</div>
<div id="taskList"></div>`

export const taskJs=`
function bindTasks(api){
 const get=id=>document.getElementById(id)
 const list=get('taskList'),status=get('taskNotice'),refresh=get('reloadTasks')
 const labels={idle:'等待执行',ready:'已完成',running:'执行中',syncing:'分批同步',error:'执行失败',conflict:'本地已修改',paused:'已暂停'}
 let generation=0,active=false,busy=false
 function element(tag,text,css){
  const node=document.createElement(tag)
  if(text)node.textContent=text
  if(css)node.className=css
  return node
 }
 function show(text,error=false){
  status.textContent=text||''
  status.hidden=!text
  status.dataset.kind=error?'err':'ok'
 }
 function stamp(value){
  const date=new Date(value)
  return value&&Number.isFinite(date.getTime())?date.toLocaleString('zh-CN',{
   month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—'
 }
 function duration(ms){
  return ms==null?'—':ms<1000?ms+' ms':(ms/1000).toFixed(1)+' 秒'
 }
 function render(tasks){
  list.replaceChildren()
  for(const row of tasks){
   const card=element('article','','card taskRow')
   card.dataset.status=row.status
   const title=element('div','','line')
   const name=row.owner?row.owner+' · '+row.name+' #'+row.id.slice(-6):row.name
   title.append(element('h3',name),element('span',labels[row.status]||'未知','taskStatus'))
   card.append(title)
   const stats=element('div','','taskStats')
   const progress=row.id==='pool'?'底库 '+row.processed+' 首':
    row.id==='charts'?'刷新 '+row.processed+' / '+row.total+' 个榜单':'已处理 '+row.processed+' / '+row.total+' 首'
   stats.append(element('small',progress),element('small','上次耗时 '+duration(row.durationMs)))
   const dates=element('div','','syncDates')
   dates.append(element('small','上次执行 '+stamp(row.lastRun)),element('small',row.automaticDisabled?'全局自动同步已关闭':'下次检查 '+stamp(row.nextRun)))
   card.append(stats,dates,element('p',row.message,'note'))
   const actions=element('div','','tools')
   function button(text,action){
    const node=element('button',text)
    node.type='button'
    node.onclick=()=>request(action,row.id)
    actions.append(node)
   }
   if(!row.paused&&row.status!=='running')button(row.status==='error'?'重试':row.owner?'同步一批':'立即执行','runTask')
   if(row.status!=='conflict'){
    if(row.paused)button('恢复','resumeTask')
    else button('暂停','pauseTask')
   }
   card.append(actions)
   if(row.history?.length){
    const history=element('details','','taskHistory')
    history.append(element('summary','执行记录 · 最近 '+row.history.length+' 次'))
    for(const entry of row.history){
     const text=[stamp(entry.lastRun),entry.automatic?'后台':'手动',labels[entry.status],duration(entry.durationMs)].join(' · ')
     const line=element('p',text,'note')
     line.append(element('br'),document.createTextNode(entry.message||''))
     history.append(line)
    }
    card.append(history)
   }
   list.append(card)
  }
 }
 function lock(value){
  busy=refresh.disabled=value
  for(const button of list.querySelectorAll('button'))button.disabled=value
 }
 async function request(action='listTasks',id){
  if(!active||busy)return
  const key=generation
  lock(true)
  show(action==='listTasks'?'正在读取任务…':'正在执行操作…')
  try{
   const result=await api(action,id?{id}:{})
   if(key!==generation)return
   if(!result.ok||!Array.isArray(result.tasks)){
    show(result.message||'操作未完成，请刷新后重试。',true)
    return
   }
   render(result.tasks)
   show(result.message)
  }catch(error){
   if(key===generation)show(error.publicMessage||'任务请求失败，请刷新后重试。',true)
  }finally{if(key===generation)lock(false)}
 }
 refresh.onclick=()=>request()
 get('tab-tasks').addEventListener('showtasks',()=>request())
 return function resetTasks(admin){
  generation++
  active=admin===true
  list.replaceChildren()
  lock(!active)
  show('')
 }
}
`
