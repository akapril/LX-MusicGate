import {systemPanel,systemJs} from '../settings/system-ui.js'
import {auditPanel,auditJs} from '../settings/audit-ui.js'
import {subscriptionJs,subscribeButton,subscriptionPanel} from '../settings/subscription-ui.js'
import {likedSyncCard,likedSyncJs} from '../settings/liked-sync-ui.js'
import {playlistBatchesJs,playlistSearchControls,playlistSearchJs} from '../settings/source-actions.js'
import {backupCard,backupJs} from '../settings/backup-ui.js'
import {dashboardCard,dashboardJs} from '../settings/dashboard-ui.js'
import {taskCard,taskJs} from '../settings/task-ui.js'
import {scriptControls,scriptControlsJs} from '../settings/script-controls.js'
import {poolCard,poolJs,userCard,displayCard,managementJs,settingsStyles,settingsHeader,settingsTabs,settingsNavigation,diagnosticsHtml,diagnosticsJs} from '../settings/settings-components.js'

export function cloudSettingsHtml(temporary=false){
 return `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>LX-MusicGate · 设置</title>
<style>${settingsStyles}</style></head><body>
<main class="wrap">
${settingsHeader}
${temporary?'<aside class="card"><strong>FunctionGraph · 临时存储</strong><p>实例回收会清空歌单、额外账号和音源配置。主账号仍可登录。请及时导出备份。</p><small>首次使用可搜索“酷我 茉莉花”试播。导入洛雪音源后按音源设置播放。</small></aside>':''}
<form class="card" id="loginCard">
 <h2>连接 LX-MusicGate</h2>
 <label>用户名<input id="u" type="text" autocomplete="username"></label>
 <label>密码<input id="p" type="password" autocomplete="current-password"></label>
 <button class="primary" id="loginBtn">连接服务</button>
 <pre class="result" role="status" id="loginMsg" hidden></pre>
</form>
<div id="main" hidden>
 ${settingsTabs}
 <section role="tabpanel" id="overview" aria-labelledby="tab-overview" hidden>
  ${dashboardCard}
  <div class="card" id="sourceOverview">
   <h2>服务状态</h2>
   <p id="account"></p>
   <small id="activeScript"></small>
   <small id="chartCount"></small>
  </div>
 </section>
 <section role="tabpanel" id="users" aria-labelledby="tab-users" hidden>
  ${userCard(true)}
 </section>
 <section role="tabpanel" id="sources" aria-labelledby="tab-sources">
  <div class="card" id="sourceCard">
   <h2><label for="script">洛雪音源脚本</label></h2>
   <p class="note">所有用户共享此音源。</p>
   ${scriptControls()}
   <div class="tools">
    <label>播放音质<select id="quality"><option value="auto">自动</option><option value="128k">128k</option><option value="320k">320k</option><option value="flac">FLAC</option><option value="flac24bit">FLAC 24-bit</option></select></label>
    <label>播放方式<select id="streamMode"><option value="redirect">302 直连（推荐）</option><option value="proxy">Worker 流式代理</option></select></label>
   </div>
   <textarea id="script" rows="8" spellcheck="false" placeholder="在此粘贴 LX 自定义源 .js 脚本"></textarea>
   <div class="tools"><button class="primary" id="saveScript">保存脚本</button></div>
   <pre class="result" role="status" id="saveMsg"></pre>
  </div>
 </section>
 <section role="tabpanel" id="playlists" aria-labelledby="tab-playlists" hidden>
  ${displayCard}
  <div class="card">
   <h2><label for="wyInput">公开歌单</label></h2>
   <fieldset id="subscriptionControls" disabled>
   ${playlistSearchControls}
   <div class="tools"><input type="text" id="wyInput" placeholder="粘贴网易云歌单链接 / 歌单 ID"></div>
   <div class="tools"><button class="primary" id="wyBtn">导入歌单</button>${subscribeButton}</div>
   <details class="importTips"><summary>使用提示</summary>
    <p class="note" id="importHint">网易云歌单分批匹配导入，支持订阅；读取 UID 后可一键「订阅所选」。QQ 音乐和酷狗可导入前 100 首。也可直接在播放器搜索 <code>歌单 关键词</code>、<code>QQ歌单 关键词</code>、<code>酷狗歌单 关键词</code> 或 <code>用户歌单 UID</code>，收藏虚拟专辑即可导入。</p>
   </details>
   <div id="neteaseList" hidden></div>
   <pre class="result" role="status" id="wyMsg" hidden></pre>
   </fieldset>
  </div>
  ${subscriptionPanel}
  ${likedSyncCard}
  <div class="card" id="chartCard">
   <h2>公开榜单</h2>
   <div class="tools"><button id="refreshCharts">立即刷新已启用榜单</button></div>
   <pre class="result" role="status" id="chartMsg"></pre>
  </div>
  ${poolCard}
  ${backupCard}
 </section>
 <section role="tabpanel" id="tasks" aria-labelledby="tab-tasks" hidden>
  ${taskCard}
 </section>
 ${systemPanel}
  ${auditPanel}
 <section role="tabpanel" id="diagnostics" aria-labelledby="tab-diagnostics" hidden>
  ${diagnosticsHtml}
  <div class="card" id="probeCard">
  <h2>出口与 WASM 探测</h2>
  <p class="note">检查 Cloudflare 网络出口、平台搜索与 QuickJS WASM 解析。</p>
  <div class="tools"><button class="primary" id="probeBtn">开始探测</button></div>
  <pre class="result" role="status" id="statusMsg"></pre>
  </div>
 </section>
</div>
</main>
<script>
${settingsNavigation}
let auth={u:'',p:''}
const $=id=>document.getElementById(id)
const call=(action,extra={})=>fetch('/api/sources',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...auth,...extra})}).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.message||'请求失败');return d})
${managementJs}
const management=bindManagement(call,true)
${dashboardJs}
const resetDashboard=bindDashboard(call)
${systemJs}
const resetSystem=bindSystem(call)
${auditJs}
const resetAudit=bindAudit(call)
${taskJs}
const resetTasks=bindTasks(call)
${backupJs}
const backupSession=bindBackup(call)
${subscriptionJs}
const subscriptions=bindSubscriptions(call,'wyInput')
${likedSyncJs}
const resetLikedSync=bindLikedSync(call)
${poolJs}
const renderPool=bindPool(call)
${diagnosticsJs}
const resetDiagnostics=bindDiagnostics(call,()=>auth)
$('logout').onclick=()=>{auth={};resetDiagnostics();resetDashboard();resetSystem();resetAudit();resetTasks(false);backupSession();subscriptions.reset();resetLikedSync();location.reload()}
$('loginCard').onsubmit=async event=>{
 event.preventDefault()
 $('loginBtn').disabled=true
 auth={u:$('u').value.trim(),p:$('p').value}
 try{
  const d=await call('read')
  management(d)
  const isAdmin=d.admin===true
  backupSession(d.permissions?.backup===false?'':auth.u,isAdmin)
  subscriptions.reset(true,d.permissions)
  resetDashboard(isAdmin,d.dashboard)
  resetSystem(isAdmin)
  resetAudit(isAdmin)
  resetTasks(isAdmin)
  configureTabs(isAdmin)
  $('chartCard').hidden=!isAdmin
  if(isAdmin){
   renderPool(d.pool)
   $('quality').value=d.config?.quality||'auto'
   $('streamMode').value=d.config?.streamMode||'redirect'
   showScripts(d.scripts)
   $('script').value=d.config?.script||''
   $('account').textContent='当前用户 · '+d.user+'（主账号）'
   $('chartCount').textContent='公开榜单 · '+d.chartCount+' 张'
   $('activeScript').textContent='音源脚本 · '+(d.config?.name||'未配置')
  }
  $('loginCard').hidden=true;$('main').hidden=false
  $('p').value=''
  $('logout').hidden=false
  $('session').textContent='已登录 · '+d.user
  $('session').dataset.on='yes'
 }catch(e){$('loginMsg').hidden=false;$('loginMsg').textContent=e.message}
 finally{$('loginBtn').disabled=false}
}
const scriptEditor=$('script')
const scriptApi=call
${scriptControlsJs}
$('saveScript').onclick=()=>changeScript('saveScript',{script:scriptEditor.value})
async function changeScript(action,fields){
 $('scriptManager').disabled=true
 $('saveMsg').textContent='正在用 QuickJS WASM 识别脚本并写入 D1…'
 try{
  const d=await call(action,{...fields,quality:$('quality').value,streamMode:$('streamMode').value})
  showScripts(d.scripts)
  scriptEditor.value=d.script
  scriptAddress.value=''
  $('activeScript').textContent='音源脚本 · '+(d.profile?.name||'未配置')
  $('saveMsg').textContent=d.message
 }catch(e){$('saveMsg').textContent=e.message}
 finally{$('scriptManager').disabled=false}
}
$('refreshCharts').onclick=async()=>{
 $('chartMsg').textContent='正在刷新已启用榜单…'
 try{
  const d=await call('refreshCharts')
  $('chartMsg').textContent=d.message
  $('chartCount').textContent='公开榜单 · '+d.count+' 张'
 }catch(e){$('chartMsg').textContent=e.message}
}
$('probeBtn').onclick=async()=>{
 $('statusMsg').textContent='正在实测 CF 出口搜索与 QuickJS WASM 解析…'
 try{
  const d=await call('probe')
  const sc=d.searchCounts||{},sh=d.searchHealth||{}
  const hLabel={ok:'',empty:'空',timeout:'超时',restricted:'受限'}
  const pTag=(k,n)=>n+' '+(sc[k]??0)+(hLabel[sh[k]?.status]?'('+hLabel[sh[k].status]+')':'')
  const w=typeof d.wasmInit==='string'?d.wasmInit:d.wasmInit?.ok?'初始化 '+d.wasmInit.ms+' ms（'+(d.wasmInit.sources||[]).join('/')+'）':'失败'
  const fmt=r=>r?(r.ok?'成功':'失败')+' '+r.ms+' ms'+(r.host?' · '+r.host:''):'无'
  $('statusMsg').textContent=['搜索 '+d.searchMs+' ms（'+[pTag('kw','酷我'),pTag('tx','QQ'),pTag('kg','酷狗'),pTag('wy','网易'),pTag('mg','咪咕')].join(' / ')+'）','WASM · '+w,'试解 1 · '+fmt(d.firstResolve),'试解 2 · '+fmt(d.secondResolve)].join('\\n')
 }catch(e){$('statusMsg').textContent=e.message}
}
${playlistBatchesJs}
${playlistSearchJs}
function showPlaylistMessage(message){
 $('wyMsg').hidden=false
 $('wyMsg').textContent=message
}
bindPlaylistSearch(call,importNeteaseByInput,subscriptions.lock,showPlaylistMessage)
$('wyBtn').onclick=()=>importNeteaseByInput($('wyInput').value.trim())
async function importNeteaseByInput(input,source='wy'){
 subscriptions.lock(true)
 showPlaylistMessage(source!=='wy'?'正在导入公开歌单…':'正在读取网易云歌单并匹配曲目…')
 try{
  await importBatches(next=>call('importNetease',{input,next,source}),showPlaylistMessage,()=>true)
 }catch(e){showPlaylistMessage(e.message)}
 finally{subscriptions.lock(false)}
}
</script></body></html>`
}
