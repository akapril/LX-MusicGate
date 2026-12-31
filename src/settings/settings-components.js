import {chartNames} from './display-settings.js'
import {icon} from './dashboard-ui.js'
import {platforms} from '../shared/lx-platforms.js'
export {settingsStyles} from './settings-styles.js'

// Markup and browser bindings shared by the private server and the D1 Worker.

export const poolCard=`<details class="card" id="poolCard">
 <summary>扩展发现底库<span id="poolSummary"></span></summary>
 <p class="note" id="poolInfo"></p>
 <button type="button" id="refreshPool">立即刷新底库</button>
 <p role="status" id="poolMessage"></p>
</details>`
export const poolJs=`
function bindPool(send){
 const button=document.getElementById('refreshPool'),message=document.getElementById('poolMessage')
 function renderPool(pool){
  if(pool){
   document.getElementById('poolInfo').textContent=pool.count+' 首 · 最近更新 '+(pool.updatedAt?new Date(pool.updatedAt).toLocaleString():'尚未刷新')
   const sum=document.getElementById('poolSummary')
   if(sum)sum.textContent=' · '+pool.count+' 首'
  }
 }
 button.onclick=async()=>{
  button.disabled=true
  message.textContent='正在刷新…'
  try{
   const data=await send('refreshPool')
   renderPool(data)
   message.textContent=data.message
  }catch(e){message.textContent=e.publicMessage||'刷新失败，请稍后重试'}
  finally{button.disabled=false}
 }
 return renderPool
}
`

const toggle=(id,title)=>`<label class="choice">${title}<input type="checkbox" role="switch" id="${id}"><span class="switch"></span></label>`
export const displayCard=`<details class="card" id="displayCard" hidden>
 <summary>榜单与显示<span id="displaySummary"></span></summary>
 <div class="displayGroup">
  ${toggle('includeChartsInPlaylists','在歌单列表显示排行榜')}
  ${toggle('titleSuffix','显示歌曲来源后缀')}
  ${toggle('dedupeTracks','同名同歌手去重展示')}
  ${toggle('includePoolInSearch','空查询与索引包含发现底库')}
  ${toggle('includePlaylistsInSearch','普通搜索附加网易云歌单')}
 </div>
 <p class="note">仅勾选的榜单会刷新并用于专辑推荐。设置对所有账号生效。</p>
 <div class="chartOptions">${Object.entries(chartNames).map(([id,title])=>toggle(id,title)).join('')}</div>
 <button type="button" class="primary" id="saveDisplay">保存显示设置</button>
 <p role="status" id="displayMessage"></p>
</details>`

export const userCard=cloud=>`<div class="card" id="userCard" hidden>
 <div class="line"><h2>用户管理</h2><button type="button" id="reloadUsers" class="quiet">刷新列表</button></div>
 <p class="note">禁用后将停止登录和订阅同步，已有数据保留。最后活跃时间每 5 分钟最多更新一次。</p>
 <div id="userList"></div>
 <p class="note">用户名限 1–32 位字母、数字、下划线或短横线。主账号由服务配置管理。</p>
 <div class="tools">
  <input id="extraName" aria-label="用户名" placeholder="用户名" maxlength="32" autocomplete="off">
  <input id="extraPass" maxlength="1024" aria-label="新密码" placeholder="新密码（至少 6 位）" type="password" autocomplete="new-password">
  <button type="button" id="saveUser" class="primary">新增用户</button>
  <button type="button" id="cancelReset" hidden>取消</button>
 </div>
 <p role="status" id="userMessage"></p>
</div>`

export const managementJs=`
const accessLabels={import:'歌单导入',subscriptions:'歌单订阅',backup:'备份与恢复',download:'下载'}
function bindManagement(api,cloud=false){
 const el=id=>document.getElementById(id)
 const charts=${JSON.stringify(Object.keys(chartNames))}
 let generation=0
 const reset=name=>{
  el('extraName').value=name
  el('extraName').readOnly=!!name
  el('extraPass').value=''
  el('cancelReset').hidden=!name
  el('saveUser').textContent=name?'重置密码':'新增用户'
 }
 function lockUsers(busy){
  const card=el('userCard')
  card.setAttribute('aria-busy',String(busy))
  for(const item of card.querySelectorAll('input,button'))item.disabled=busy
 }
 function renderUsers(rows){
  const list=el('userList')
  list.replaceChildren()
  for(const {username,primary,playlists,lastActive,enabled=true,needsReset,permissions={}} of rows){
   const row=document.createElement('article')
   row.className='userRow'
   row.dataset.state=!enabled?'disabled':needsReset?'reset':'active'
   const info=document.createElement('div')
   info.className='userDetails'
   const label=document.createElement('strong')
   label.textContent=username+(primary?'（主账号）':'')
   const state=document.createElement('span')
   state.textContent=!enabled?'已禁用':needsReset?'需重置密码':'已启用'
   const detail=document.createElement('small')
   const when=lastActive?new Date(lastActive).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'暂无记录'
   detail.textContent=(playlists==null?'歌单数不可用':playlists+' 个歌单')+' · 最后活跃 '+when
   info.append(label,' ',state,detail)
   row.append(info)
   if(!primary){
    const tools=document.createElement('div')
    tools.className='tools'
    const rights=document.createElement('fieldset')
    rights.className='userRights'
    rights.hidden=true
    rights.setAttribute('aria-label',username+' 的账号权限')
    const options=document.createElement('div')
    options.className='chartOptions'
    for(const [key,title] of Object.entries(accessLabels)){
     const choice=document.createElement('label'),name=document.createElement('span')
     choice.className='choice'
     name.textContent=title
     const input=document.createElement('input'),slider=document.createElement('span')
     input.type='checkbox'
     input.setAttribute('role','switch')
     input.name=key
     input.checked=permissions[key]!==false
     slider.className='switch'
     choice.append(name,input,slider)
     options.append(choice)
    }
    const hint=document.createElement('small')
    hint.textContent='关闭订阅会暂停后台同步，保留已有歌单。关闭导入也会限制恢复含曲目或歌单的备份。下载权限只控制 Subsonic 下载接口。'
    const save=document.createElement('button')
    save.type='button'
    save.textContent='保存权限'
    save.className='primary'
    const expectedPermissions=Object.fromEntries(Object.keys(accessLabels).map(key=>[key,permissions[key]!==false]))
    save.onclick=()=>users('setUserPermissions',{username,expectedPermissions,permissions:Object.fromEntries(
     Array.from(options.querySelectorAll('input'),input=>[input.name,input.checked]))})
    rights.append(options,hint,save)
    const button=(text,click)=>{
     const b=document.createElement('button')
     b.type='button'
     b.textContent=text
     b.onclick=click
     tools.append(b)
     return b
    }
    const edit=button('权限',()=>{
     rights.hidden=!rights.hidden
     edit.setAttribute('aria-expanded',String(!rights.hidden))
    })
    edit.setAttribute('aria-expanded','false')
    button('重置密码',()=>{reset(username);el('extraPass').focus()})
    button(enabled?'禁用':'恢复',()=>{
     if(!enabled||confirm('禁用账号 '+username+'？将暂停访问和订阅同步。'))users('setUserEnabled',{username,enabled:!enabled})
    })
    button('删除',()=>{
     if(confirm('删除账号 '+username+'？歌单和订阅将保留，同名账号可重新访问。'))users('deleteUser',{username})
    })
    row.append(tools,rights)
   }
   list.append(row)
  }
 }
 async function users(action='listUsers',fields={}){
  const current=++generation
  const msg=el('userMessage')
  msg.textContent=''
  lockUsers(true)
  try{
   if(action!=='listUsers'){
    await api(action,fields)
    if(current!==generation)return
    reset('')
    msg.textContent='已更新账号'
   }
   const result=await api('listUsers',{includeActivity:true})
   if(current!==generation)return
   renderUsers(result.users)
  }catch(e){
   if(current===generation)msg.textContent=e.publicMessage||(cloud&&e.message)||'账号操作失败，请重试。'
  }finally{if(current===generation)lockUsers(false)}
 }
 el('reloadUsers').onclick=()=>users()
 el('cancelReset').onclick=()=>reset('')
 el('saveUser').onclick=()=>{
  const name=el('extraName')
  users(name.readOnly?'resetUserPassword':'addUser',{username:name.value.trim(),newPassword:el('extraPass').value})
  el('extraPass').value=''
 }
 el('saveDisplay').onclick=async()=>{
  const display={
   includeChartsInPlaylists:el('includeChartsInPlaylists').checked,
   titleSuffix:el('titleSuffix').checked,
   dedupeTracks:el('dedupeTracks').checked,
   includePoolInSearch:el('includePoolInSearch').checked,
   includePlaylistsInSearch:el('includePlaylistsInSearch').checked,
   enabledCharts:charts.filter(id=>el(id).checked)
  }
  const msg=el('displayMessage')
  el('saveDisplay').disabled=true
  try{
   await api('setDisplaySettings',{display})
   const sum=el('displaySummary')
   if(sum)sum.textContent=' · 已启用 '+display.enabledCharts.length+'/'+charts.length
   msg.textContent='设置已保存'
  }
  catch(e){msg.textContent=e.publicMessage||'保存失败，请重试。'}
  finally{el('saveDisplay').disabled=false}
 }
 return ({admin,display}={})=>{
  generation++
  el('userList').replaceChildren()
  el('userCard').hidden=!display||!admin
  el('displayCard').hidden=!display||!admin
  el('displayMessage').textContent=''
  el('userMessage').textContent=''
  reset('')
  lockUsers(!admin||!display)
  if(!admin||!display)return
  for(const key of ['includeChartsInPlaylists','titleSuffix'])el(key).checked=display[key]
  el('dedupeTracks').checked=display.dedupeTracks===true
  el('includePoolInSearch').checked=display.includePoolInSearch!==false
  el('includePlaylistsInSearch').checked=display.includePlaylistsInSearch!==false
  for(const id of charts)el(id).checked=display.enabledCharts.includes(id)
  const sum=el('displaySummary')
  if(sum)sum.textContent=' · 已启用 '+display.enabledCharts.length+'/'+charts.length
  users()
 }
}
`

export const diagnosticsHtml=`
<div class="card" id="playbackCard" hidden>
 <h2>播放统计</h2>
 <p class="note">统计当前实例最近 <span id="playbackLimit"></span> 次 LX 起播请求，耗时截至服务返回响应。302 仅表示已返回直连地址，服务成功率无法反映客户端是否播放完成。</p>
 <div id="playbackStats"></div>
</div>
<div class="card" id="health">
 <h2>解析缓存与熔断</h2>
 <p class="note" id="cacheStats"></p>
 <div id="functionGraphInfo" hidden>
  <div class="tools"><strong>华为云 FunctionGraph</strong><button type="button" id="probeFunctionGraph">测试节点</button></div>
  <p class="note" id="functionGraphStats"></p>
  <p class="result" role="status" id="functionGraphResult"></p>
 </div>
 <div class="tools"><button type="button" id="refreshDiagnostics">刷新诊断</button><button type="button" id="clearCache">清空缓存</button><button type="button" id="resetCircuit">重置熔断</button></div>
 <p role="status" id="healthStatus"></p>
 <div class="diagTable" id="circuitTable"></div>
</div>
<div class="card" id="sourceHealthCard" hidden>
 <h2>音源健康度</h2>
 <p class="note">仅列出近期解析失败的脚本。同一脚本在同一平台 60 秒内连续失败 3 次后，系统会优先尝试其他脚本，最多持续 60 秒。解析成功或重置熔断后立即恢复原顺序。</p>
 <div class="diagTable" id="sourceHealth"></div>
</div>
<div class="card">
 <h2>单曲实测</h2>
 <form id="probeForm"><label>歌曲名或歌手<input id="probeQuery" required maxlength="160" placeholder="搜索并验证第一条匹配结果"></label>
 <div class="tools"><button class="primary" id="probeTrack" type="submit">开始实测</button></div></form>
 <p class="result" role="status" id="probeResult" hidden></p>
</div>
<div class="card">
 <h2>最近 50 条解析日志</h2>
 <p class="note">仅显示当前服务实例的内存记录，最新记录在前。</p>
 <div class="diagTable" id="resolveLogs"></div>
</div>`

export const diagnosticsJs=`
function bindDiagnostics(api,session=()=>0){
 const el=id=>document.getElementById(id)
 const names={cache:'播放地址',memUrlCache:'播放地址',failCache:'失败',memTracks:'曲目',chartsCache:'榜单'}
 const platformNames={__proto__:null,...${JSON.stringify(platforms)}}
 const reasons={timeout:'超时',expired:'已过期',ogg:'Ogg',unavailable:'无法解析',upstream:'音频校验失败','no-match':'未找到歌曲',skipped:'已跳过'}
 const outcome=r=>[r.ok?'成功':'失败',reasons[r.reason]||r.reason,r.mode].filter(Boolean).join(' · ')
 function playback(stats){
  const box=el('playbackStats')
  box.replaceChildren()
  el('playbackCard').hidden=!stats
  if(!stats)return
  el('playbackLimit').textContent=stats.limit
  if(!stats.total){box.textContent='暂无起播请求';return}
  const percent=n=>Math.round(n*1000/stats.total)/10+'%'
  const list=document.createElement('dl')
  for(const [label,value] of [
   ['起播请求',stats.total],['服务成功率',percent(stats.successes)],
   ['平均响应耗时',stats.avgMs+' ms'],['P95 响应耗时',stats.p95Ms+' ms'],
   ['缓存命中率',percent(stats.cacheHits)],['换源成功请求',stats.fallbacks],
   ['重试请求',stats.retries],['302 直连请求',stats.redirects]
  ]){
   const item=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd')
   dt.textContent=label
   dd.textContent=value
   item.append(dt,dd)
   list.append(item)
  }
  box.append(list)
 }
 function table(id,headers,rows,empty){
  const box=el(id)
  box.textContent=rows.length?'':empty
  if(!rows.length)return
  const grid=document.createElement('table')
  for(const values of [headers,...rows]){
   const tr=grid.insertRow()
   for(const value of values){
    const cell=document.createElement(values===headers?'th':'td')
    cell.textContent=value===0?'0':value||'—'
    tr.append(cell)
   }
  }
  box.append(grid)
 }
 const node=el('functionGraphInfo'),result=el('functionGraphResult')
 function renderNode(stats){
  node.hidden=!stats
  if(!stats)result.textContent=''
  el('functionGraphStats').textContent=stats?'请求 '+stats.requests+' · 命中 '+stats.hits+' · 回退 '+stats.fallbacks+
   ' · 冷却剩余 '+Math.ceil(stats.remainingMs/1000)+' 秒':''
 }
 const buttons=['refreshDiagnostics','clearCache','resetCircuit','probeTrack','probeFunctionGraph'].map(el)
 let busy=false
 function lock(active){
  busy=active
  buttons.forEach(button=>button.disabled=active)
 }
 async function run(action){
  const testNode=action==='probeFunctionGraph'
  if(busy||el('tab-diagnostics').hidden||testNode&&node.hidden)return
  lock(true)
  const current=session()
  const status=el('healthStatus')
  status.textContent=testNode?'':action==='probeTrack'?'正在搜索并读取音频片段…':'正在更新…'
  try{
   if(testNode){
    result.textContent='正在测试节点…'
    const r=await api(action)
    if(session()!==current)return
    result.textContent=(r.available?'节点可用':'节点不可用')+' · '+r.ms+' ms'
   }else if(action==='probeTrack'){
    const card=el('probeResult')
    card.hidden=true
    const r=await api(action,{query:el('probeQuery').value})
    if(session()!==current)return
    card.textContent=[r.title,r.artist,r.source,'匹配 '+r.matchedCount+' 首',outcome(r),r.ms+' ms',r.host,r.ext,r.contentType,r.status&&'HTTP '+r.status].filter(Boolean).join(' · ')
    card.hidden=false
   }
   const d=await api(testNode||action==='probeTrack'?'diagnostics':action)
   if(session()!==current)return
   playback(d.playback)
   renderNode(d.functionGraph)
   el('sourceHealthCard').hidden=!Array.isArray(d.health)
   const health=Array.isArray(d.health)?d.health:[]
   table('sourceHealth',['脚本','平台','连续失败','优先级'],health.map(r=>[
    r.name||'未命名脚本',platformNames[r.source]||r.source,r.failures+' 次',
    r.remainingMs>0?'已降低（剩余 '+Math.ceil(r.remainingMs/1000)+' 秒）':'未降低'
   ]),'近期无脚本解析失败记录')
   el('cacheStats').textContent=Object.entries(d.cache).map(([k,v])=>names[k]+' '+(typeof v==='boolean'?(v?'有效':'未缓存'):v)).join('　')
   table('circuitTable',['域名','失败次数','剩余时间'],d.circuit.filter(c=>c.remainingMs>0).map(c=>[c.host,c.fails,Math.ceil(c.remainingMs/1000)+' 秒']),'当前无熔断域名')
   table('resolveLogs',['时间','歌名','平台','结果 / 原因','耗时','主机'],d.logs.map(r=>[new Date(r.at).toLocaleTimeString('zh-CN'),r.title,r.source,outcome(r),r.ms+' ms',r.host]),'暂无解析记录')
   status.textContent=action==='clearCache'?'缓存已清空':action==='resetCircuit'?'熔断已重置':''
  }catch{
   if(session()!==current)return
   if(testNode)result.textContent='节点测试失败，请稍后重试。'
   else status.textContent='诊断请求失败，请检查连接后重试。'
  }finally{if(session()===current)lock(false)}
 }
 el('refreshDiagnostics').onclick=()=>run('diagnostics')
 for(const id of ['clearCache','resetCircuit','probeFunctionGraph'])el(id).onclick=()=>run(id)
 el('probeForm').onsubmit=event=>{event.preventDefault();run('probeTrack')}
 el('tab-diagnostics').addEventListener('showdiagnostics',()=>run('diagnostics'))
 const resetAdmin=el('adminDiagnostics')&&bindAdminDiagnostics(table,reasons)
 return ()=>{lock(false);renderNode(null);resetAdmin?.()}
}
`

export const settingsHeader=`<header>
  <div class="brand">
    <span class="badge" aria-hidden="true">${icon('sources')}</span>
    <div><h1>LX-MusicGate</h1><div class="caption" id="session">服务管理</div></div>
  </div>
  <div class="headerActions">
   <button id="themeToggle" type="button" class="quiet" aria-label="切换主题">${icon('theme')}${icon('light')}</button>
   <button type="button" class="quiet" id="logout" hidden>${icon('logout')}退出</button>
  </div>
</header>
<noscript><p class="card">请启用 JavaScript 来管理音源。</p></noscript>
`

const sections={overview:'仪表盘',users:'用户管理',sources:'音源管理',playlists:'歌单与榜单',tasks:'任务管理',system:'系统设置',audit:'操作日志',diagnostics:'播放诊断'}
export const settingsTabs=`<nav aria-label="管理导航">
 <button type="button" id="menuToggle" aria-controls="settingsMenu" aria-expanded="false">${icon('menu')}<span>管理菜单</span>${icon('arrow')}</button>
 <div id="settingsMenu" role="tablist" aria-orientation="vertical" aria-label="管理设置">${Object.entries(sections).map(([id,label])=>
 `<button type="button" role="tab" id="tab-${id}" aria-controls="${id}" aria-selected="${id==='overview'}" tabindex="${id==='overview'?0:-1}">${icon(id)}<span>${label}</span></button>`
 ).join('')}</div></nav><div class="sectionTitle"><h2 id="viewTitle">仪表盘</h2></div>`

export const settingsNavigation=`
const tabs=Array.from(document.querySelectorAll('[role=tab]'))
const menu=document.getElementById('menuToggle')
const theme=document.getElementById('themeToggle')
const device=matchMedia('(prefers-color-scheme: dark)')
const small=matchMedia('(max-width: 799px)')
function applyTheme(dark){
 document.documentElement.dataset.theme=dark?'dark':'light'
 theme.title=dark?'使用浅色模式':'使用深色模式'
 theme.setAttribute('aria-label',theme.title)
}
function loadTheme(){
 let selected
 try{selected=localStorage.getItem('lx-theme')}catch{}
 applyTheme(selected?selected==='dark':device.matches)
}
theme.onclick=()=>{
 applyTheme(document.documentElement.dataset.theme!=='dark')
 try{localStorage.setItem('lx-theme',document.documentElement.dataset.theme)}catch{}
}
device.addEventListener('change',loadTheme)
loadTheme()
function expandMenu(value){
 menu.setAttribute('aria-expanded',String(value))
 if(value)tabs.find(t=>t.getAttribute('aria-selected')==='true')?.focus()
}
menu.onclick=()=>expandMenu(menu.getAttribute('aria-expanded')!=='true')
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&menu.getAttribute('aria-expanded')==='true'){
  expandMenu(false)
  menu.focus()
 }
})
function configureTabs(admin){
 const el=id=>document.getElementById(id)
 for(const item of tabs)item.hidden=!admin&&!['tab-overview','tab-playlists'].includes(item.id)
 el('tab-overview').querySelector('span').textContent=admin?'仪表盘':'个人中心'
 el('tab-playlists').querySelector('span').textContent=admin?'歌单与榜单':'我的歌单'
 menu.parentNode.classList.toggle('personal',!admin)
 el('sourceOverview').hidden=el('poolCard').hidden=!admin
 if(el('adminDiagnostics'))el('adminDiagnostics').hidden=!admin
 el('guestNote').hidden=admin
 selectTab(el('tab-overview'))
}
function selectTab(tab,keyboard=false){
 if(!tab||tab.hidden)return
 for(const item of tabs){
  const active=item===tab
  item.setAttribute('aria-selected',String(active))
  item.tabIndex=active?0:-1
  document.getElementById(item.getAttribute('aria-controls')).hidden=!active
 }
 menu.querySelector('span').textContent=document.getElementById('viewTitle').textContent=tab.textContent
 if(!keyboard){
  if(small.matches&&menu.getAttribute('aria-expanded')==='true')menu.focus()
  expandMenu(false)
 }
 tab.dispatchEvent(new Event('show'+tab.getAttribute('aria-controls')))
 window.scrollTo(0,0)
}
tabs.forEach(tab=>{
 tab.addEventListener('click',()=>selectTab(tab))
 tab.addEventListener('keydown',event=>{
  const visible=tabs.filter(item=>!item.hidden)
  const index=visible.indexOf(tab)
  const next={ArrowUp:index-1,ArrowDown:index+1,ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:visible.length-1}[event.key]
  if(next===undefined)return
  event.preventDefault()
  const target=visible[(next+visible.length)%visible.length]
  selectTab(target,true)
  target.focus()
 })
})
`
