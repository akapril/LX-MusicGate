const paths={
 overview:'M3 3h7v8H3z M14 3h7v5h-7z M3 15h7v6H3z M14 12h7v9h-7z',
 users:'M16 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M17 4a3.5 3.5 0 0 1 0 7 M18 14q4 1 4 6',
 sources:'M3 10v4 M7.5 6v12 M12 2v20 M16.5 7v10 M21 9v6',
 playlists:'M3 5h12 M3 10h9 M3 15h6 M18 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M18 17V7l4 1',
 tasks:'M20 12a9 9 0 1 1-6-8 M12 7v5l3 2 M17 6l2 2 4-5',
 system:'M3 6h5 M12 6h9 M3 18h9 M16 18h5 M8 4h4v4H8z M12 16h4v4h-4z',
 audit:'M4 3h16v18H4z M8 8h8 M8 12h8 M8 16h5',
 diagnostics:'M2 12h5l3-8 4 16 3-8h5',
 plays:'M7 4l13 8-13 8z',
 theme:'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z',
 light:'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0 M12 2v1 M12 21v1 M2 12h1 M21 12h1 M5 5l1 1 M18 18l1 1 M19 5l-1 1 M6 18l-1 1',
 menu:'M3 5h18 M3 12h18 M3 19h18',
 arrow:'M8 4l8 8-8 8',
 refresh:'M21 4v6h-6 M3 20v-6h6 M4 9a8.5 8.5 0 0 1 16-1l1 2 M20 15a8.5 8.5 0 0 1-16 1l-1-2',
 logout:'M10 4H4v16h6 M10 12h11 M16 7l5 5-5 5',
 backup:'M3 5h18v5H3z M5 10v10h14V10 M10 14h4'
}
export const icon=key=>`<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[key]}"/></svg>`
const metrics=[
 ['plays','今日播放','客户端上报','diagnostics'],
 ['users','启用账号','含主账号','users'],
 ['playlists','个人歌单','全部启用账号','playlists'],
 ['sources','启用音源','已启用 / 总计','sources']
]
const link=(target,title,kind=target)=>`<button type="button" class="dashLink" data-go="${target}">${icon(kind)}${title}${icon('arrow')}</button>`
export const dashboardCard=`<div id="guestNote" hidden>
 <div class="card welcome"><h2>我的音乐</h2><p class="note">在这里管理个人歌单、订阅和备份。每日推荐可在音乐客户端的歌单中查看。</p>
 ${link('playlists','导入歌单')}
 <button class="dashLink" id="openSubscriptions" type="button">${icon('tasks')}我的订阅${icon('arrow')}</button>
 <button class="dashLink" id="openBackup" type="button">${icon('backup')}备份与恢复${icon('arrow')}</button>
 </div>
</div>
<div id="dashboard" hidden>
 <div class="dashBar"><span id="dashStatus" role="status">正在读取服务信息…</span>
 <button type="button" class="quiet" id="refreshDashboard">${icon('refresh')}刷新</button></div>
 <div class="dashMetrics">${metrics.map(([id,title,caption,go])=>`<button type="button" id="metric-${id}" data-go="${go}" class="card metric">
 <span>${title}</span>${icon(id)}<strong>—</strong><small>${caption}</small></button>`).join('')}</div>
 <div class="dashGrid">
 <section class="card hourly">
  <div class="line"><h2>播放分布</h2>
   <select id="playPeriod" aria-label="播放统计时段" hidden>
    <option value="1">今天</option><option value="7">近 7 天</option>
    <option value="30">近 30 天</option><option value="90">近 90 天</option>
   </select>
  </div>
  <div class="line" id="hourReading" aria-live="polite"></div>
  <div id="hourChart"></div>
  <small>按北京时间统计启用账号上报的播放记录，不含正在播放状态。</small>
 </section>
 <section class="card"><div class="line"><h2>服务状态</h2><span id="runtime" class="tag"></span></div>
 <dl id="serviceSnapshot"></dl>
 ${link('diagnostics','查看播放诊断')}
 </section>
 </div>
 <section class="card" id="perfCard" hidden>
  <div class="line"><h2>进程性能</h2>
   <select id="perfMetric" aria-label="性能趋势指标">
    <option value="cpu">CPU 占用</option><option value="rssMiB">常驻内存</option>
    <option value="heapMiB">JS 堆使用量</option><option value="workers">解析线程峰值</option>
    <option value="cacheEntries">地址缓存</option><option value="starts">起播请求</option>
    <option value="cacheHits">缓存命中</option><option value="p95Ms">起播响应 P95</option>
   </select>
  </div>
  <small id="perfWindow"></small>
  <div id="perfStats"></div>
  <div id="perfReading" aria-live="polite"></div>
  <div id="perfChart"></div>
  <small>CPU 按单核计算，可超过 100%。仅统计 Node 进程。起播响应含失败和 302，每个周期按最近 200 次计算 P95。</small>
 </section>
 <section class="card" id="accessCard" hidden>
  <div class="line"><h2>播放器连接</h2><span class="tag" id="tailState"></span></div>
  <div id="accessLinks"></div>
  <small id="accessNote" role="status"></small>
 </section>
 <section class="card"><h2>待处理事项</h2><div id="dashboardIssues"></div></section>
</div>`

export const dashboardJs=`
function bindDashboard(api,currentOrigin=()=>location.origin){
 const el=id=>document.getElementById(id)
 let generation=0,active=false,ready=false
 const status=el('dashStatus'),button=el('refreshDashboard')
 function visit(target){selectTab(el('tab-'+target))}
 for(const b of document.querySelectorAll('[data-go]'))b.onclick=()=>visit(b.dataset.go)
 el('openBackup').onclick=()=>{visit('playlists');el('backupCard').scrollIntoView({block:'start'});el('exportBackup').focus({preventScroll:true})}
 el('openSubscriptions').onclick=()=>{
  visit('playlists')
  if(el('neteasePanel'))el('neteasePanel').open=true
  el('mySubscriptions').open=true
  el('mySubscriptions').scrollIntoView({block:'start'})
 }
 const period=el('playPeriod')
 let chart
 period.onchange=plot
 function plot(){
  if(!chart)return
  const range=Number(period.value)
  const days=range>1&&chart.trend?.days.slice(-range)
  const values=days?days.map(day=>day.plays):chart.hourly
  const graph=el('hourChart'),reading=el('hourReading')
  const peak=Math.max(...values)
  const totals=(plays,users)=>plays.toLocaleString('zh-CN')+' 次播放 · '+users+' 个活跃账号'
  const label=i=>days?days[i].date+' · '+totals(values[i],days[i].active):String(i).padStart(2,'0')+':00  ·  '+values[i]+' 次'
  const summary=days?totals(values.reduce((sum,n)=>sum+n,0),chart.trend.active[range]):
   peak?'高峰时段  '+label(values.indexOf(peak)):'今天还没有播放记录'
  const ticks=days?[0,.25,.5,.75,1].map(f=>days[Math.round((range-1)*f)].date.slice(5)):
   ['00','04','08','12','16','20','24']
  bars(graph,reading,values,peak,label,summary,ticks,(days?'近 '+range+' 天每日':'今日每小时')+'播放次数')
 }
 function bars(graph,reading,values,peak,label,summary,ticks,title){
  graph.replaceChildren()
  reading.textContent=summary
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
  const height=138,width=480
  svg.setAttribute('viewBox','0 0 '+width+' '+height)
  svg.setAttribute('preserveAspectRatio','none')
  svg.setAttribute('aria-label',title+'，左右方向键查看详情')
  svg.setAttribute('tabindex','0')
  const step=width/values.length,barWidth=Math.min(32,step*.72)
  for(const [i,value] of values.entries()){
   const bar=document.createElementNS(svg.namespaceURI,'rect')
   const h=value==null?0:peak&&value?Math.max(4,Math.round(value/peak*(height-5))):3
   for(const [key,n] of Object.entries({x:i*step+(step-barWidth)/2,width:barWidth,y:height-h,height:h,rx:Math.min(3,barWidth/3)}))bar.setAttribute(key,n)
   bar.setAttribute('class',!value?'empty':peak===value?'peak':'played')
   bar.setAttribute('aria-label',label(i))
   svg.append(bar)
  }
  let cursor=values.length-1
  function inspect(index){
   svg.children[cursor].removeAttribute('data-current')
   cursor=Math.max(0,Math.min(values.length-1,index))
   svg.children[cursor].setAttribute('data-current','')
   reading.textContent=label(cursor)
  }
  svg.onpointermove=svg.onclick=event=>{
   const box=svg.getBoundingClientRect()
   inspect(Math.floor((event.clientX-box.left)*values.length/box.width))
  }
  svg.onkeydown=event=>{
   if(event.key==='ArrowRight'||event.key==='ArrowLeft'){
    event.preventDefault()
    inspect(cursor+(event.key==='ArrowRight'?1:-1))
   }
  }
  svg.onblur=svg.onpointerleave=()=>{
   svg.children[cursor].removeAttribute('data-current')
   reading.textContent=summary
  }
  graph.append(svg)
  const scale=document.createElement('div')
  for(const h of ticks){
   const tick=document.createElement('span')
   tick.textContent=h
   scale.append(tick)
  }
  graph.append(scale)
 }
 function renderPerformance(info){
  const metric=el('perfMetric'),graph=el('perfChart'),reading=el('perfReading'),stats=el('perfStats'),windowLabel=el('perfWindow')
  el('perfCard').hidden=!info
  metric.onchange=null
  for(const field of [graph,reading,stats,windowLabel])field.replaceChildren()
  if(!info){metric.value='cpu';return}
  const {intervalSec,samples,peakWorkers,peakRssMiB,uptimeSec}=info
  const last=samples.at(-1)
  metric.hidden=!last
  const time=uptimeSec<60?uptimeSec+' 秒':(uptimeSec>=3600?Math.floor(uptimeSec/3600)+' 小时 ':'')+Math.floor(uptimeSec/60)%60+' 分钟'
  windowLabel.textContent='已运行 '+time+' · 每 '+intervalSec+' 秒采样 · 使用仪表盘刷新按钮更新'
  if(!last){reading.textContent='等待首次采样';return}
  const unit={cpu:'%',rssMiB:' MiB',heapMiB:' MiB',workers:' 个',cacheEntries:' 条',starts:' 次',cacheHits:' 次',p95Ms:' ms'}
  const value=(key,v=last[key])=>v==null?'暂无起播':v+unit[key]
  for(const [title,n] of [
   ['CPU 平均占用',value('cpu')],['常驻内存 RSS',value('rssMiB')],['JS 堆使用量',value('heapMiB')],['启动以来 RSS 峰值',value('rssMiB',peakRssMiB)],
   ['解析线程峰值 · 本期 / 启动以来',last.workers+' / '+peakWorkers],['地址缓存',value('cacheEntries')],['缓存命中 / 起播请求',last.cacheHits+' / '+last.starts],['起播响应 P95',value('p95Ms')]
  ]){
   const item=document.createElement('div'),number=document.createElement('strong')
   item.textContent=title
   number.textContent=n
   item.append(number)
   stats.append(item)
  }
  const clock=new Intl.DateTimeFormat('zh-CN',{timeStyle:'medium',hour12:false})
  const stamps=samples.map(point=>clock.format(point.at))
  metric.onchange=()=>{
   const key=metric.value,title=metric.selectedOptions[0].textContent
   const values=samples.map(point=>point[key])
   const label=i=>stamps[i]+' · '+title+' '+value(key,values[i])
   if(values.every(n=>n==null)){graph.replaceChildren();reading.textContent='此时段暂无起播';return}
   const ticks=samples.length>1?[stamps[0],stamps.at(-1)]:[stamps[0]]
   bars(graph,reading,values,Math.max(...values),label,'最近一期 '+label(samples.length-1),ticks,title)
  }
  metric.onchange()
 }
 function renderAccess(info){
  const list=el('accessLinks'),note=el('accessNote')
  list.replaceChildren()
  el('accessCard').hidden=!info
  el('tailState').textContent=''
  note.textContent=''
  if(!info)return
  const states={online:'Tailscale 在线',offline:'Tailscale 离线',unavailable:'未检测到 Tailscale',container:'Docker',unknown:'无法识别 Tailscale 域名'}
  el('tailState').textContent=states[info.tailscale]||'状态未知'
  const labels={lan:'局域网',serve:'私网 Serve',funnel:'公网 Funnel',current:'当前入口'}
  const rows=info.links.slice()
  const current=new URL(currentOrigin())
  if(!rows.some(row=>row.url===current.origin))rows.push({kind:'current',url:current.origin})
  for(const {kind,url,manual} of rows){
   const row=document.createElement('div'),label=document.createElement('span')
   const field=document.createElement('input'),copy=document.createElement('button')
   label.textContent=labels[kind]+(manual?' · 手动':'')
   field.readOnly=true
   field.value=url
   field.setAttribute('aria-label',labels[kind]+'地址')
   field.onclick=()=>field.select()
   copy.type='button'
   copy.className='quiet'
   copy.textContent='复制'
   copy.setAttribute('aria-label','复制'+labels[kind]+'地址')
   copy.onclick=async()=>{
    try{await navigator.clipboard.writeText(url);copy.textContent='已复制'}
    catch{if(row.isConnected){field.focus();field.select();copy.textContent='请手动复制'}}
   }
   row.append(label,field,copy)
   list.append(row)
  }
  note.textContent='在播放器填写根地址。'+(rows.some(row=>row.kind==='funnel')?'Funnel 地址可从公网访问，请使用强密码。':'')+
   (info.tailscale==='container'?'容器仅显示手动配置和当前地址。':'')+
   (['localhost','127.0.0.1','[::1]'].includes(current.hostname)?'本机地址仅限本机。':'')+'请在目标设备上验证连通性。'
 }
 function render(data){
  renderAccess(data.access)
  renderPerformance(data.performance)
  const {plays,users,playlists,scripts,pool,playback}=data
  for(const [key,value] of Object.entries({plays,users,playlists,sources:scripts.enabled+' / '+scripts.total})){
   el('metric-'+key).querySelector('strong').textContent=value.toLocaleString('zh-CN')
  }
  chart={hourly:data.hourly,trend:data.trend}
  period.hidden=!chart.trend
  if(!chart.trend)period.value='1'
  plot()
  el('runtime').textContent=data.runtime
  const list=el('serviceSnapshot')
  list.replaceChildren()
  const rate=playback.total?+(100*playback.successes/playback.total).toFixed(1)+'%':'暂无样本'
  for(const [key,value] of [['已入库曲目',data.tracks.toLocaleString('zh-CN')+' 首'],['歌单订阅',data.subscriptions+' 个'],['发现底库',pool.count.toLocaleString('zh-CN')+' 首'],['音源覆盖',scripts.platforms+' 个平台'],['本实例起播响应成功率',rate]]){
   const term=document.createElement('dt'),detail=document.createElement('dd')
   term.textContent=key;detail.textContent=value
   list.append(term,detail)
  }
  const issues=el('dashboardIssues')
  issues.replaceChildren()
  function issue(target,text){
   const item=document.createElement('button')
   item.type='button'
   item.className='dashLink'
   item.textContent=text
   item.onclick=()=>visit(target)
   issues.append(item)
  }
  if(data.unavailable)issue('users',data.unavailable+' 个账号的曲库暂时无法读取，统计已跳过')
  if(!scripts.enabled)issue('sources','尚未启用音源脚本，前往配置')
  if(scripts.deferred)issue('diagnostics',scripts.deferred+' 项音源解析已降级，查看诊断')
  if(data.tasksUnavailable)issue('tasks','无法读取定时任务状态，请检查任务管理')
  if(data.taskErrors)issue('tasks',data.taskErrors+' 项任务异常，查看任务')
  if(!issues.childElementCount)issues.textContent='暂无待处理事项'
  status.textContent='更新于 '+new Date(data.updatedAt).toLocaleTimeString('zh-CN',{hour12:false})
  ready=true
 }
 async function refresh(){
  if(!active)return
  const id=++generation
  button.disabled=true
  status.textContent='正在读取服务信息…'
  try{
   const response=await api('dashboard')
   if(id===generation)render(response.dashboard)
  }catch{
   if(id===generation)status.textContent=ready?'刷新失败，保留上次结果':'刷新失败，请重试'
  }finally{if(id===generation)button.disabled=false}
 }
 button.onclick=refresh
 el('tab-overview').addEventListener('showoverview',refresh)
 return (admin=false,available=false)=>{
  generation++
  ready=false
  renderAccess(null)
  renderPerformance(null)
  chart=null
  period.hidden=true
  period.value='1'
  active=admin&&available
  button.disabled=false
  el('dashboard').hidden=!active
  for(const id of ['dashStatus','hourChart','hourReading','serviceSnapshot','runtime','dashboardIssues'])el(id).replaceChildren()
  for(const item of document.querySelectorAll('.metric strong'))item.textContent='—'
 }
}
`
