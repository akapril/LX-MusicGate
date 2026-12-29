export const scriptControls=(preview=false)=>`
 <p class="note">按顺序尝试已启用的脚本。下方编辑器显示首个启用脚本，保存会更新它。列表操作立即生效。</p>
 <div id="scriptList" aria-live="polite"></div>
 <div class="tools">
  <button type="button" id="appendScript">将编辑器内容新增为脚本</button>
  ${preview?'':`<input type="url" id="scriptAddress" aria-label="新增脚本直链" placeholder="公开 HTTP(S) 直链 · 256 KiB">`}
  <button type="button" id="appendUrl">从 URL 新增</button>
 </div>`

export const scriptControlsJs=`
function showScripts(items=[]){
 const list=document.getElementById('scriptList')
 list.replaceChildren()
 items.forEach((item,index)=>{
  const row=document.createElement('div')
  row.className='tools'
  const label=document.createElement('strong')
  label.textContent=[(index+1)+'.',item.name||'未命名',item.version,item.sources.join(' / '),item.enabled?'已启用':'已停用'].filter(Boolean).join(' ')
  row.append(label)
  function button(title,action,fields,disabled=false){
   const el=document.createElement('button')
   el.type='button'
   el.textContent=title
   el.disabled=disabled
   el.onclick=()=>{
    if(action==='deleteScript'&&!confirm('删除脚本「'+(item.name||'未命名')+'」？'))return
    changeScript(action,{id:item.id,...fields})
   }
   row.append(el)
  }
  button(item.enabled?'停用':'启用','toggleScript',{enabled:!item.enabled})
  button('上移','moveScript',{direction:'up'},index===0)
  button('下移','moveScript',{direction:'down'},index===items.length-1)
  button('删除','deleteScript',{})
  list.append(row)
 })
}
const scriptAddress=document.getElementById('scriptAddress')||document.getElementById('url')
document.getElementById('appendUrl').onclick=()=>changeScript('addScript',{url:scriptAddress.value.trim()})
document.getElementById('appendScript').onclick=()=>changeScript('addScript',{script:scriptEditor.value})
`
