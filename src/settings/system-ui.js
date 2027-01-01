import {chartOptions,poolOptions,defaultMaintenance} from '../shared/maintenance.js'
import {defaultRecommendations} from '../shared/recommendations.js'

const toggle=(id,title,help='')=>`<label class="choice"><span>${title}${help?'<small>'+help+'</small>':''}</span>
 <input type="checkbox" role="switch" id="${id}"><span class="switch"></span></label>`
const interval=(id,title,values,label)=>`<label class="line">${title}<select id="${id}">
 ${values.map(n=>'<option value="'+n+'">'+label(n)+'</option>').join('')}
</select></label>`

export const systemPanel=`<section role="tabpanel" id="system" aria-labelledby="tab-system" hidden>
 <div class="card">
  <div class="line"><h2>推荐歌单</h2><button type="button" id="reloadRecommendation" class="quiet">重新读取</button></div>
  <p class="note">对所有账号生效。保存后，客户端刷新歌单即可查看新的推荐。</p>
  <fieldset id="recommendationSettings" disabled>
   ${toggle('dailyEnabled','显示每日推荐和私人漫游')}
   <div class="systemNumbers">
    <label>歌单曲目上限<input type="number" id="dailyLimit" inputmode="numeric" min="1" max="50" required></label>
    <label>每日推荐预留<input type="number" id="dailyPersonal" inputmode="numeric" min="0" max="50" required></label>
   </div>
   <p class="note">每日推荐可选 1–50 首，预留位置优先给收藏、评分或播放过的歌曲。私人漫游每 2 小时更新，沿用曲目上限，最多 30 首。</p>
   ${toggle('dailyPool','加入发现池曲目')}
   ${toggle('dailyCharts','加入已启用的榜单曲目')}
   <div class="tools"><button id="saveRecommendation" type="button" class="primary">保存推荐设置</button>
    <button id="defaultRecommendation" type="button">填入默认值</button></div>
  </fieldset>
  <p id="recommendationStatus" role="status" class="note"></p>
 </div>
 <div class="card">
  <div class="line"><h2>定时维护</h2><button type="button" class="quiet" id="reloadMaintenance">重新读取</button></div>
  <p class="note">更改从下次定时检查起生效。已暂停的任务保持暂停，手动执行不受影响。</p>
  <fieldset id="maintenanceSettings" disabled>
   ${interval('chartMinutes','榜单刷新间隔',chartOptions,n=>n===0?'服务默认':n===30?'30 分钟':n/60+' 小时')}
   ${interval('poolHours','发现池刷新间隔',poolOptions,n=>n+' 小时')}
   ${toggle('subscriptionSync','自动同步歌单订阅','关闭后保留进度，可在任务管理中手动同步。')}
   ${toggle('scriptChecks','自动检查音源更新','仅处理已单独开启自动更新的 HTTPS 音源。')}
   <div class="tools"><button id="saveMaintenance" type="button" class="primary">保存维护设置</button>
    <button id="defaultMaintenance" type="button">填入默认值</button></div>
  </fieldset>
  <p id="maintenanceStatus" role="status" class="note"></p>
 </div>
</section>`

export const systemJs=`
function bindSystem(api){
 const el=id=>document.getElementById(id)
 let generation=0,admin=false
 function section(name,prefix,fields,defaults){
  const group=el(prefix+'Settings'),status=el(prefix+'Status'),reload=el('reload'+name)
  let busy=false,loaded=false
  function fill(settings){
   for(const [key,id] of Object.entries(fields)){
    const input=el(id)
    if(input.type==='checkbox')input.checked=settings[key]
    else input.value=settings[key]
   }
  }
  function read(){
   return Object.fromEntries(Object.entries(fields).map(([key,id])=>{
    const input=el(id)
    return [key,input.type==='checkbox'?input.checked:input.type==='number'?input.valueAsNumber:Number(input.value)]
   }))
  }
  function note(message,error=false){
   status.textContent=message
   status.dataset.kind=error?'error':'ok'
  }
  async function request(save){
   if(!admin||busy||save&&!loaded)return
   const key=generation
   const settings=read()
   if(save&&name==='Recommendation'){
    const {limit,personal}=settings
    if(!Number.isInteger(limit)||limit<1||limit>50)return note('歌单曲目上限应为 1 至 50 的整数。',true)
    if(!Number.isInteger(personal)||personal<0||personal>limit)return note('每日推荐预留数应为整数，不能小于 0 或超过歌单曲目上限。',true)
   }
   group.disabled=reload.disabled=busy=true
   note(save?'正在保存…':'正在读取…')
   try{
    const result=await api((save?'set':'get')+name+'Settings',save?{settings}:{})
    if(generation!==key)return
    if(!result?.ok||!result.settings)throw Error()
    fill(result.settings)
    if(name==='Maintenance')el('tab-playlists').dispatchEvent(new CustomEvent('syncpolicy',{detail:result.settings.subscriptionSync}))
    loaded=true
    note(save?'设置已保存。':'')
   }catch{
    if(generation===key)note(save?'保存失败，请检查设置后重试。':'读取失败，请重新读取。',true)
   }finally{
    if(generation===key){
     busy=reload.disabled=false
     group.disabled=!loaded
    }
   }
  }
  el('save'+name).onclick=()=>request(true)
  el('default'+name).onclick=()=>{fill(defaults);note('已填入默认值，保存后生效。')}
  group.oninput=()=>note('有未保存的更改。')
  reload.onclick=()=>request(false)
  el('tab-system').addEventListener('showsystem',()=>{if(!loaded)request(false)})
  return ()=>{
   loaded=busy=reload.disabled=false
   group.disabled=true
   fill(defaults)
   note('')
  }
 }
 const daily=section('Recommendation','recommendation',{
  enabled:'dailyEnabled',limit:'dailyLimit',personal:'dailyPersonal',includePool:'dailyPool',includeCharts:'dailyCharts'
 },${JSON.stringify(defaultRecommendations)})
 const maintenance=section('Maintenance','maintenance',{
  chartMinutes:'chartMinutes',poolHours:'poolHours',subscriptionSync:'subscriptionSync',scriptChecks:'scriptChecks'
 },${JSON.stringify(defaultMaintenance)})
 return active=>{
  admin=!!active
  generation++
  daily()
  maintenance()
 }
}
`
