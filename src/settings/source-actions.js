// These actions run in the settings client closure. Source switches, playlist
// imports and connections take effect independently of the editor's save button.
export const playlistBatchesJs=String.raw`async function importBatches(requestBatch,show,active){
 let next
 do{
  const batch=await requestBatch(next)
  if(!active())return
  show(batch.message)
  next=batch.next
 }while(next)
}`

export const playlistSearchControls=`<form class="linkbox" id="neteaseSearch" role="search">
 <select id="playlistSource" aria-label="歌单平台">
  <option value="wy">网易云</option><option value="tx">QQ 音乐</option><option value="kg">酷狗</option>
 </select>
 <input type="text" id="neteaseQuery" maxlength="100" autocomplete="off" enterkeyhint="search" placeholder="输入歌单关键词" aria-label="搜索公开歌单">
 <button type="submit" id="searchNetease">搜索歌单</button>
</form>`

export const playlistSearchJs=`function bindPlaylistSearch(api,importPlaylist,lock,show){
 const el=id=>document.getElementById(id)
 const box=el('neteaseList'),query=el('neteaseQuery'),source=el('playlistSource')
 source.onchange=()=>{box.replaceChildren();box.hidden=true}
 function button(text,click){
  const btn=document.createElement('button')
  btn.type='button'
  btn.textContent=text
  btn.onclick=click
  return btn
 }
 function renderList(rows,platform,subscribed,isUserList=false){
  const canSub=platform==='wy'&&!el('subscribePlaylist').hidden
  const selectable=rows.filter(pl=>!(canSub&&subscribed.has(String(pl.id))))
  const selected=new Set()
  const controls=new Map()
  let toggleBtn,importBtn,subBtn,tip
  function refresh(){
   const n=selected.size
   if(tip)tip.textContent=selectable.length?'共 '+rows.length+' 张'+(subscribed.size?' · 已选 '+n+' / '+selectable.length+' 张未订阅':' · 已选 '+n+' 张'):'共 '+rows.length+' 张 · 全部已订阅'
   if(toggleBtn){toggleBtn.disabled=!selectable.length;toggleBtn.textContent=n&&n===selectable.length?'取消全选':'全选未订阅'}
   if(importBtn){importBtn.disabled=!n;importBtn.textContent='导入所选 ('+n+')'}
   if(subBtn){subBtn.disabled=!n;subBtn.textContent='订阅所选 ('+n+')'}
  }
  function markSubscribed(id){
   subscribed.add(String(id))
   selected.delete(String(id))
   const item=controls.get(String(id))
   if(!item)return
   item.cb.checked=false
   item.cb.disabled=true
   item.cb.dataset.subscribed='1'
   if(item.sub)item.sub.hidden=true
   if(!item.info.textContent.includes('已订阅'))item.info.textContent=[item.info.textContent,'已订阅'].filter(Boolean).join(' · ')
   const idx=selectable.findIndex(r=>String(r.id)===String(id))
   if(idx>=0)selectable.splice(idx,1)
   refresh()
  }
  if(rows.length){
   const bar=document.createElement('div')
   bar.className='line'
   bar.style.flexWrap='wrap'
   tip=document.createElement('span')
   bar.append(tip)
   toggleBtn=button('全选未订阅',()=>{
    const fill=selected.size<selectable.length
    selected.clear()
    for(const pl of selectable){
     const id=String(pl.id),item=controls.get(id)
     if(item){item.cb.checked=fill;if(fill)selected.add(id)}
    }
    refresh()
   })
   importBtn=button('导入所选 (0)',()=>runAll(rows.filter(r=>selected.has(String(r.id))),false,platform))
   bar.append(toggleBtn,importBtn)
   if(canSub){
    subBtn=button('订阅所选 (0)',()=>runAll(rows.filter(r=>selected.has(String(r.id))),true,platform,markSubscribed))
    bar.append(subBtn)
    if(isUserList&&rows.length>1&&subscriptions.saveOrder){
     const orderBtn=button('应用网易云顺序 ('+rows.length+')',async()=>{
      const account=auth
      orderBtn.disabled=true
      show('正在按网易云顺序保存歌单排列…')
      try{
       const res=await subscriptions.saveOrder(rows.map(pl=>pl.id))
       if(account===auth)show(res.message||'已保存歌单顺序。')
      }catch(e){
       if(account===auth)show(e.publicMessage||(e.name==='Error'&&e.message)||'保存歌单顺序失败，请重试。','err')
      }finally{orderBtn.disabled=false}
     })
     bar.append(orderBtn)
    }
   }
   box.append(bar)
  }
  for(const pl of rows){
   const id=String(pl.id),isSub=canSub&&subscribed.has(id)
   const row=document.createElement('div')
   row.className='line'
   const cb=document.createElement('input')
   cb.type='checkbox'
   cb.disabled=isSub
   cb.dataset.subscribed=isSub?'1':'0'
   cb.style.margin='0 4px 0 0'
   cb.style.flex='none'
   cb.setAttribute('aria-label','选择 '+pl.name)
   cb.onchange=()=>{if(cb.checked)selected.add(id);else selected.delete(id);refresh()}
   const label=document.createElement('span')
   label.textContent=pl.name
   const info=document.createElement('small')
   info.textContent=[pl.creator,pl.trackCount+' 首',pl.playCount!=null&&'播放 '+pl.playCount+' 次',isSub&&'已订阅'].filter(Boolean).join(' · ')
   label.append(info)
   const sub=canSub?button('订阅',async()=>{if(await subscriptions.subscribe(pl.id))markSubscribed(id)}):null
   if(sub&&isSub)sub.hidden=true
   row.append(cb,label,button('导入',()=>importPlaylist(pl.id,platform)))
   if(sub)row.append(sub)
   controls.set(id,{cb,info,sub})
   box.append(row)
  }
  refresh()
 }
 async function runAll(rows,subscribe,platform='wy',onSubscribed){
  if(!rows.length)return
  if(!confirm(subscribe?'确认将所选 '+rows.length+' 张公开歌单一次性加入订阅队列吗？（后台将按批次自动同步）':'确认依次导入所选 '+rows.length+' 张公开歌单吗？可能需要一些时间。'))return
  const account=auth
  const buttons=[...box.querySelectorAll('button,input[type=checkbox]')]
  if(subscribe){
   buttons.forEach(b=>b.disabled=true)
   show('正在批量加入订阅队列…')
   try{
    const done=await subscriptions.subscribeMany(rows.map(pl=>pl.id))
    if(done&&onSubscribed)for(const pl of rows)onSubscribed(pl.id)
    if(account===auth)show(done?'已将所选 '+rows.length+' 张公开歌单提交至「我的订阅」，现在可以刷新或关闭页面。':'批量订阅失败，请查看「我的订阅」提示。',done?'ok':'err')
   }catch(e){
    if(account===auth)show(e.publicMessage||(e.name==='Error'&&e.message)||'批量订阅失败，请稍后重试。','err')
   }finally{
    for(const b of box.querySelectorAll('button'))b.disabled=false
    for(const cb of box.querySelectorAll('input[type=checkbox]')){if(cb.dataset.subscribed!=='1')cb.disabled=false}
   }
   return
  }
  let ok=0,failed=0
  lock(true)
  try{
   for(let i=0;i<rows.length;i++){
    if(account!==auth)return
    const pl=rows[i]
    show('正在导入第 '+(i+1)+' / '+rows.length+' 张：'+pl.name+'…')
    try{
     await importBatches(next=>api('importNeteasePlaylist',{input:pl.id,next,source:platform}),
      message=>show('['+(i+1)+'/'+rows.length+'] '+message),()=>account===auth)
     ok++
    }catch{failed++}
   }
   if(account===auth)show('已完成批量导入：成功 '+ok+' / '+rows.length+' 张'+(failed?'，失败 '+failed+' 张。':'。'),failed?'err':'ok')
  }finally{if(account===auth)lock(false)}
 }
 async function load(search){
  const value=(search?query:el('neteaseInput')).value.trim()
  if(!value){
   show(search?'请输入歌单关键词。':'请先输入网易云用户 UID 或个人主页链接。','err')
   return
  }
  const account=auth,platform=search?source.value:'wy'
  box.replaceChildren()
  box.hidden=true
  show(search?'正在搜索公开歌单…':'正在读取公开歌单列表…')
  lock(true)
  try{
   const subPromise=platform==='wy'&&!el('subscribePlaylist').hidden&&subscriptions.ids?subscriptions.ids().catch(()=>new Set()):Promise.resolve(new Set())
   const [result,subscribed]=await Promise.all([
    search?api('searchNeteasePlaylists',{query:value,source:platform}):api('listNeteasePlaylists',{input:value}),
    subPromise
   ])
   if(account!==auth||search&&source.value!==platform)return
   const users=!search&&Array.isArray(result.users)?result.users:[]
   if(users.length){
    show(result.message||'找到 '+users.length+' 位网易云用户。')
    for(const user of users){
     const row=document.createElement('div')
     row.className='line'
     const label=document.createElement('span')
     label.textContent=user.nickname
     const info=document.createElement('small')
     info.textContent=['UID '+user.id,user.signature].filter(Boolean).join(' · ')
     label.append(info)
     row.append(label,button('查看歌单',()=>{el('neteaseInput').value=user.id;void load(false)}))
     box.append(row)
    }
    box.hidden=false
    return
   }
   const rows=result.playlists
   show(result.message||(rows.length?'找到 '+rows.length+' 张公开歌单。':'未找到相关公开歌单，请换个关键词。'))
   renderList(rows,platform,subscribed,!search)
   box.hidden=!rows.length
  }catch(e){
   if(account===auth)show(e.publicMessage||(e.name==='Error'&&e.message)||'读取歌单失败，请稍后重试。','err')
  }finally{if(account===auth)lock(false)}
 }
 el('neteaseSearch').onsubmit=event=>{
  event.preventDefault()
  return load(true)
 }
 if(el('listNetease'))el('listNetease').onclick=()=>load(false)
}`

export const sourceActionsJs=String.raw`const serviceRoot=byId('serviceRoot'),serviceToken=byId('serviceToken')
function bindAdminDiagnostics(table,reasons){
 const card=byId('adminDiagnostics'),clean=byId('cleanupMissing')
 const buttons=['selfCheck','failureStats','previewMissing','cleanupMissing'].map(byId)
 const lock=value=>buttons.forEach(button=>button.disabled=value)
 const rate=r=>[r.failures+'/'+r.attempts,Math.round(r.failureRate*1000)/10+'%',reasons[r.lastReason]||r.lastReason]
 let preview
 async function run(action){
  if(card.hidden||!auth||byId('tab-diagnostics').hidden)return
  const remove=action==='cleanupMissing',cleanup=remove||action==='previewMissing'
  if(remove&&(!preview||!confirm('确认从 '+preview.playlistsAffected+' 张歌单中移除 '+preview.items.length+' 条失效引用？此操作无法撤销。')))return
  const current=version,status=byId(cleanup?'cleanupStatus':action==='selfCheck'?'protocolResults':'failedPlatforms')
  const fields=cleanup?{dryRun:!remove,preview:remove?preview.preview:undefined}:{}
  lock(true)
  status.textContent=remove?'正在清理…':'正在检查…'
  if(cleanup){
   preview=null
   clean.hidden=true
   byId('missingItems').replaceChildren()
  }
  if(action==='failureStats')byId('failedTracks').replaceChildren()
  try{
   const data=await send(cleanup?'cleanupMissing':action,fields)
   if(current!==version)return
   if(action==='selfCheck'){
    table('protocolResults',['接口','状态','耗时','数量','备注'],data.results.map(r=>[
     r.action,r.ok?(r.status?'通过':'跳过'):'失败',r.ms+' ms',r.count,r.note
    ]),'暂无自检结果')
   }else if(action==='failureStats'){
    const headers=['失败/尝试','失败率','最近原因']
    table('failedPlatforms',['平台',...headers],data.platforms.map(r=>[names[r.source]||r.source,...rate(r)]),'暂无解析记录')
    table('failedTracks',['歌曲 · 歌手','平台',...headers],data.tracks.map(r=>[
     [r.title||r.trackId,r.artist].filter(Boolean).join(' · '),names[r.source]||r.source,...rate(r)
    ]),'暂无失败曲目')
   }else if(remove){
    status.textContent='已从 '+data.playlistsAffected+' 张歌单移除 '+data.removed+' 条失效引用。'
   }else{
    status.textContent=data.items.length?'发现 '+data.items.length+' 条失效引用，涉及 '+data.playlistsAffected+' 张歌单。':'未发现失效条目。'
    if(!data.items.length)return
    table('missingItems',['账号','歌单','序号','曲目 ID'],data.items.map(r=>[r.username,r.name||r.playlistId,r.index+1,r.trackId]))
    if(data.dryRun&&data.preview){
     preview=data
     clean.hidden=false
    }
   }
  }catch(e){if(current===version)status.textContent=errorText(e)}
  finally{if(current===version)lock(false)}
 }
 for(const button of buttons)button.onclick=()=>run(button.id)
 return ()=>{
  preview=null
  card.open=false
  card.hidden=clean.hidden=true
  lock(false)
  for(const box of card.querySelectorAll('.diagTable,#cleanupStatus'))box.replaceChildren()
 }
}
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
let savedStream
function showStreamState(response){
 const mode=['auto','redirect'].includes(response.lxStreamMode)?response.lxStreamMode:'proxy'
 savedStream={lxStream:response.lxStream===true,lxStreamMode:mode}
 lxStream.checked=savedStream.lxStream
 lxStreamMode.value=mode
}
function renderLXRedirect(response={}){
 const available=response.lxRedirectAvailable===true
 byId('lxRedirectPanel').hidden=!available
 lxRedirect.checked=available&&response.lxRedirect===true
 lxMatch.checked=available&&response.lxMatch===true
 notice('lxRedirectMessage','')
 notice('lxMatchMessage','')
 const streamAvailable=response.lxStreamAvailable===true
 byId('lxStreamPanel').hidden=!streamAvailable
 showStreamState(streamAvailable?response:{})
 notice('lxStreamMessage','')
}
async function saveLXStream(){
 if(byId('lxStreamPanel').hidden)return
 const id=version,enabled=lxStream.checked,mode=lxStreamMode.value
 notice('lxStreamMessage','正在保存在线点播设置…')
 busy(true)
 try{
  const result=await send('setLXStream',{enabled,mode})
  if(id!==version)return
  if(result.lxStream!==enabled||result.lxStreamMode!==mode)fail('未能确认在线点播设置，请刷新页面。')
  showStreamState(result)
  notice('lxStreamMessage',lxMessage(result.message,(enabled?'已开启':'已关闭')+'自定义源在线点播。'))
 }catch(e){
  if(id!==version)return
  showStreamState(savedStream)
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
${playlistBatchesJs}
async function importNeteaseByInput(rawInput,source='wy'){
 const id=version
 notice('neteaseMessage',source!=='wy'?'正在导入公开歌单…':'正在读取网易云歌单并匹配可播曲目，可能需要数秒…')
 busy(true)
 try{
  await importBatches(next=>send('importNeteasePlaylist',{input:rawInput,next,source}),
   message=>notice('neteaseMessage',lxMessage(message,'正在导入歌单。'),'ok'),()=>id===version)
 }catch(e){
  if(id===version)notice('neteaseMessage',lxMessage(errorText(e),'导入失败，请确认歌单已设为公开。'),'err')
 }finally{if(id===version)busy(false)}
}
byId('importNetease').onclick=()=>{
 const raw=byId('neteaseInput').value.trim()
 if(!raw){notice('neteaseMessage','请先粘贴网易云歌单链接或歌单 ID。','err');return}
 void importNeteaseByInput(raw)
}
${playlistSearchJs}
bindPlaylistSearch(send,importNeteaseByInput,busy,(message,kind)=>
 notice('neteaseMessage',lxMessage(message,'请稍后重试。'),kind))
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
}`
