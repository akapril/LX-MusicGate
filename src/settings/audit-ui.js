import {operationNames,auditLimit} from '../shared/admin-audit.js'

export const auditPanel=`<section role="tabpanel" id="audit" aria-labelledby="tab-audit" hidden>
 <div class="card">
  <div class="line"><h2>最近的管理操作</h2><button id="reloadAudit" type="button" class="quiet">刷新</button></div>
  <p class="note">保留最近 ${auditLimit} 条记录，时间按当前设备所在时区显示。</p>
  <div class="line">
   <select id="auditFilter" aria-label="操作结果"><option value="all">全部结果</option><option value="failed">仅失败</option><option value="success">仅成功</option></select>
   <small id="auditStatus" role="status"></small>
  </div>
  <div id="auditRows"></div>
  <button id="moreAudit" class="quiet" type="button" hidden>显示更多</button>
 </div>
</section>`

export const auditJs=`
function bindAudit(api){
 const el=id=>document.getElementById(id)
 const list=el('auditRows'),filter=el('auditFilter'),button=el('reloadAudit'),more=el('moreAudit'),status=el('auditStatus')
 const names=${JSON.stringify(operationNames)}
 let admin=false,version=0,entries=[],limit=20
 function draw(){
  const rows=entries.filter(row=>filter.value==='all'||row.success===(filter.value==='success'))
  list.replaceChildren()
  status.textContent=rows.length?rows.length+' 条记录':'暂无匹配的记录'
  more.hidden=limit>=rows.length
  for(const {at,actor,action,success,target} of rows.slice(0,limit)){
   const row=document.createElement('article')
   const info=document.createElement('div'),label=document.createElement('strong'),details=document.createElement('small')
   const tag=document.createElement('span')
   const task=action.endsWith('Task')
   const object=task?(target==='charts'?'榜单':target==='pool'?'发现池':''):target
   label.textContent=(names[action]||'管理操作')+(object?' · '+object:'')
   details.textContent=actor+'  ·  '+new Date(at).toLocaleString('zh-CN',{hour12:false})
   info.append(label,details)
   tag.textContent=success?'成功':'失败'
   tag.className=success?'tag':'tag failed'
   row.append(info,tag)
   list.append(row)
  }
 }
 async function load(){
  if(!admin||button.disabled)return
  const current=version
  button.disabled=true
  status.textContent='正在读取…'
  try{
   const data=await api('listAudit')
   if(current!==version)return
   entries=data.entries
   limit=20
   draw()
  }catch{if(current===version)status.textContent='读取失败，请刷新重试'}
  finally{if(current===version)button.disabled=false}
 }
 filter.onchange=()=>{limit=20;draw()}
 more.onclick=()=>{limit+=20;draw()}
 button.onclick=load
 el('tab-audit').addEventListener('showaudit',load)
 return active=>{
  version++
  admin=!!active
  entries=[]
  list.replaceChildren()
  status.textContent=''
  button.disabled=false
  filter.value='all'
  more.hidden=true
 }
}
`
