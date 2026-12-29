import {platforms} from '../shared/lx-platforms.js'

export const scriptControlsStyles=`
#scriptList article{margin:10px 0;padding:14px;border:1px solid var(--rule);border-radius:12px;overflow-wrap:anywhere}
#scriptList strong{cursor:grab}
#scriptList article[data-drop]{border-color:var(--brand);background:var(--tint)}
#scriptList small{margin-top:5px}
#scriptList .tools{margin:10px 0 0;gap:6px}
#scriptList button{min-height:38px;padding:7px 10px}
#scriptList .line span{font-size:13px;white-space:nowrap;color:var(--brand)}
#scriptList [data-off] .line span{color:var(--muted)}
#scriptList [data-danger],#scriptResults [data-danger]{color:var(--danger)}
#scriptTests{padding-block:4px}
#scriptTests .tools select{flex:1 1 120px;width:auto}
#scriptResults{font-size:14px;overflow-wrap:anywhere}
#scriptResults div{padding:6px 0;border-bottom:1px solid var(--rule)}
#scriptStatus{color:var(--brand);font-size:14px;overflow-wrap:anywhere}
@media(min-width:680px){#scriptList .tools>*{flex:none}}
`

export const scriptControls=(preview=false)=>`
 <p class="note">按顺序尝试已启用脚本，编辑器对应首个启用脚本。可拖动名称排序，或使用上移、下移。</p>
 <fieldset id="scriptManager">
 <div id="scriptList" aria-live="polite"></div>
 <small>解析统计来自当前实例每个脚本最近 100 次实际解析，不含预热和手动检测。</small>
 <details id="scriptTests">
  <summary>按平台和音质检测</summary>
  <p class="note">输入歌曲名，点击单个脚本的「检测」或批量检测。逐项解析匹配的歌曲，仅检查能否取得地址。</p>
  <input id="scriptQuery" type="text" maxlength="120" placeholder="歌曲名或歌手" aria-label="检测用歌曲">
  <div class="tools">
   <select id="scriptPlatform" aria-label="检测平台"></select>
   <select id="scriptQuality" aria-label="检测音质">
    <option value="">首选音质</option><option value="*">全部音质</option>
    <option>128k</option><option>320k</option><option>flac</option><option>flac24bit</option>
   </select>
   <button type="button" id="scriptBatch">批量检测</button>
  </div>
  <div id="scriptResults"></div>
 </details>
 <div class="tools">
  <button type="button" id="appendScript">存为新脚本</button>
  ${preview?'':`<label class="pick">选择 .js 文件<input type="file" id="scriptFile" accept=".js"></label>
  <input type="url" id="scriptAddress" aria-label="新增脚本直链" placeholder="公开 HTTP(S) 直链 · 256 KiB">`}
  <button type="button" id="appendUrl">从 URL 新增</button>
 </div>
 <small>通过 URL 新增可检查更新。仅对可信 HTTPS 来源开启自动更新，更新时保留上一个版本。</small>
 </fieldset>
 <p id="scriptStatus" role="status"></p>
 <button type="button" id="stopScriptTests" hidden>停止检测</button>`

export const scriptControlsJs=`
const scriptAddress=document.getElementById('scriptAddress')||document.getElementById('url')
const showScripts=bindScriptManager(scriptApi)
function bindScriptManager(api){
 const el=id=>document.getElementById(id)
 const list=el('scriptList'),manager=el('scriptManager'),stop=el('stopScriptTests'),status=el('scriptStatus')
 const tests=el('scriptTests'),results=el('scriptResults'),platform=el('scriptPlatform'),quality=el('scriptQuality'),query=el('scriptQuery')
 const platforms=${JSON.stringify(platforms)}
 const sourceName=key=>Object.hasOwn(platforms,key)?platforms[key]:key
 const reasons={timeout:'超时',unavailable:'未取得地址','no-match':'未找到对应歌曲','no-search':'在线搜索未开启',ogg:'不支持的 Ogg 地址',expired:'地址已过期'}
 let generation=0,dragging=null
 function node(tag,text){
  const item=document.createElement(tag)
  item.textContent=text
  return item
 }
 function ready(){
  manager.disabled=false
  stop.hidden=true
 }
 function message(text){
  status.textContent=text
 }
 async function probe(items){
  tests.open=true
  const text=query.value.trim()
  if(!text){message('请填写检测用歌曲。');query.focus();return}
  const jobs=[]
  for(const item of items)for(const key of item.sources){
   if(platform.value&&key!==platform.value)continue
   const options=item.qualities?.[key]||[]
   for(const q of options){
    if(quality.value==='*'||(!quality.value?q===options[0]:quality.value===q))jobs.push({item,key,q})
   }
  }
  results.replaceChildren()
  if(!jobs.length){message('当前脚本不支持所选平台或音质。');return}
  if(jobs.length>20&&!confirm('将依次检测 '+jobs.length+' 项，可能需要较长时间。继续吗？'))return
  const current=++generation
  manager.disabled=true
  stop.hidden=false
  let passed=0
  for(const [index,{item,key,q}] of jobs.entries()){
   message('正在检测 '+(index+1)+'/'+jobs.length)
   let ok=false,reason='请求失败'
   try{
    const {result}=await api('probeScript',{id:item.id,source:key,query:text,probeQuality:q})
    ok=result.ok
    reason=(ok?'成功':reasons[result.reason]||'解析失败')+' · '+result.ms+' ms'
   }catch{}
   if(current!==generation)return
   if(ok)passed++
   const line=node('div',[item.name,sourceName(key),q,reason].join(' · '))
   if(!ok)line.dataset.danger=''
   results.append(line)
  }
  ready()
  message('检测完成，'+passed+'/'+jobs.length+' 项解析成功')
 }
 stop.onclick=()=>{generation++;ready();message('已停止后续检测。')}
 async function update(item){
  const current=++generation
  manager.disabled=true
  message('正在检查脚本更新…')
  const fields={id:item.id,updatedAt:item.updatedAt}
  try{
   const preview=await api('checkScriptUpdate',fields)
   if(current!==generation)return
   if(!preview.changed){message('当前脚本已是最新内容。');return}
   const target=preview.name+' '+(preview.version||'未标注版本')
   const warn=preview.compatible?'':'来源名称或支持范围发生变化，请确认可信。'
   if(!confirm('将「'+item.name+'」更新至 '+target+'？'+warn)){message('已取消更新。');return}
   message('')
   changeScript('applyScriptUpdate',{...fields,digest:preview.digest})
  }catch{if(current===generation)message('检查更新失败，请确认来源可访问且脚本有效。')}
  finally{if(current===generation)ready()}
 }
 el('appendUrl').onclick=()=>{if(!scriptAddress.value.trim())return message('请先填写公开脚本直链。');changeScript('addScript',{url:scriptAddress.value.trim()})}
 el('appendScript').onclick=()=>changeScript('addScript',{script:scriptEditor.value})
 const file=el('scriptFile')
 if(file)file.onchange=async()=>{
  const current=generation,chosen=file.files[0]
  file.value=''
  if(!chosen)return
  if(!chosen.name.toLowerCase().endsWith('.js')||chosen.size>262144)return message('请选择 256 KiB 以内的 .js 文件。')
  try{
   const text=await chosen.text()
   if(current===generation){scriptEditor.value=text;message('脚本已载入编辑器，尚未保存。')}
  }catch{if(current===generation)message('文件读取失败。')}
 }
 function rowFor(item,index,items){
  const row=document.createElement('article')
  const title=document.createElement('div')
  title.className='line'
  const handle=node('strong',[(index+1)+'.',item.name||'未命名',item.version].filter(Boolean).join(' '))
  handle.draggable=true
  handle.ondragstart=e=>{
   dragging=item
   e.dataTransfer.effectAllowed='move'
   e.dataTransfer.setData('text/plain',String(index))
  }
  handle.ondragend=()=>{dragging=null}
  row.ondragover=e=>{
   if(dragging&&dragging!==item&&!manager.matches(':disabled')){e.preventDefault();row.dataset.drop=''}
  }
  row.ondragleave=()=>{delete row.dataset.drop}
  row.ondrop=e=>{
   e.preventDefault()
   delete row.dataset.drop
   if(dragging&&dragging!==item&&!manager.matches(':disabled'))changeScript('moveScript',{id:dragging.id,position:index})
   dragging=null
  }
  title.append(handle,node('span',item.enabled?'已启用':'已停用'))
  if(!item.enabled)row.dataset.off=''
  row.append(title)
  const supported=item.sources.map(s=>[sourceName(s),item.qualities?.[s]?.join(' / ')].filter(Boolean).join(' '))
  row.append(node('small',supported.join(' · ')||'未获取平台声明'))
  const stats=item.stats
  if(stats?.total){
   const failure=stats.lastFailure?' · 最近失败 '+(reasons[stats.lastFailure]||'解析失败'):''
   row.append(node('small','成功率 '+(100*stats.successes/stats.total).toFixed(1)+'% · '+stats.total+' 次 · 平均 '+stats.avgMs+' ms'+failure))
  }else row.append(node('small','暂无实际解析记录'))
  if(item.checkedAt){
   const labels={updated:'已更新',current:'无需更新',failed:'自动更新失败，已保留原版本'}
   row.append(node('small',(labels[item.updateStatus]||'已检查')+' · '+new Date(item.checkedAt).toLocaleString('zh-CN')))
  }
  const tools=document.createElement('div')
  tools.className='tools'
  function button(title,run,disabled=false){
   const btn=node('button',title)
   btn.type='button'
   btn.disabled=disabled
   btn.onclick=run
   tools.append(btn)
   return btn
  }
  const edit=(action,fields)=>changeScript(action,{id:item.id,updatedAt:item.updatedAt,...fields})
  button('检测',()=>probe([item]))
  button(item.enabled?'停用':'启用',()=>edit('toggleScript',{enabled:!item.enabled}))
  button('上移',()=>edit('moveScript',{direction:'up'}),index===0)
  button('下移',()=>edit('moveScript',{direction:'down'}),index===items.length-1)
  if(item.linked)button('检查更新',()=>update(item))
  if(item.canAuto)button(item.autoUpdate?'关闭自动更新':'开启自动更新',()=>{
   if(item.autoUpdate||confirm('只对可信来源开启。每天检查一次，自动安装同名、平台音质不减少的更高数字版本。'))edit('setScriptAutoUpdate',{enabled:!item.autoUpdate})
  })
  if(item.previousVersion)button('回退到 '+item.previousVersion,()=>{
   if(confirm('回退「'+item.name+'」到 '+item.previousVersion+' 并关闭自动更新？'))edit('rollbackScript')
  })
  button('删除',()=>{if(confirm('删除脚本「'+item.name+'」及其备份？'))edit('deleteScript')}).dataset.danger=''
  row.append(tools)
  return row
 }
 return function render(items=[]){
  generation++
  dragging=null
  ready()
  message('')
  results.replaceChildren()
  query.value=''
  tests.open=false
  list.replaceChildren(...items.map(rowFor))
  const names=new Set(items.flatMap(item=>item.sources))
  platform.replaceChildren(new Option('全部平台',''),...[...names].map(k=>new Option(sourceName(k),k)))
  el('scriptBatch').onclick=()=>probe(items)
  tests.hidden=!items.length
 }
}
`
