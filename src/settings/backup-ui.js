export const backupCard=`<div class="card" id="backupCard" hidden>
 <h2>备份与恢复</h2>
 <p class="note">备份当前账号的曲目信息、歌单、播放记录、收藏、书签和播放队列。<span id="backupAdminNote" hidden>主账号备份还包含全局显示设置、音质和播放方式。</span>不含音乐文件、密码、密钥或脚本。</p>
 <fieldset id="backupControls" disabled>
  <div class="tools">
   <button type="button" id="exportBackup">导出 JSON 备份</button>
   <label class="pick">选择备份并预览<input id="backupFile" type="file" accept=".json,application/json" aria-describedby="backupHint"></label>
  </div>
  <small id="backupHint">仅限原账号恢复，请选择不超过 3.75 MiB 的 JSON 文件。</small>
  <div id="backupPreview" hidden>
   <strong>恢复预览</strong>
   <small id="backupInfo"></small>
   <dl id="backupCounts"></dl>
   <p class="note">恢复时仅补充缺少的记录，保留当前账号已有的数据。</p>
   <label class="choice" id="backupSettings" hidden>
    <span><strong>同时覆盖全局设置</strong><small>显示设置、音质和播放方式将对所有账号生效。</small></span>
    <input id="restoreSettings" type="checkbox" role="switch"><span class="switch"></span>
   </label>
   <div class="tools">
    <button type="button" class="primary" id="restoreBackup">确认恢复</button>
    <button type="button" id="cancelBackup">取消</button>
   </div>
  </div>
 </fieldset>
 <p id="backupMessage" class="result" role="status" aria-live="polite"></p>
</div>`

export const backupJs=`
function bindBackup(api){
 const el=id=>document.getElementById(id)
 const controls=el('backupControls'),file=el('backupFile'),message=el('backupMessage')
 const preview=el('backupPreview'),settings=el('backupSettings'),replace=el('restoreSettings')
 const labels={tracks:'曲目',playlists:'歌单',stats:'播放记录',stars:'收藏',marks:'书签',queue:'播放队列'}
 const limit=3932160
 let username='',admin=false,version=0,selected=null
 function notice(text,error=false){
  message.textContent=text
  message.dataset.kind=error?'err':'ok'
 }
 function reset(){
  selected=null
  file.value=''
  preview.hidden=settings.hidden=true
  replace.checked=false
  el('backupInfo').textContent=''
  el('backupCounts').replaceChildren()
  notice('')
 }
 async function run(label,fn){
  if(!username||controls.disabled)return
  const id=version
  controls.disabled=true
  notice(label)
  try{await fn(()=>id===version)}
  catch(e){
   if(id===version)notice(e.publicMessage||(e.name==='Error'&&e.message)||'操作未完成，请检查文件与网络后重试。',true)
  }finally{if(id===version)controls.disabled=false}
 }
 function validate(backup){
  if(backup?.format!=='lx-music-gate'||backup.version!==1)throw Error('备份格式或版本不受支持。')
  if(backup.username!==username)throw Error('账号不匹配，请使用导出备份的原账号登录。')
 }
 el('exportBackup').onclick=()=>run('正在准备备份…',async current=>{
  const data=await api('exportBackup')
  if(!current())return
  validate(data.backup)
  const blob=new Blob([JSON.stringify(data.backup)],{type:'application/json'})
  if(blob.size>limit)throw Error('备份超过 3.75 MiB，无法导出。')
  const link=document.createElement('a')
  link.href=URL.createObjectURL(blob)
  link.download='lx-music-gate-'+new Date().toISOString().slice(0,10)+'.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
  notice('已开始下载，请妥善保管备份。')
 })
 file.onchange=()=>{
  const input=file.files[0]
  reset()
  if(!input)return
  run('正在检查备份…',async current=>{
   if(input.size>limit)throw Error('备份文件不能超过 3.75 MiB。')
   const text=await input.text()
   if(!current())return
   let backup
   try{backup=JSON.parse(text)}catch{throw Error('无法读取 JSON，请检查备份文件。')}
   validate(backup)
   const result=await api('previewBackup',{backup})
   if(!current())return
   const {counts,hasSettings}=result
   if(!result.ok||!Object.keys(labels).every(key=>Number.isSafeInteger(counts?.[key])&&counts[key]>=0)){
    throw Error('无法预览备份，请重新选择文件。')
   }
   for(const [key,label] of Object.entries(labels)){
    const cell=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd')
    dt.textContent=label
    dd.textContent=counts[key]
    cell.append(dt,dd)
    el('backupCounts').append(cell)
   }
   const date=new Date(backup.createdAt)
   el('backupInfo').textContent='账号 '+username+(Number.isFinite(date.getTime())?' · '+date.toLocaleString():'')
   settings.hidden=!(admin&&hasSettings===true)
   selected=backup
   preview.hidden=false
   notice('请核对备份内容后确认恢复。')
  })
 }
 el('cancelBackup').onclick=reset
 el('restoreBackup').onclick=()=>run('正在恢复…',async current=>{
  if(!selected||selected.username!==username)throw Error('请重新选择备份文件。')
  const restoreSettings=admin&&!settings.hidden&&replace.checked
  const result=await api('restoreBackup',{backup:selected,confirm:true,restoreSettings})
  if(!current())return
  if(!result.ok)throw Error(result.message||'恢复未完成。')
  reset()
  notice((result.message||'恢复完成。')+' 请刷新页面查看。')
 })
 // Invalidate late file reads and responses whenever the signed-in account changes.
 return (user='',isAdmin=false)=>{
  version++
  username=user
  admin=isAdmin
  reset()
  el('backupCard').hidden=controls.disabled=!user
  el('backupAdminNote').hidden=!admin
 }
}
`
