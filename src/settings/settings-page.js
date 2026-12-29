import {platforms as platformNames} from '../shared/lx-platforms.js'
import {chartNames} from './display-settings.js'

export const poolCard=`<div class="card">
 <h2>扩展发现底库</h2>
 <p class="note" id="poolInfo"></p>
 <button type="button" id="refreshPool">立即刷新底库</button>
 <p role="status" id="poolMessage"></p>
</div>`
export const poolJs=`
function bindPool(send){
 const button=document.getElementById('refreshPool'),message=document.getElementById('poolMessage')
 function renderPool(pool){
  if(pool)document.getElementById('poolInfo').textContent=pool.count+' 首 · 最近更新 '+(pool.updatedAt?new Date(pool.updatedAt).toLocaleString():'尚未刷新')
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
export const displayCard=`<div class="card" id="displayCard" hidden>
 <h2>显示设置</h2>
 ${toggle('includeChartsInPlaylists','在歌单列表显示排行榜')}
 ${toggle('titleSuffix','显示歌曲来源后缀')}
 <p class="note">仅勾选的榜单会刷新并用于专辑推荐。设置对所有账号生效。</p>
 <div class="chartOptions">${Object.entries(chartNames).map(([id,title])=>toggle(id,title)).join('')}</div>
 <button type="button" class="primary" id="saveDisplay">保存显示设置</button>
 <p role="status" id="displayMessage"></p>
</div>`

export const userCard=cloud=>`<div class="card" id="userCard" hidden>
 <h2>用户管理</h2>
 <div id="userList"></div>
 ${cloud?'<p class="note">云端账号只读。新增或修改额外用户请运行 <code>wrangler secret put USERS_JSON</code>，提交完整账号配置。</p>':`
 <p class="note">用户名限 1–32 位字母、数字、下划线或短横线。主账号由服务配置管理。</p>
 <div class="tools">
  <input id="extraName" aria-label="用户名" placeholder="用户名" maxlength="32" autocomplete="off">
  <input id="extraPass" aria-label="新密码" placeholder="新密码（至少 6 位）" type="password" autocomplete="new-password">
  <button type="button" id="saveUser" class="primary">新增用户</button>
  <button type="button" id="cancelReset" hidden>取消</button>
 </div>`}
 <p role="status" id="userMessage"></p>
</div>`

export const managementJs=`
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
 async function users(action='listUsers',fields={}){
  const current=++generation
  const msg=el('userMessage')
  msg.textContent=''
  try{
   if(action!=='listUsers'){
    await api(action,fields)
    if(current!==generation)return
    reset('')
    msg.textContent='已更新账号'
   }
   const result=await api('listUsers')
   if(current!==generation)return
   el('userList').replaceChildren()
   for(const {username,primary,playlists} of result.users){
    const row=document.createElement('div')
    row.className='tools'
    row.textContent=username+(primary?'（主账号）':'')+' · '+playlists+' 张歌单'
    if(!primary&&!cloud){
     const button=(text,click)=>{
      const b=document.createElement('button')
      b.type='button'
      b.textContent=text
      b.onclick=click
      row.append(b)
     }
     button('重置密码',()=>{reset(username);el('extraPass').focus()})
     button('删除',()=>{
      if(confirm('删除账号 '+username+'？歌单将保留，同名账号可重新访问。'))users('deleteUser',{username})
     })
    }
    el('userList').append(row)
   }
  }catch(e){if(current===generation)msg.textContent=e.publicMessage||'账号操作失败，请重试。'}
 }
 if(!cloud){
  el('cancelReset').onclick=()=>reset('')
  el('saveUser').onclick=()=>{
   const name=el('extraName')
   users(name.readOnly?'resetUserPassword':'addUser',{username:name.value,newPassword:el('extraPass').value})
   el('extraPass').value=''
  }
 }
 el('saveDisplay').onclick=async()=>{
  const display={
   includeChartsInPlaylists:el('includeChartsInPlaylists').checked,
   titleSuffix:el('titleSuffix').checked,
   enabledCharts:charts.filter(id=>el(id).checked)
  }
  const msg=el('displayMessage')
  el('saveDisplay').disabled=true
  try{await api('setDisplaySettings',{display});msg.textContent='设置已保存'}
  catch(e){msg.textContent=e.publicMessage||'保存失败，请重试。'}
  finally{el('saveDisplay').disabled=false}
 }
 return ({admin,display}={})=>{
  generation++
  el('userList').replaceChildren()
  el('userCard').hidden=!display||!admin
  el('displayCard').hidden=!display||!admin
  el('displayMessage').textContent=''
  if(!cloud)reset('')
  if(!display)return
  for(const key of ['includeChartsInPlaylists','titleSuffix'])el(key).checked=display[key]
  for(const id of charts)el(id).checked=display.enabledCharts.includes(id)
  if(admin)users()
 }
}
`

import {scriptControls,scriptControlsJs} from './script-controls.js'
export const diagnosticsHtml=`
<div class="card" id="health">
 <h2>解析缓存与熔断</h2>
 <p class="note" id="cacheStats"></p>
 <div class="tools"><button type="button" id="refreshDiagnostics">刷新诊断</button><button type="button" id="clearCache">清空缓存</button><button type="button" id="resetCircuit">重置熔断</button></div>
 <p role="status" id="healthStatus"></p>
 <div class="diagTable" id="circuitTable"></div>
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
 const reasons={timeout:'超时',expired:'已过期',ogg:'Ogg',unavailable:'无法解析',upstream:'音频校验失败','no-match':'未找到歌曲',skipped:'已跳过'}
 const outcome=r=>[r.ok?'成功':'失败',reasons[r.reason]||r.reason,r.mode].filter(Boolean).join(' · ')
 function table(id,headers,rows,empty){
  const box=el(id)
  box.textContent=rows.length?'':empty
  if(!rows.length)return
  const grid=document.createElement('table')
  for(const values of [headers,...rows]){
   const tr=grid.insertRow()
   for(const value of values){
    const cell=document.createElement(values===headers?'th':'td')
    cell.textContent=value||'—'
    tr.append(cell)
   }
  }
  box.append(grid)
 }
 let busy=false
 async function run(action){
  if(busy)return
  busy=true
  const current=session()
  const status=el('healthStatus')
  const buttons=['refreshDiagnostics','clearCache','resetCircuit','probeTrack'].map(el)
  buttons.forEach(button=>button.disabled=true)
  status.textContent=action==='probeTrack'?'正在搜索并读取音频片段…':'正在更新…'
  try{
   if(action==='probeTrack'){
    const card=el('probeResult')
    card.hidden=true
    const r=await api(action,{query:el('probeQuery').value})
    if(session()!==current)return
    card.textContent=[r.title,r.artist,r.source,'匹配 '+r.matchedCount+' 首',outcome(r),r.ms+' ms',r.host,r.ext,r.contentType,r.status&&'HTTP '+r.status].filter(Boolean).join(' · ')
    card.hidden=false
   }
   const d=await api(action==='probeTrack'?'diagnostics':action)
   if(session()!==current)return
   el('cacheStats').textContent=Object.entries(d.cache).map(([k,v])=>names[k]+' '+(typeof v==='boolean'?(v?'有效':'未缓存'):v)).join('　')
   table('circuitTable',['域名','失败次数','剩余时间'],d.circuit.filter(c=>c.remainingMs>0).map(c=>[c.host,c.fails,Math.ceil(c.remainingMs/1000)+' 秒']),'当前无熔断域名')
   table('resolveLogs',['时间','歌名','平台','结果 / 原因','耗时','主机'],d.logs.map(r=>[new Date(r.at).toLocaleTimeString('zh-CN'),r.title,r.source,outcome(r),r.ms+' ms',r.host]),'暂无解析记录')
   status.textContent=action==='clearCache'?'缓存已清空':action==='resetCircuit'?'熔断已重置':''
  }catch{if(session()===current)status.textContent='诊断请求失败，请检查连接后重试。'}
  finally{busy=false;buttons.forEach(button=>button.disabled=false)}
 }
 el('refreshDiagnostics').onclick=()=>run('diagnostics')
 for(const id of ['clearCache','resetCircuit'])el(id).onclick=()=>run(id)
 el('probeForm').onsubmit=event=>{event.preventDefault();run('probeTrack')}
 el('tab-diagnostics').addEventListener('showdiagnostics',()=>run('diagnostics'))
}
`

export const settingsStyles=`
#diagnostics,#diagnostics .card{min-width:0}
.diagTable{overflow:auto;max-height:55vh;margin-top:16px;font-size:14px;color:var(--muted)}
.diagTable table{width:100%;border-collapse:collapse;text-align:left}
.diagTable th,.diagTable td{padding:10px 8px;border-bottom:1px solid var(--rule);overflow-wrap:anywhere;min-width:6em}
.diagTable th{position:sticky;top:0;background:var(--entry);color:var(--ink)}
.diagTable td:last-child{min-width:10em}
#healthStatus{color:var(--brand);font-size:14px}

:root{color-scheme:light;--paper:#f2f5f4;--panel:#fff;--ink:#182c2d;--muted:#54686c;--rule:#dce6e3;--brand:#006a58;--tint:#e9f6f0;--danger:#a03231;--alert:#fff0ed;--entry:#f7f9f9;--lift:0 3px 16px #18353305;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink);background:var(--paper);font-size:16px;-webkit-text-size-adjust:100%}
*{box-sizing:border-box}
[hidden]{display:none!important}
body,h1,h2,p,fieldset{margin:0}
body{line-height:1.55}
button,input,textarea,select{font:inherit;color:inherit}
button,.pick{appearance:none;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:44px;padding:9px 16px;font-weight:600;background:var(--panel);border:1px solid var(--rule);border-radius:12px;font-size:15px;transition:background .15s,border-color .15s;-webkit-tap-highlight-color:transparent}
button:hover,.pick:hover{background:var(--entry);border-color:var(--brand)}
button:disabled,:disabled .pick{opacity:.55;cursor:wait}
button:active,.pick:active{transform:translateY(1px)}
:focus-visible,.pick:focus-within{outline:3px solid #22ac9a80;outline-offset:3px}
svg{width:19px;height:19px;flex:none}
.wrap{width:min(100% - 32px,820px);margin:auto;padding-top:max(env(safe-area-inset-top),24px);padding-bottom:max(24px,env(safe-area-inset-bottom))}
header,.line,.choice,.option,.actions,.aux,.tools,.linkbox{display:flex;align-items:center;gap:12px}
header,.line,.choice,.aux{justify-content:space-between}
header{padding:8px 0 24px}
.brand{display:flex;align-items:center;gap:13px}
.badge{display:grid;place-items:center;width:47px;height:47px;border-radius:15px;background:linear-gradient(150deg,#108677,#004740);color:#f5fffa;box-shadow:0 4px 10px #00624a17}
.badge svg{width:31px;height:31px}
h1{font-size:25px;letter-spacing:.02em;line-height:1.25}
h2,legend{font-size:17px;font-weight:650;line-height:1.5;letter-spacing:.01em;padding:0}
.caption{margin-top:4px;font-size:13px;letter-spacing:.01em}
.muted,.caption,.note,small{color:var(--muted)}
.note,small{font-size:14px}
small{display:block;margin-top:2px}
.card,.console{background:var(--panel);border:1px solid var(--rule);border-radius:20px;box-shadow:var(--lift);padding:21px 23px;margin-bottom:16px}
#login,#loginCard{max-width:440px;margin:clamp(18px,10svh,100px) auto 0}
#login p.note{margin:6px 0 23px}
#loginUsername{margin-bottom:16px}
#login label,#loginCard label{font-size:14px;display:block;margin-bottom:7px;font-weight:600}
#login button.primary,#loginCard button.primary{width:100%;margin-top:18px}
.inputwrap{position:relative}
.inputwrap input{padding-right:58px}
.inputwrap button{position:absolute;top:1px;right:1px;margin:0}
input[type=password],input[type=text],input[type=url],textarea,select{display:block;min-width:0;background:var(--entry);border:1px solid var(--rule);border-radius:11px;padding:10px 12px;width:100%;line-height:1.5;font-size:16px}
input:focus,textarea:focus{border-color:var(--brand)}
input::placeholder,textarea::placeholder{color:var(--muted);opacity:.92}
.pw input{padding-right:58px}
.primary{color:white;border-color:#006756;background:#006756}
.primary:hover{background:#005244}
.quiet{border:0;background:transparent;padding:8px 12px;color:var(--brand);font-weight:500}
#logout{margin-right:-8px}
#session[data-on]{color:var(--brand);overflow-wrap:anywhere}
#session[data-on]::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;background:#20ad78;margin:0 6px 1px 0}
#status,#loginmsg,#serviceMessage,#adapterMessage,#redirectMessage,#lxRedirectMessage,#lxMatchMessage{border-radius:12px;white-space:pre-line;overflow-wrap:anywhere;padding:11px 13px;font-size:14px;background:var(--tint);color:var(--brand)}
#status[data-kind=err],#loginmsg[data-kind=err],#serviceMessage[data-kind=err],#adapterMessage[data-kind=err],#redirectMessage[data-kind=err],#lxRedirectMessage[data-kind=err],#lxMatchMessage[data-kind=err]{background:var(--alert);color:var(--danger)}
#status{margin-bottom:12px}
#loginmsg{margin-top:14px}
fieldset{border:0;padding:0;min-width:0}
.search-note{padding-top:5px;margin-bottom:10px}
.chartOptions{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));column-gap:20px;margin-bottom:16px}
#userList .tools,#userCard .tools{flex-wrap:wrap;overflow-wrap:anywhere}
#userCard input{flex:1 1 160px;min-width:0}
#extraProviders{display:contents}
.choice{position:relative;min-height:55px;cursor:pointer;padding:8px 0}
.choice + .choice{border-top:1px solid var(--rule)}
.choice:last-child{margin-bottom:-9px}
.source{display:flex;align-items:center;gap:11px;font-weight:550}
.symbol{width:29px;height:29px;display:grid;place-items:center;border-radius:9px;line-height:1;background:#fff2d3;color:#7e5300;font-weight:750;font-size:15px}
.qq{background:#e3f8ea;color:#116c48}
.kg{background:#e1effe;color:#1668a8}
input[type=checkbox],input[type=radio]{position:absolute;opacity:0;width:1px;height:1px;margin:0}
.switch{width:44px;height:26px;background:#b2bdbc;border-radius:16px;border:1px solid transparent;padding:2px;flex:none;transition:background .18s}
.switch:before{content:"";display:block;background:white;border-radius:50%;width:20px;height:20px;box-shadow:0 1px 3px #10212c33;transition:transform .18s}
input:checked + .switch{background:#00816a}
input:checked + .switch:before{transform:translateX(18px)}
input:focus-visible + .switch,.option:has(input:focus-visible){outline:3px solid #22ac9a80;outline-offset:3px}
.option{position:relative;border-radius:13px;border:1px solid var(--rule);padding:13px 14px;cursor:pointer;line-height:1.45;margin-top:10px}
.option:has(input:checked){border-color:var(--brand);background:var(--tint)}
.dot{display:grid;place-items:center;border-radius:50%;border:1.5px solid #8ba09d;width:19px;height:19px;flex:none}
input:checked + .dot{border-color:var(--brand)}
input:checked + .dot:before{content:"";display:block;width:11px;height:11px;border-radius:50%;background:var(--brand)}
strong{font-weight:600}
#redirectChoice,#lxRedirectChoice,#lxMatchChoice{margin-top:12px;border-top:1px solid var(--rule);padding-top:13px}
#legacyPanel{padding:16px 20px}
#legacyPanel>summary{font-size:15px;color:var(--muted)}
#legacyPanel[open]>summary{margin-bottom:12px}
#legacyPanel .card{box-shadow:none;background:var(--entry);padding:16px}
#legacyPanel .modes{margin-bottom:12px}
#lxStreamPanel{margin-bottom:4px}
#custom{border-top:1px solid var(--rule);margin-top:14px;padding-top:14px}
#custom .note{margin-top:6px}
.tools{margin:14px 0 10px;gap:9px;flex-wrap:wrap}
.tools>*{flex:auto;font-size:14px;padding:9px 12px}
.pick{position:relative;overflow:hidden}
.pick input{position:absolute;opacity:0;inset:0;width:100%;height:100%;cursor:pointer}
textarea{resize:vertical;min-height:144px;max-height:55svh;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;line-height:1.52;tab-size:2}
.aux{margin-top:6px;font-size:13px;color:var(--muted)}
.aux button{font-size:14px;min-height:40px;margin-right:-10px}
details{margin-top:4px;font-size:14px}
summary{color:var(--brand);font-weight:550;cursor:pointer;padding:9px 0}
.linkbox{gap:7px;margin:3px 0 7px}
.linkbox button{white-space:nowrap}
#profile{padding:12px 14px;background:var(--tint);border-radius:12px;overflow-wrap:anywhere;margin:12px 0}
#profile strong{color:var(--brand)}
#custom h2{margin-bottom:9px}
#custom .aux{gap:4px;flex-wrap:wrap}
#custom .aux button{margin:0;padding:6px}
#size{margin-right:auto}
#quality{width:auto;max-width:63%;padding-right:7px}
.quality{margin:10px 0 14px}
#webdav{margin-top:14px;border-top:1px solid var(--rule);padding-top:5px}
#webdav summary{font-size:15px}
#libraryForm label,#serviceForm label{display:block;margin-top:10px}
#libraryForm input,#serviceForm input{margin-top:4px}
#libraryStatus{overflow-wrap:anywhere}
#libraryForm .tools,#servicePanel .tools,#adapterPanel .tools{margin-bottom:0}
#servicePanel,#adapterPanel{margin-top:0}
#servicePanel>summary,#adapterPanel>summary{font-size:17px;font-weight:650;line-height:1.5;color:var(--ink);padding:0}
#serviceStatus,#adapterStatus{font-size:14px;font-weight:500;color:var(--brand);display:block;margin-top:5px}
#servicePanel[open]>summary,#adapterPanel[open]>summary{margin-bottom:12px}
#servicePanel[open] #serviceStatus:not([data-on]),#adapterPanel[open] #adapterStatus:not([data-on]){display:none}
#adapterPanel .choice{margin:8px 0;border-block:1px solid var(--rule)}
#adapterPanel .note{margin-top:6px}
#serviceInfo{overflow-wrap:anywhere;color:var(--brand);font-weight:550}
#serviceActive{background:var(--tint);padding:12px 14px;border-radius:12px;margin-bottom:14px}
#serviceActive small{color:var(--ink);margin-top:5px}
#serviceActive .tools{margin-top:8px}
#serviceMessage,#adapterMessage,#redirectMessage,#lxRedirectMessage,#lxMatchMessage,#testLXRedirect{margin-top:12px}
#serviceHelp{margin-top:14px;border-top:1px solid var(--rule);padding-top:4px}
#serviceExample{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;background:var(--entry);padding:12px;border-radius:12px;-webkit-user-select:all;user-select:all}
#copyServiceExample{flex:none}
#status{max-height:23svh;overflow:auto}
.console{position:sticky;bottom:0;padding:15px 20px max(env(safe-area-inset-bottom),15px);box-shadow:0 -6px 23px #20403a0c;z-index:2}
.actions>*{flex:1;white-space:nowrap}
.testlabel{font-size:13px;color:var(--muted);margin-bottom:10px}
#dirty{color:var(--brand);font-weight:600;white-space:nowrap}
footer{font-size:13px;color:var(--muted);text-align:center}
@media(min-width:730px){header{padding-top:25px}.modes{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.option{align-items:flex-start;gap:9px}.dot{margin-top:2px}.option small{margin-top:6px}.choices{display:flex;flex-wrap:wrap;align-items:center;gap:4px 18px}.choice{flex:1 0 145px}.choice + .choice{border:0}.choice:last-child{margin-bottom:0}.search-note{margin-bottom:3px}}
@media(max-width:480px){.wrap{width:calc(100% - 26px)}header{padding:4px 3px 18px}.card,.console{padding:16px;border-radius:17px;margin-bottom:12px}.option{padding:11px;gap:11px}.console{padding-bottom:max(env(safe-area-inset-bottom),14px)}.actions{gap:8px}.actions button{padding:10px 6px}h1{font-size:23px}.testlabel{font-size:12px}.line{gap:5px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--paper:#101c1e;--ink:#e8f3ef;--panel:#19292b;--muted:#acc0c2;--brand:#7adde0;--tint:#153a37;--entry:#112022;--rule:#33494a;--danger:#ffbcb5;--alert:#452528}.primary{background:#007662}.symbol{filter:brightness(.85)}}

[role=tablist]{display:grid;grid-template-columns:1fr 1fr 1.6fr 1fr;padding:4px;background:var(--panel);border:1px solid var(--rule);border-radius:16px;margin-bottom:16px;position:sticky;top:0;z-index:3}
[role=tab]{border:0;background:transparent;color:var(--muted);padding:8px 2px;font-size:clamp(13px,3.7vw,15px)}
[role=tab][aria-selected=true]{color:var(--brand);background:var(--tint)}
[role=tabpanel]{scroll-margin-top:68px;overflow-wrap:anywhere}
[role=tabpanel] h2 + p,.card .tools + pre,#loginCard input{margin-top:8px}
#neteaseStatus{display:block;font-weight:400;color:var(--muted)}
#lxStreamMode{max-width:65%}
.result{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--brand);background:var(--tint);padding:12px;border-radius:12px;font:inherit;font-size:14px}
.result:empty{display:none}
@media(max-width:370px){.brand{gap:7px}.badge{width:36px;height:36px}h1{font-size:19px}.actions button{font-size:13px}}
`
export const settingsHeader=`<header>
  <div class="brand">
    <span class="badge" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M4 14v4m6-8v13m6-18v22m6-15v8m6-6v4"/></svg></span>
    <div><h1>LX-MusicGate</h1><div class="caption" id="session">服务管理</div></div>
  </div>
  <button type="button" class="quiet" id="logout" hidden>退出</button>
</header>
<noscript><p class="card">请启用 JavaScript 来管理音源。</p></noscript>
`
const sections={overview:'概览',sources:'音源',playlists:'歌单与榜单',diagnostics:'诊断'}
export const settingsTabs=`<div role="tablist" aria-label="管理设置">${Object.entries(sections).map(([id,label])=>
 `<button type="button" role="tab" id="tab-${id}" aria-controls="${id}" aria-selected="${id==='sources'}" tabindex="${id==='sources'?0:-1}">${label}</button>`
).join('')}</div>`

export const settingsNavigation=`
const tabs=Array.from(document.querySelectorAll('[role=tab]'))
function selectTab(tab){
 for(const item of tabs){
  const active=item===tab
  item.setAttribute('aria-selected',String(active))
  item.tabIndex=active?0:-1
  document.getElementById(item.getAttribute('aria-controls')).hidden=!active
 }
 if(tab.id==='tab-diagnostics')tab.dispatchEvent(new Event('showdiagnostics'))
 window.scrollTo(0,0)
}
tabs.forEach((tab,index)=>{
 tab.addEventListener('click',()=>selectTab(tab))
 tab.addEventListener('keydown',event=>{
  const next={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:tabs.length-1}[event.key]
  if(next===undefined)return
  event.preventDefault()
  const target=tabs[(next+tabs.length)%tabs.length]
  selectTab(target)
  target.focus()
 })
})
`

// The panel never evaluates user scripts. Configuration and imports go to the server.
export function settingsPage(nonce) {
  if (typeof nonce !== 'string' || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(nonce)) throw Error('Invalid nonce')
  return String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>LX-MusicGate · 设置</title>
<style nonce="${nonce}">
${settingsStyles}</style>
</head>
<body>
<main class="wrap">
${settingsHeader}
<section id="login" class="card" hidden aria-labelledby="signinTitle">
  <h2 id="signinTitle">登录 LX-MusicGate</h2>
  <form id="signin" method="post">
    <fieldset id="credentials">
      <p class="note">使用与音乐客户端相同的账号登录。主账号为 lx。</p>
      <label for="loginUsername">用户名</label>
      <input type="text" id="loginUsername" name="username" required maxlength="32" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" aria-describedby="loginmsg">
      <label for="password">密码</label>
      <div class="inputwrap pw">
        <input type="password" id="password" name="password" required maxlength="1024" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go" aria-describedby="loginmsg">
        <button class="quiet" type="button" id="reveal" aria-label="显示密码" aria-pressed="false">显示</button>
      </div>
    </fieldset>
    <button type="submit" class="primary" id="connect">登录</button>
  </form>
  <p id="loginmsg" role="status" aria-live="polite" hidden></p>
</section>
<section id="panel" hidden aria-label="管理音源">
  ${settingsTabs}
  <section role="tabpanel" id="overview" aria-labelledby="tab-overview" hidden>
    <div class="card">
      <h2>当前音源</h2>
      <p id="sourceSummary"></p>
      <small id="searchSummary"></small>
    </div>
    ${userCard(false)}
  </section>
  <section role="tabpanel" id="playlists" aria-labelledby="tab-playlists" hidden>
    ${displayCard}
    ${poolCard}
    <fieldset id="playlistEditing">
    <details class="card" id="neteasePanel" open>
      <summary>导入网易云公开歌单<span id="neteaseStatus">粘贴歌单链接 / ID 或用户 UID，免登录导入</span></summary>
      <p class="note">仅读取公开歌单，无需账号、密码或 Cookie。导入时自动匹配酷我 / QQ / 酷狗曲目并保存到「我的歌单」，重启服务不丢失。</p>
      <div class="linkbox">
        <input type="text" id="neteaseInput" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="粘贴网易云歌单链接、歌单 ID 或用户 UID" aria-label="网易云歌单链接、歌单 ID 或用户 UID">
      </div>
      <div class="tools">
        <button type="button" class="primary" id="importNetease">导入歌单</button>
        <button type="button" id="listNetease">读取公开歌单</button>
      </div>
      <div id="neteaseList" hidden></div>
      <div id="neteaseMessage" role="status" aria-live="polite" hidden></div>
    </details>
    </fieldset>
  </section>
  <section role="tabpanel" id="diagnostics" aria-labelledby="tab-diagnostics" hidden>
    ${diagnosticsHtml}
  </section>
  <section role="tabpanel" id="sources" aria-labelledby="tab-sources">
  <p class="card note" id="guestNote" hidden>当前账号仅可管理个人歌单，音源与系统设置需主账号 lx 操作。</p>
  <fieldset id="editing">
    <div class="card">
      <section id="lxStreamPanel" aria-label="自定义源在线点播" hidden>
        <label id="lxStreamChoice" class="choice">
          <span><strong>自定义源在线点播</strong><small>搜索与歌单直接调用已保存脚本取链，切换立即保存。</small></span>
          <input type="checkbox" role="switch" id="lxStream" aria-describedby="lxStreamHint"><span class="switch"></span>
        </label>
        <label class="line quality"><strong>播放方式</strong>
          <select id="lxStreamMode">
            <option value="proxy">服务端代理（推荐，兼容 iOS 客户端）</option>
            <option value="redirect">HTTPS 302 直连</option>
          </select>
        </label>
        <p class="note" id="lxStreamHint">自动补充在线封面与 LRC 歌词，支持 Range 拖动进度与失败重试。</p>
        <button type="button" id="testLXStream" aria-describedby="lxStreamHint">测试在线解析</button>
        <div id="lxStreamMessage" role="status" aria-live="polite" hidden></div>
      </section>
      <section id="custom" hidden>
        <h2 id="scriptTitle">洛雪音源脚本</h2>
        ${scriptControls(true)}
        <div class="linkbox">
          <input type="url" inputmode="url" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" id="url" placeholder="粘贴 HTTP(S) 脚本地址" aria-label="粘贴 HTTP(S) 脚本地址" aria-describedby="urlTip" enterkeyhint="go">
          <button type="button" class="primary" id="import">预览</button>
        </div>
        <small id="urlTip">支持公开 HTTP(S) 直链（256 KiB 以内，不跟随重定向）。</small>
        <div id="profile" aria-live="polite" hidden></div>
        <div class="tools">
          <label class="pick"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v4q0 2 2 2h12q2 0 2-2v-4"/></svg>选择 .js 文件<input id="file" type="file" accept=".js,application/javascript,text/javascript"></label>
        </div>
        <textarea id="code" rows="6" aria-labelledby="scriptTitle" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="在此粘贴洛雪音源源码，或从上方导入"></textarea>
        <div class="aux">
          <span id="size">0 / 256 KiB</span>
          <button type="button" class="quiet" id="erase">清空</button>
          <button type="button" class="quiet" id="inspect">识别脚本</button>
        </div>
        <label class="line quality"><strong>播放音质</strong>
          <select id="quality">
            <option value="auto">自动</option>
            <option value="128k">128 kbps</option>
            <option value="320k">320 kbps</option>
            <option value="flac">FLAC</option>
            <option value="flac24bit">FLAC 24-bit</option>
          </select>
        </label>
      </section>
    </div>
    <div class="card">
      <h2 id="scopetitle">搜索范围</h2>
      <p class="note search-note" id="scopenote">开启的平台会收到搜索词。导入脚本不会更改这里的选择。</p>
      <div class="choices" role="group" aria-labelledby="scopetitle" aria-describedby="scopenote">
        ${Object.entries(platformNames).map(([id,name])=>`<label class="choice"><span class="source"><span class="symbol ${id==='tx'?'qq':id}" aria-hidden="true">${id==='tx'?'Q':id==='kg'?'K':name[0]}</span>${name}</span><input type="checkbox" value="${id}" id="${id}" role="switch"><span class="switch"></span></label>`).join('')}
        <div id="extraProviders"></div>
      </div>
    </div>
    <details class="card" id="legacyPanel">
      <summary>旧版与高级选项（模式切换、直连探测、适配器、WebDAV）</summary>
      <div class="card">
        <fieldset>
          <legend>播放来源</legend>
          <div class="modes">
            <label class="option"><input type="radio" name="mode" value="library" id="library"><span class="dot"></span><span><strong>本机曲库优先</strong><small>优先播放服务端的匹配文件</small></span></label>
            <label class="option"><input type="radio" name="mode" value="public" id="public"><span class="dot"></span><span><strong>公版在线优先</strong><small>匹配到公版录音时在线播放，其他曲目使用本机文件</small></span></label>
            <label class="option"><input type="radio" name="mode" value="lx" id="lx"><span class="dot"></span><span><strong>自定义 LX</strong><small>导入洛雪脚本，选择播放音质</small></span></label>
          </div>
        </fieldset>
        <label id="redirectChoice" class="choice">
          <span><strong>公版录音 302 直连</strong><small>切换后立即保存。客户端直接从 Wikimedia 播放已核验的公版录音。</small></span>
          <input type="checkbox" role="switch" id="publicRedirect" aria-describedby="redirectHint"><span class="switch"></span>
        </label>
        <p class="note" id="redirectHint">测试无需开启。在客户端搜索「302」，点《友谊地久天长》〔302 直连〕。下载、POST 请求、本机文件和需登录的曲库保持原方式。</p>
        <div id="redirectMessage" role="status" aria-live="polite" hidden></div>
        <section id="lxRedirectPanel" aria-label="洛雪直连设置" hidden>
          <label id="lxRedirectChoice" class="choice">
            <span><strong>洛雪 302 直连</strong><small>使用已保存的自定义 LX 脚本，仅对已核验的公版录音生效。切换后立即保存。</small></span>
            <input type="checkbox" role="switch" id="lxRedirect" aria-describedby="lxRedirectHint"><span class="switch"></span>
          </label>
          <p class="note" id="lxRedirectHint">只检测原脚本能否取得酷我《友谊地久天长》的 128k 地址。检测会核对文件头，不下载音频，也不使用自动匹配。</p>
          <button type="button" id="testLXRedirect" aria-describedby="lxRedirectHint">检测洛雪直连</button>
          <div id="lxRedirectMessage" role="status" aria-live="polite" hidden></div>
          <label id="lxMatchChoice" class="choice">
            <span><strong>自动匹配可播版本</strong><small>独立于洛雪直连，切换后立即保存。</small></span>
            <input type="checkbox" role="switch" id="lxMatch" aria-describedby="lxMatchHint"><span class="switch"></span>
          </label>
          <p class="note" id="lxMatchHint">洛雪曲目没有可核验的直连地址时，使用相符的已核验公版录音或唯一匹配的本机文件。「仅记录」表示没有可播音频。在客户端直连模式下搜「可播放 友谊地久天长」试播。</p>
          <div id="lxMatchMessage" role="status" aria-live="polite" hidden></div>
        </section>
        <div class="tools">
          <button type="button" id="localExample">本机曲库示例</button>
          <button type="button" id="example">维基取链示例</button>
        </div>
        <details id="webdav">
          <summary>连接自己的 WebDAV 文件库（可选）</summary>
          <p class="note">脚本可读取连接目录里的 JSON 索引。文件库返回的临时 HTTPS 播放地址由服务自动跟随。</p>
          <p id="libraryStatus" class="note" role="status"></p>
          <form id="libraryForm" autocomplete="off">
            <label>HTTPS 根地址<input id="root" type="url" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="https://…/music/"></label>
            <label>账号<input id="username" type="text" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
            <label>密码<input id="libraryPassword" type="password" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>
            <div class="tools">
              <button type="submit" id="connectLibrary">连接文件库</button>
              <button type="button" id="disconnectLibrary" hidden>断开连接</button>
            </div>
          </form>
        </details>
      </div>
      <details class="card" id="adapterPanel">
        <summary>洛雪音源适配器<span id="adapterStatus">未启用 · 将已保存的洛雪曲目接入客户端</span></summary>
        <p>用下方「自定义 LX」的脚本和音质，为已保存的洛雪曲目匹配 本机文件、已连接的 WebDAV 文件或受支持的公版录音。</p>
        <p class="note">适配器通过 v1 接口提供可播放的曲目和音频。启用后在客户端搜索「授权曲库」，无需填写服务地址和令牌。</p>
        <label class="choice">
          <span><strong>脚本解析失败时使用 本机文件</strong><small>仅限能唯一匹配的曲目</small></span>
          <input type="checkbox" role="switch" id="adapterFallback"><span class="switch"></span>
        </label>
        <div class="tools">
          <button type="button" id="testAdapter">测试适配</button>
          <button type="button" class="primary" id="connectAdapter">启用适配器</button>
          <button type="button" id="disconnectAdapter" hidden>断开适配器</button>
        </div>
        <p class="note">测试不会保存。没有匹配到曲目时保留现有适配器。适配器操作不改变原音源设置。</p>
        <div id="adapterMessage" role="status" aria-live="polite" hidden></div>
      </details>
      <details class="card" id="servicePanel">
        <summary>自定义授权音乐服务<span id="serviceStatus">未连接 · 展开添加自己的曲库</span></summary>
        <div id="serviceActive" hidden>
          <p id="serviceInfo"></p>
          <small>在客户端搜索「授权曲库」或「授权 歌名」。</small>
          <div class="tools">
            <button type="button" id="refreshService">刷新曲库</button>
            <button type="button" id="disconnectService">断开连接</button>
          </div>
        </div>
        <p class="note">仅连接自有或已授权的曲库。连接后立即保存并启用，独立于下方播放设置。</p>
        <form id="serviceForm" autocomplete="off" novalidate>
          <label>服务根地址<input id="serviceRoot" type="url" required inputmode="url" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" aria-describedby="serviceRootTip" placeholder="https://music.example.com"></label>
          <small id="serviceRootTip">公开 HTTPS 地址，限 443 端口。无需添加 /v1/tracks，请勿带账号、查询参数或片段。</small>
          <label>Bearer 令牌<input id="serviceToken" type="password" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="仅粘贴令牌，不含 Bearer 前缀"></label>
          <div class="tools">
            <button type="button" id="testService">测试连接</button>
            <button type="submit" class="primary" id="connectService">连接并启用</button>
          </div>
        </form>
        <div id="serviceMessage" role="status" aria-live="polite" hidden></div>
        <details id="serviceHelp">
          <summary>查看接口约定与示例</summary>
          <pre id="serviceExample">两个接口均需请求头
Authorization: Bearer &lt;token&gt;

GET /v1/tracks
{"tracks":[{"id":"demo","title":"示例","artist":"歌手","duration":120,"format":"mp3","size":1920000}]}

GET /v1/tracks/demo/stream
HEAD /v1/tracks/demo/stream
GET 返回授权文件音频流，HEAD 仅返回响应头。
支持 Range 请求，分段响应为 206 Partial Content。</pre>
          <div class="line"><small id="serviceCopyStatus" role="status"></small><button type="button" class="quiet" id="copyServiceExample">复制示例</button></div>
        </details>
      </details>
    </details>
  </fieldset>
  <div class="console" id="saveConsole">
    <div id="status" role="status" aria-live="polite" hidden></div>
    <div class="line testlabel"><span id="testHint">测试不会保存设置</span><span id="dirty"></span></div>
    <div class="actions">
      <button id="test" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M6 4v16l14-8Z"/></svg>测试音源</button>
      <button class="primary" id="save" type="button">保存设置</button>
    </div>
  </div>
  </section>
</section>
</main>
<script nonce="${nonce}">
(function(){
'use strict'
${settingsNavigation}
const byId=id=>document.getElementById(id)
const remote=/^https:\/\/(?:[a-z0-9-]+\.){2}ts\.net:10443$/
const names=Object.assign(Object.create(null),${JSON.stringify(platformNames)})
const platforms=Object.keys(names),modes=['library','public','lx']
const extraProviders=new Map()
function renderProviders(items=[],selected=config().providers){
 const box=byId('extraProviders')
 box.replaceChildren()
 extraProviders.clear()
 for(const id of new Set([...items.flatMap(item=>item.sources),...selected])){
  if(names[id]||!/^[a-z0-9_-]{1,16}$/.test(id)||['constructor','__proto__','prototype'].includes(id))continue
  const row=byId('kw').closest('label').cloneNode(true)
  row.querySelector('.source').textContent=id
  const input=row.querySelector('input')
  input.id='provider-'+id
  input.value=id
  input.checked=selected.includes(id)
  input.onchange=refresh
  box.append(row)
  extraProviders.set(id,input)
 }
}
const login=byId('login'),panel=byId('panel'),logout=byId('logout')
const loginUsername=byId('loginUsername'),pwd=byId('password')
const code=byId('code'),url=byId('url'),size=byId('size')
const injected=typeof window.SETTINGS_BASE==='string'&&!!window.SETTINGS_AUTH
let preset=window.SETTINGS_AUTH
const target=window.SETTINGS_BASE
window.SETTINGS_AUTH=null
if(injected)document.head.querySelector('script')?.remove()
let auth=null,origin='',baseline='',version=0,pending=null
function notice(id,message,kind='ok'){
 const elem=byId(id)
 elem.textContent=message||''
 elem.dataset.kind=kind
 elem.hidden=!message
}
function reveal(show){
 pwd.type=show?'text':'password'
 const btn=byId('reveal')
 btn.textContent=show?'隐藏':'显示'
 btn.setAttribute('aria-label',btn.textContent+'密码')
 btn.setAttribute('aria-pressed',String(show))
}
function busy(active){
 byId('playlistEditing').disabled=byId('editing').disabled=active
 byId('test').disabled=byId('save').disabled=active
 byId('credentials').disabled=injected||active
 byId('connect').disabled=active
 byId('connect').textContent=active?'正在登录…':injected?'重新连接':'登录'
}
function clear(secretMessage){
 selectTab(byId('tab-sources'))
 byId('neteaseInput').value=''
 notice('neteaseList','')
 notice('neteaseMessage','')
 byId('probeQuery').value=''
 for(const id of ['cacheStats','healthStatus','resolveLogs','circuitTable','probeResult'])byId(id).textContent=''
 byId('probeResult').hidden=true
 byId('guestNote').hidden=true
 byId('editing').hidden=byId('saveConsole').hidden=false
 byId('refreshPool').hidden=byId('clearCache').hidden=byId('resetCircuit').hidden=false
 byId('legacyPanel').open=false
 version++
 pending?.abort()
 showScripts()
 renderProviders([],[])
 scriptAddress.value=''
 origin=baseline=code.value=url.value=loginUsername.value=pwd.value=byId('file').value=''
 auth=preset=null
 reveal(false)
 busy(false)
 for(const id of [...platforms,...modes])byId(id).checked=false
 management()
 panel.hidden=logout.hidden=true
 login.hidden=false
 byId('session').removeAttribute('data-on')
 byId('session').textContent='服务管理'
 publicRedirect.checked=false
 notice('redirectMessage','')
 renderLXRedirect()
 byId('adapterPanel').open=false
 notice('adapterMessage','')
 renderAdapter(null)
 byId('servicePanel').open=byId('serviceHelp').open=false
 byId('serviceCopyStatus').textContent=''
 notice('serviceMessage','')
 renderService(null)
 byId('webdav').open=false
 renderLibrary(null)
 showProfile(null)
 byId('custom').hidden=true
 notice('status','')
 notice('loginmsg',secretMessage)
}
function fail(message){const e=new Error();e.publicMessage=message;throw e}
function errorText(e){
 return e.publicMessage||(e.name==='AbortError'?'请求超时，请检查网络后重试。':'无法连接服务，请检查服务地址、网络和浏览器访问权限。')
}
async function request(path,body){
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),30000)
 pending=ctrl
 try{
  const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
   credentials:'omit',cache:'no-store',referrerPolicy:injected?'no-referrer':'same-origin',redirect:'error',signal:ctrl.signal})
  if(res.status===401)fail(injected?'连接凭证已失效，请刷新页面重新连接。':'用户名或密码错误，请重新登录。')
  let v
  try{v=await res.json()}catch{fail('服务未返回有效设置，请稍后重试。')}
  if(!res.ok||(v?.ok!==true&&body.action!=='probeTrack'))fail(typeof v?.message==='string'?v.message.slice(0,300):'操作未完成，请稍后重试。')
  return v
 }finally{
  clearTimeout(timer)
  if(pending===ctrl)pending=null
 }
}
function send(action,fields={}){
 return request(origin+'/api/sources',{action,...fields,...auth})
}
${managementJs}
const management=bindManagement(send)
${poolJs}
const renderPool=bindPool(send)
${diagnosticsJs}
bindDiagnostics(send,()=>version)
const scriptEditor=code
${scriptControlsJs}
function changeScript(action,fields){
 run('正在保存脚本列表…',()=>send(action,fields),response=>{
  showScripts(response.scripts)
  renderProviders(response.scripts)
  scriptAddress.value=''
  code.value=response.config.script
  baseline=JSON.stringify({...JSON.parse(baseline),script:code.value})
  refresh()
  showProfile(response.profile)
  renderLXRedirect(response)
  notice('status',response.message)
 })
}
function config(){
 return {providers:platforms.filter(k=>byId(k).checked).concat([...extraProviders].filter(([,input])=>input.checked).map(([id])=>id)),mode:modes.find(k=>byId(k).checked),script:code.value,quality:byId('quality').value||'auto'}
}
function bytes(script){return new TextEncoder().encode(script).byteLength}
function refresh(){
 const c=config(),n=bytes(c.script)
 byId('custom').hidden=c.mode!=='lx'
 byId('testHint').textContent=c.mode==='lx'?'测试仅检查脚本初始化':'测试不会保存设置'
 size.textContent=(n/1024).toFixed(n?1:0)+' / 256 KiB'
 const state=JSON.stringify(c)===baseline?'已保存':'尚未保存'
 byId('dirty').textContent=state
 const mode=byId(c.mode).closest('label').querySelector('strong').textContent
 byId('sourceSummary').textContent=mode+' · '+state
 byId('searchSummary').textContent='搜索范围 · '+(c.providers.map(id=>names[id]||id).join('、')||'未开启')
 notice('adapterMessage','')
 notice('status','')
}
function render(c){
 if(!modes.includes(c?.mode)||!Array.isArray(c.providers)||typeof c.script!=='string')fail('无法识别当前设置，请重新连接。')
 for(const id of platforms)byId(id).checked=c.providers.includes(id)
 for(const id of modes)byId(id).checked=id===c.mode
 if(code.value!==c.script)showProfile(null)
 code.value=c.script
 const quality=['128k','320k','flac','flac24bit'].includes(c.quality)?c.quality:'auto'
 byId('quality').querySelector('option[value="'+quality+'"]').selected=true
 baseline=JSON.stringify(config())
 refresh()
}
async function signin(u,p){
 const id=++version
 busy(true)
 login.hidden=false
 notice('loginmsg','正在读取服务设置…')
 try{
  const addr=injected?target:''
  if(id!==version)return
  if(injected&&!remote.test(addr))fail('服务地址未通过验证，请检查私网配置。')
  origin=addr
  auth={u,p}
  const response=await send('read')
  if(id!==version)return
  management(response)
  const isAdmin=response.admin!==false
  byId('guestNote').hidden=isAdmin
  byId('editing').hidden=byId('saveConsole').hidden=!isAdmin
  byId('refreshPool').hidden=byId('clearCache').hidden=byId('resetCircuit').hidden=!isAdmin
  renderPool(response.pool)
  showScripts(response.scripts);renderProviders(response.scripts,response.config.providers);render(response.config)
  publicRedirect.checked=response.publicRedirect===true
  renderLXRedirect(response)
  renderLibrary(response.library)
  renderAdapter(response.adapter)
  renderService(response.service)
  showProfile(response.profile)
  pwd.value=''
  reveal(false)
  login.hidden=true
  panel.hidden=logout.hidden=false
  byId('session').textContent='已登录 · '+u
  byId('session').dataset.on='yes'
  notice('loginmsg','')
 }catch(e){
  if(id!==version)return
  auth=null
  notice('loginmsg',errorText(e),'err')
 }finally{if(id===version)busy(false)}
}
async function run(message,fn,done,output='status'){
 const id=version
 notice(output,message)
 busy(true)
 try{
  const result=await fn()
  if(id===version)done(result)
 }catch(e){if(id===version)notice(output,errorText(e),'err')}
 finally{if(id===version)busy(false)}
}
function checkScript(text){
 if(typeof text!=='string'||!text.trim())fail('请先选择 .js 文件、粘贴脚本或填入示例。')
 if(bytes(text)>262144)fail('脚本超过 256 KiB，请缩小文件后重试。')
}
function showProfile(profile){
 const box=byId('profile')
 box.textContent=''
 box.hidden=!profile
 if(!profile)return
 const title=document.createElement('strong')
 title.textContent=[profile.name||'未命名音源',profile.version].filter(Boolean).join(' · ')
 box.append(title)
 for(const [id,list] of Object.entries(profile.sources||{})){
  const line=document.createElement('small')
  line.textContent=(Object.hasOwn(names,id)?names[id]:id)+' · '+(Array.isArray(list)&&list.length?list.join(' / '):'未声明音质')
  box.append(line)
 }
}
const serviceRoot=byId('serviceRoot'),serviceToken=byId('serviceToken')
function validateServiceRoot(root){
 const message='请输入公开 HTTPS 根地址，仅限 443 端口，不含账号、查询参数或片段。'
 https(root,message,true)
 if(/[\s\\?#]/.test(root)||!/^https:\/\/[^/@]+(?:\/|$)/i.test(root))fail(message)
 const address=new URL(root)
 if(/(?:^|\.)(?:localhost|local|internal)\.?$/i.test(address.hostname)||
    /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[::1\]$)/.test(address.hostname))fail(message)
 if(/\/v1\/tracks\/?$/i.test(address.pathname))fail('请移除末尾的 /v1/tracks，只填写服务根地址。')
 return root
}
function renderService(service){
 const active=Boolean(service)
 const root=active?validateServiceRoot(service.root):''
 if(active&&(!Number.isSafeInteger(service.count)||service.count<0))fail('未能读取曲库信息，请刷新页面。')
 const status=byId('serviceStatus')
 status.textContent=active?'已连接 · '+service.count+' 首曲目':'未连接 · 展开添加自己的曲库'
 status.toggleAttribute('data-on',active)
 byId('serviceActive').hidden=!active
 byId('serviceInfo').textContent=root
 byId('connectService').textContent=active?'更新并启用':'连接并启用'
 serviceRoot.value=root
 serviceToken.value=''
}
function serviceText(message,token,fallback){
 if(typeof message!=='string'||!message.trim()||message.length>300||
    (token&&message.includes(token))||(auth?.p&&message.includes(auth.p))||
    /(?:authorization|bearer\s|https?:\/\/|token\s*[:=])/i.test(message))return fallback
 return message
}
const publicRedirect=byId('publicRedirect')
publicRedirect.onchange=async()=>{
 const id=version,enabled=publicRedirect.checked
 busy(true)
 notice('redirectMessage','正在保存直连设置…')
 try{
  const result=await send('setPublicRedirect',{enabled})
  if(id!==version)return
  if(result.publicRedirect!==enabled)fail('未能确认直连设置，请刷新页面。')
  notice('redirectMessage',serviceText(result.message,'',enabled?'已开启公版录音直连。':'已关闭公版录音直连。'))
 }catch(e){
  if(id!==version)return
  publicRedirect.checked=!enabled
  notice('redirectMessage',serviceText(errorText(e),'','未能保存直连设置，请重试。'),'err')
 }finally{if(id===version)busy(false)}
}
const lxRedirect=byId('lxRedirect')
const lxMatch=byId('lxMatch')
const lxStream=byId('lxStream')
const lxStreamMode=byId('lxStreamMode')
function renderLXRedirect(response={}){
 const available=response.lxRedirectAvailable===true
 byId('lxRedirectPanel').hidden=!available
 lxRedirect.checked=available&&response.lxRedirect===true
 lxMatch.checked=available&&response.lxMatch===true
 notice('lxRedirectMessage','')
 notice('lxMatchMessage','')
 const streamAvailable=response.lxStreamAvailable===true
 byId('lxStreamPanel').hidden=!streamAvailable
 lxStream.checked=streamAvailable&&response.lxStream===true
 lxStreamMode.value=response.lxStreamMode==='redirect'?'redirect':'proxy'
 notice('lxStreamMessage','')
}
async function saveLXStream(){
 if(byId('lxStreamPanel').hidden)return
 const id=version,enabled=lxStream.checked,mode=lxStreamMode.value==='redirect'?'redirect':'proxy'
 notice('lxStreamMessage','正在保存在线点播设置…')
 busy(true)
 try{
  const result=await send('setLXStream',{enabled,mode})
  if(id!==version)return
  if(result.lxStream!==enabled)fail('未能确认在线点播设置，请刷新页面。')
  lxStreamMode.value=result.lxStreamMode==='redirect'?'redirect':'proxy'
  notice('lxStreamMessage',lxMessage(result.message,(enabled?'已开启':'已关闭')+'自定义源在线点播。'))
 }catch(e){
  if(id!==version)return
  lxStream.checked=!enabled
  notice('lxStreamMessage',lxMessage(errorText(e),'未能保存在线点播设置，请重试。'),'err')
 }finally{if(id===version)busy(false)}
}
lxStream.onchange=saveLXStream
lxStreamMode.onchange=saveLXStream
byId('testLXStream').onclick=async()=>{
 if(byId('lxStreamPanel').hidden)return
 const id=version
 notice('lxStreamMessage','正在测试当前脚本的在线解析…')
 busy(true)
 try{
  const result=await send('testLXStream')
  if(id!==version)return
  notice('lxStreamMessage',lxMessage(result.message,result.ready?'解析成功。':'未取得可播音频地址。'),result.ready?'ok':'err')
 }catch(e){
  if(id===version)notice('lxStreamMessage',lxMessage(errorText(e),'测试失败，请检查网络与脚本状态。'),'err')
 }finally{if(id===version)busy(false)}
}
async function importNeteaseByInput(rawInput){
 const id=version
 notice('neteaseMessage','正在读取网易云歌单并匹配可播曲目，可能需要数秒…')
 busy(true)
 try{
  const result=await send('importNeteasePlaylist',{input:rawInput})
  if(id!==version)return
  notice('neteaseMessage',lxMessage(result.message,'导入完成。'),'ok')
 }catch(e){
  if(id===version)notice('neteaseMessage',lxMessage(errorText(e),'导入失败，请确认歌单已设为公开。'),'err')
 }finally{if(id===version)busy(false)}
}
byId('importNetease').onclick=()=>{
 const raw=byId('neteaseInput').value.trim()
 if(!raw){notice('neteaseMessage','请先粘贴网易云歌单链接或歌单 ID。','err');return}
 void importNeteaseByInput(raw)
}
byId('listNetease').onclick=async()=>{
 const raw=byId('neteaseInput').value.trim()
 if(!raw){notice('neteaseMessage','请先输入网易云用户 UID 或个人主页链接。','err');return}
 const id=version
 notice('neteaseMessage','正在读取公开歌单列表…')
 const box=byId('neteaseList')
 box.textContent='';box.hidden=true
 busy(true)
 try{
  const result=await send('listNeteasePlaylists',{input:raw})
  if(id!==version)return
  notice('neteaseMessage',lxMessage(result.message,'已读取公开歌单。'))
  if(Array.isArray(result.playlists)&&result.playlists.length){
   for(const pl of result.playlists){
    const row=document.createElement('div')
    row.className='line'
    const label=document.createElement('span')
    label.textContent=pl.name+'（'+pl.trackCount+' 首）'
    const btn=document.createElement('button')
    btn.type='button'
    btn.textContent='导入'
    btn.onclick=()=>importNeteaseByInput(pl.id)
    row.append(label,btn)
    box.append(row)
   }
   box.hidden=false
  }
 }catch(e){
  if(id===version)notice('neteaseMessage',lxMessage(errorText(e),'读取失败，请确认 UID 正确且有公开歌单。'),'err')
 }finally{if(id===version)busy(false)}
}
function lxMessage(message,fallback){
 if(typeof message!=='string'||/(?:api[_-]?key|password|secret|cookie|signature|[?&]sign)\s*[:=]|[a-zA-Z0-9_-]{32,}/i.test(message))return fallback
 if([code.value,byId('libraryPassword').value].some(value=>value&&message.includes(value)))return fallback
 return serviceText(message,serviceToken.value.trim(),fallback)
}
async function saveLXSwitch(control,action,label){
 if(byId('lxRedirectPanel').hidden)return
 const id=version,enabled=control.checked,box=control.id+'Message'
 notice(box,'正在保存'+label+'设置…')
 busy(true)
 try{
  const result=await send(action,{enabled})
  if(id!==version)return
  if(result[control.id]!==enabled)fail('未能确认'+label+'设置，请刷新页面。')
  notice(box,lxMessage(result.message,(enabled?'已开启':'已关闭')+label+'。'))
 }catch(e){
  if(id!==version)return
  control.checked=!enabled
  notice(box,lxMessage(errorText(e),'未能保存'+label+'设置，请重试。'),'err')
 }finally{if(id===version)busy(false)}
}
lxRedirect.onchange=()=>saveLXSwitch(lxRedirect,'setLXRedirect','洛雪直连')
lxMatch.onchange=()=>saveLXSwitch(lxMatch,'setLXMatch','自动匹配')
byId('testLXRedirect').onclick=async()=>{
 if(byId('lxRedirectPanel').hidden)return
 const id=version
 notice('lxRedirectMessage','正在检测洛雪播放地址…')
 busy(true)
 try{
  const result=await send('testLXRedirect')
  if(id!==version)return
  if(typeof result.ready!=='boolean')fail('无法确认检测结果，请重试。')
  const fallback=result.ready?'已核验录音地址。':'未获得已核验的直连地址。'
  notice('lxRedirectMessage',lxMessage(result.message,fallback),result.ready?'ok':'err')
 }catch(e){
  if(id===version)notice('lxRedirectMessage',lxMessage(errorText(e),'未能检测洛雪直连，请重试。'),'err')
 }finally{if(id===version)busy(false)}
}
function renderAdapter(adapter){
 const active=Boolean(adapter)
 if(active&&(!Number.isSafeInteger(adapter.count)||adapter.count<0))fail('无法确认适配器状态，请刷新页面。')
 const status=byId('adapterStatus')
 status.textContent=active?'已启用 · '+adapter.count+' 首曲目':'未启用 · 将已保存的洛雪曲目接入客户端'
 status.toggleAttribute('data-on',active)
 byId('adapterFallback').checked=adapter?.fallback===true
 byId('connectAdapter').textContent=active?'更新适配器':'启用适配器'
 byId('disconnectAdapter').hidden=!active
}
async function adapterAction(action){
 const disconnect=action==='disconnectAdapter'
 if(disconnect&&!window.confirm('确定断开洛雪音源适配器？原歌单和音源设置将保留。'))return
 const id=version
 const labels={
  testAdapter:['正在测试适配…','测试完成，未保存设置。','测试失败，请检查脚本和曲库。'],
  connectAdapter:['正在匹配已保存的曲目…','适配完成，请在客户端搜索「授权曲库」。','适配失败，请检查脚本和曲库。'],
  disconnectAdapter:['正在断开适配器…','已断开适配器。','断开失败，请稍后重试。']
 }
 const [progress,success,failure]=labels[action]
 const display=(message,other)=>serviceText(message,code.value,other)
 notice('adapterMessage',progress)
 busy(true)
 try{
  let fields={}
  if(!disconnect){
   if(!code.value.trim())fail('请先在下方「自定义 LX」中导入或粘贴洛雪音源脚本。')
   checkScript(code.value)
   fields={script:code.value,quality:byId('quality').value||'auto',fallback:byId('adapterFallback').checked}
  }
  let result=await send(action,fields)
  while(id===version&&result.pending){
   if(typeof result.pending!=='string'||result.pending.length>256)fail('无法确认适配进度，请刷新页面。')
   notice('adapterMessage',display(result.message,progress))
   await new Promise(resolve=>setTimeout(resolve,1000))
   if(id!==version)return
   result=await send('adapterProgress',{pending:result.pending})
  }
  if(id!==version)return
  if(action!=='testAdapter'){
   if(disconnect?result.adapter!==null:!result.adapter)fail('无法确认适配器状态，请刷新页面。')
   renderAdapter(result.adapter)
  }
  notice('adapterMessage',display(result.message,success))
 }catch(e){
  if(id===version)notice('adapterMessage',display(errorText(e),failure),'err')
 }finally{if(id===version)busy(false)}
}
for(const action of ['testAdapter','connectAdapter','disconnectAdapter'])byId(action).onclick=()=>adapterAction(action)
byId('adapterFallback').onchange=()=>notice('adapterMessage','')
async function serviceAction(action){
 if(action==='disconnectService'&&!window.confirm('确定断开授权音乐服务？客户端将无法继续从此服务搜索或播放。'))return
 const id=version
 const submitting=action==='testService'||action==='connectService'
 const token=submitting?serviceToken.value.trim():''
 const labels={
  testService:['正在测试连接…','测试通过，点击连接后启用。','测试失败，请检查服务地址和令牌。'],
  connectService:['正在连接授权曲库…','已连接并启用授权曲库。','连接失败，请检查服务地址和令牌。'],
  refreshService:['正在刷新曲库…','已刷新授权曲库。','刷新失败，请稍后重试。'],
  disconnectService:['正在断开服务…','已断开授权音乐服务。','断开失败，请稍后重试。']
 }
 const [progress,success,failure]=labels[action]
 notice('serviceMessage',progress)
 busy(true)
 try{
  let fields={}
  if(submitting){
   const root=validateServiceRoot(serviceRoot.value.trim())
   if(token.length>4096||!/^[A-Za-z0-9._~+/-]+=*$/.test(token))fail('请只粘贴令牌本体，去掉前缀和空格。最多 4096 个字符。')
   fields={service:{root,token}}
  }
  const response=await send(action,fields)
  if(id!==version)return
  if(action!=='testService'){
   if(action==='disconnectService'?response.service!==null:!response.service?.root)fail('服务状态未确认，请刷新页面。')
   renderService(response.service)
  }
  notice('serviceMessage',serviceText(response.message,token,success))
 }catch(e){
  if(id!==version)return
  const message=serviceText(errorText(e),token,failure)
  notice('serviceMessage',message,'err')
 }finally{if(id===version)busy(false)}
}
byId('serviceForm').onsubmit=e=>{e.preventDefault();return serviceAction('connectService')}
for(const action of ['testService','refreshService','disconnectService'])byId(action).onclick=()=>serviceAction(action)
serviceRoot.oninput=()=>{serviceToken.value='';notice('serviceMessage','')}
serviceToken.oninput=()=>notice('serviceMessage','')
byId('servicePanel').ontoggle=()=>{if(!byId('servicePanel').open)serviceToken.value=''}
byId('copyServiceExample').onclick=async()=>{
 const id=version
 let message='已复制接口示例'
 try{await navigator.clipboard.writeText(byId('serviceExample').textContent)}
 catch{message='请长按或选中上方示例复制。'}
 if(id===version)byId('serviceCopyStatus').textContent=message
}
function renderLibrary(library){
 const root=library?.root||''
 byId('libraryStatus').textContent=root?'已连接 · '+root:'尚未连接 WebDAV'
 byId('disconnectLibrary').hidden=!root
 byId('connectLibrary').textContent=root?'更新连接':'连接文件库'
 byId('root').value=root
 byId('username').value=byId('libraryPassword').value=''
}
function fill(text,profile){
 checkScript(text)
 if(code.value.trim()&&code.value!==text&&!window.confirm('替换编辑框中的脚本？保存后才会生效。')){notice('status','');return false}
 code.value=text
 url.value=''
 showProfile(profile)
 refresh()
 notice('status','脚本已填入，保存后生效。')
 return true
}
function inspect(){
 checkScript(code.value)
 return send('inspect',{script:code.value})
}
function inspected(response){
 showProfile(response.profile)
 notice('status',response.message||'已识别脚本。保存后生效。')
}
function useScript(text){
 if(fill(text))return inspect()
}
const localExample=[
 '/* @name 本机曲库 */',
 'lx.on(lx.EVENT_NAMES.request, ({action,info}) => {',
 '  if (action !== "musicUrl" || !info.musicInfo.localId) throw Error("未匹配本机曲目")',
 '  const id = encodeURIComponent(info.musicInfo.localId)',
 '  return new Promise((resolve,reject) => {',
 '    lx.request("https://library.invalid/tracks/" + id, {method:"GET"}, (err,resp) => {',
 '      if (err || !resp?.body?.url) reject(Error("曲目不可用"))',
 '      else resolve(resp.body.url)',
 '    })',
 '  })',
 '})',
 'const sources = {}',
 'for (const source of ["kw","tx","kg"]) {',
 '  sources[source] = {name:"本机曲库",type:"music",actions:["musicUrl"],qualitys:["128k","320k","flac","flac24bit"]}',
 '}',
 'lx.send(lx.EVENT_NAMES.inited, {status:true,sources})'
].join('\n')
const example=[
 '/* @name 公版录音和本机曲库 */',
 'const { EVENT_NAMES } = lx',
 'lx.on(EVENT_NAMES.request, async ({action, info}) => {',
 '  if (action !== "musicUrl") throw Error("不支持此操作")',
 '  const song = info.musicInfo',
 '  if (/^Auld Lang Syne$/i.test(song.name) && /^Frank C[.] Stanley$/i.test(song.singer) && Math.abs(song.duration - 140) <= 3) {',
 '    return new Promise((resolve,reject) => {',
 '      const endpoint = "https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&prop=imageinfo&iiprop=url&titles=File:Auld_Lang_Syne.ogg"',
 '      lx.request(endpoint, {method:"GET"}, (err,resp) => {',
 '        const url = resp?.body?.query?.pages?.[0]?.imageinfo?.[0]?.url',
 '        if (err || !url) reject(Error("获取公版播放链接失败"))',
 '        else resolve(url)',
 '      })',
 '    })',
 '  }',
 '  if (song.localId) return "https://library.invalid/audio/" + encodeURIComponent(song.localId)',
 '  throw Error("没有匹配的音频")',
 '})',
 'const sources = {}',
 'for (const source of ["kw", "tx", "kg"]) {',
 '  sources[source] = {name:"公版与本机",type:"music",actions:["musicUrl"],qualitys:["128k"]}',
 '}',
 'lx.send(EVENT_NAMES.inited, {status:true, sources})'
].join('\n')
byId('signin').addEventListener('submit',e=>{
 e.preventDefault()
 if(injected){location.reload();return}
 const username=loginUsername.value.trim()
 if(!username){notice('loginmsg','请输入用户名。','err');loginUsername.focus();return}
 if(pwd.value)signin(username,pwd.value)
})
byId('reveal').onclick=()=>reveal(pwd.type==='password')
logout.onclick=()=>clear(injected?'已退出设置。浏览器可能保留登录状态，共用设备请关闭浏览器。':'已退出设置。')
window.addEventListener('pagehide',()=>clear('请重新连接。'))
for(const id of [...platforms,...modes])byId(id).onchange=refresh
byId('quality').onchange=refresh
code.oninput=()=>{showProfile(null);refresh()}
byId('inspect').onclick=()=>run('正在识别脚本…',inspect,inspected)
for(const [id,text] of [['example',example],['localExample',localExample]]){
 byId(id).onclick=()=>run('正在识别示例…',()=>useScript(text),response=>{if(response)inspected(response)})
}
byId('erase').onclick=()=>{
 if(code.value&&!window.confirm('清空编辑框中的脚本？'))return
 code.value=''
 showProfile(null)
 refresh()
}
byId('file').onchange=e=>{
 const f=e.target.files[0]
 e.target.value=''
 if(!f)return
 const session=version
 run('正在读取文件…',async()=>{
  if(!/\.js$/i.test(f.name))fail('请选择扩展名为 .js 的脚本文件。')
  if(f.size>262144)fail('脚本超过 256 KiB，请选择较小的文件。')
  let text
  try{text=await f.text()}catch{fail('文件读取失败，请重新选择。')}
  if(session===version)return useScript(text)
 },response=>{if(response)inspected(response)})
}
function https(value,message,standardPort=false){
 let u
 try{u=new URL(value)}catch{fail(message)}
 if(!/^https:\/\//i.test(value)||u.protocol!=='https:'||u.username||u.password||u.hash||(standardPort&&u.port))fail(message)
 return value
}
url.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();byId('import').click()}}
byId('import').onclick=()=>run('正在导入脚本…',()=>{
 const address=url.value.trim()
 if(!/^https?:[/][/]/i.test(address))fail('请输入公开的 HTTP(S) 脚本直链。')
 return send('import',{url:address})
},response=>fill(response.script,response.profile))
byId('libraryForm').onsubmit=e=>{
 e.preventDefault()
 run('正在连接 WebDAV 文件库…',()=>{
  const root=https(byId('root').value.trim(),'请输入有效的 HTTPS 根地址，账号和密码请分开填写。')
  const username=byId('username').value.trim(),password=byId('libraryPassword').value
  if(!username||!password)fail('请输入文件库账号和密码。')
  byId('libraryPassword').value=''
  return send('connectLibrary',{library:{root,username,password}})
 },response=>{
  renderLibrary(response.library)
  notice('status',response.message||'已连接 WebDAV 文件库。')
 })
}
byId('disconnectLibrary').onclick=()=>run('正在断开连接…',()=>send('disconnectLibrary'),response=>{
 renderLibrary(response.library)
 notice('status',response.message||'已断开 WebDAV 文件库。')
})
for(const button of ['test','save']){
 const action=button
 const output='status'
 const saving=action==='save'
 byId(button).onclick=()=>run(saving?'正在保存…':'正在测试音源…',()=>{
  const c=config()
  if(c.mode==='lx'||c.script)checkScript(c.script)
  return send(action,{config:c})
 },response=>{
  if(saving){showScripts(response.scripts);renderProviders(response.scripts,response.config.providers);render(response.config);renderLXRedirect(response)}
  if(response.profile)showProfile(response.profile)
  notice(output,response.message||(saving?'设置已保存，立即生效。':'测试通过。测试不会保存设置。'))
 },output)
}
if(injected){
 byId('signinTitle').textContent='连接 LX-MusicGate'
 byId('credentials').hidden=true
 const {u,p}=preset
 preset=null
 if(typeof u==='string'&&u&&typeof p==='string'&&p)signin(u,p)
 else clear('登录信息无效，请重新连接。')
}else login.hidden=false
})()
</script>
</body>
</html>`
}

