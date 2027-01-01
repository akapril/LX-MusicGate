import {fillJs} from './fallback-ui.js'
import {systemJs} from './system-ui.js'
import {auditJs} from './audit-ui.js'
import {subscriptionJs} from './subscription-ui.js'
import {likedSyncJs} from './liked-sync-ui.js'
import {platforms as platformNames} from '../shared/lx-platforms.js'
import {settingsNavigation,managementJs,poolJs,diagnosticsJs} from './settings-components.js'
import {backupJs} from './backup-ui.js'
import {dashboardJs} from './dashboard-ui.js'
import {taskJs} from './task-ui.js'
import {scriptControlsJs} from './script-controls.js'
import {sourceActionsJs} from './source-actions.js'

// Keep the client in one nonce-protected script for the local and paired pages.
export const settingsClientJs=String.raw`(function(){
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
 byId('neteaseInput').value=''
 notice('neteaseMessage','')
 byId('probeQuery').value=''
 for(const id of ['playbackStats','sourceHealth','cacheStats','healthStatus','resolveLogs','circuitTable','probeResult','sourceSummary','searchSummary','poolInfo','poolMessage','userMessage'])byId(id).textContent=''
 byId('probeResult').hidden=true
 byId('legacyPanel').open=false
 version++
 resetDiagnostics()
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
 resetDashboard()
 resetSystem()
 resetAudit()
 resetTasks(false)
 backupSession()
 subscriptions.reset()
 resetFill(false)
 resetLikedSync()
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
${dashboardJs}
const resetDashboard=bindDashboard(send,()=>origin||location.origin)
${systemJs}
const resetSystem=bindSystem(send)
${auditJs}
const resetAudit=bindAudit(send)
${taskJs}
const resetTasks=bindTasks(send)
${backupJs}
const backupSession=bindBackup(send)
${subscriptionJs}
const subscriptions=bindSubscriptions(send,'neteaseInput')
${fillJs}
const resetFill=bindFill(send)
${likedSyncJs}
const resetLikedSync=bindLikedSync(send)
${poolJs}
const renderPool=bindPool(send)
${diagnosticsJs}
const resetDiagnostics=bindDiagnostics(send,()=>version)
const scriptEditor=code
const scriptApi=send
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
 byId('lxSetup').hidden=c.mode==='lx'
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
  const isAdmin=response.admin===true||(response.admin===undefined&&u==='lx')
  backupSession(response.permissions?.backup===false?'':u,isAdmin)
  subscriptions.reset(true,response.permissions)
  resetDashboard(isAdmin,response.dashboard)
  resetSystem(isAdmin)
  resetAudit(isAdmin)
  resetFill(response.fallbackFill===true)
  resetTasks(isAdmin)
  configureTabs(isAdmin)
  if(isAdmin){
   renderPool(response.pool)
   showScripts(response.scripts)
   renderProviders(response.scripts,response.config.providers)
   render(response.config)
   publicRedirect.checked=response.publicRedirect===true
   renderLXRedirect(response)
   renderLibrary(response.library)
   renderAdapter(response.adapter)
   renderService(response.service)
   showProfile(response.profile)
  }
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
${sourceActionsJs}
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
byId('configureLX').onclick=()=>{
 byId('lx').checked=true
 refresh()
 byId('url').focus({preventScroll:true})
}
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
})()`
