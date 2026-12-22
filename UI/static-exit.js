'use strict'

const exitNative=(action,payload={})=>native('staticExit',action,payload)
const exitLibrary=()=>db.staticExit||{subscriptions:[],exits:[],connection:{chinaDirect:true}}
const emptyExitStatus={state:'disconnected',coreReady:null,chromeLanguage:'off'}
let exitStatus=emptyExitStatus,exitWorking='',exitRefreshing=false,exitPoll,exitDraft,exitHost,exitStatusPending,appliedExitDraft
const exitBusy=()=>!!exitWorking||exitRefreshing
const exitWorkLabels={
 refresh:'正在更新订阅…',refreshUsage:'正在刷新套餐用量…',connect:'正在连接…',
 verify:'正在检测出口…',disconnect:'正在断开连接…'
}
let exitFilter='all',exitQuery='',exitSort='expiry',exitSortDescending=false
const exitLatencies=new Map()
let exitMenuAnchor,exitLatencyJob,exitSelectionProbe
const exitMeasuredAt=new Map()
const exitLatencyFreshMS=600000
const exitUpgradeAttempts=new Set()
const exitSubscriptionVersion=2
let exitUpgradeWarning='',exitPrewarmKey='',exitPrewarmAt=0

function monitorStaticExit(){
 if(!db.staticExit?.subscriptions?.length&&!db.staticExit?.pending)return
 exitDraft??=exitDefaultDraft()
 cleanExitDraft(exitLibrary())
 refreshExitStatus()
}

async function upgradeExitSource(source){
 if(!source.url||source.formatVersion>=exitSubscriptionVersion||exitUpgradeAttempts.has(source.id))return source
 exitUpgradeAttempts.add(source.id)
 try{
  // Older imports discarded relay TLS options. Only the original provider
  // can supply them again. Keep the old selection if it has disappeared.
  const patch=await exitNative('subscription',{url:source.url})
  if(exitWorking||exitSource()!==source){exitUpgradeAttempts.delete(source.id);return source}
  if(exitDraft.relay&&!patch.nodes.some(item=>item.name===exitDraft.relay))throw Error()
  const updated={...updateExitUsage(source,patch.usage),text:patch.text,nodes:patch.nodes,
   name:source.name,updated:new Date().toISOString(),formatVersion:exitSubscriptionVersion}
  const saved=await writeStaticExit(data=>({...data,subscriptions:data.subscriptions.map(item=>item.id===source.id?updated:item)}))
  if(!saved)throw Error()
  exitLatencies.delete(source.id)
  exitMeasuredAt.delete(source.id)
  exitUpgradeWarning=''
  drawStaticExit()
  return updated
 }catch{
  exitUpgradeWarning=source.id
  return source
 }
}
// The Mac app always starts the system tunnel, including for legacy snapshots.
const exitSystemMode=draft=>typeof window!=='undefined'&&!window.worknookDesktop||!!draft.system
function exitDraftFrom(saved){
 const {scopeChosen,...draft}=saved
 return {...draft,system:exitSystemMode(draft),useStatic:draft.useStatic??!!draft.exit}
}
const exitDefaultDraft=()=>exitDraftFrom(exitLibrary().connection)
const exitSource=()=>exitLibrary().subscriptions.find(row=>row.id===exitDraft.subscription)
const exitProfile=()=>exitLibrary().exits.find(row=>row.id===exitDraft.exit)
const exitConfigurationKey=draft=>JSON.stringify([draft.subscription||'',draft.relay||'',draft.exit||'',!!draft.useStatic,!!draft.chinaDirect,(draft.bypass||'').trim(),!!draft.system,(draft.apps||[]).slice().sort()])

function cleanExitDraft(library){
 const source=library.subscriptions.find(row=>row.id===exitDraft.subscription)
 if(!source)exitDraft.subscription=''
 if(!source?.nodes.some(node=>node.name===exitDraft.relay))exitDraft.relay=''
 if(exitDraft.exit&&!library.exits.some(row=>row.id===exitDraft.exit)){
  exitDraft.exit=''
  exitDraft.useStatic=false
 }
}

function mountStaticExit(host){
 clearTimeout(exitPoll)
 exitHost=host
 if(!window.worknookDesktop&&Date.now()-exitPrewarmAt>=75000)exitPrewarmKey=''
 exitDraft??=exitDefaultDraft()
 cleanExitDraft(exitLibrary())
 drawStaticExit()
 refreshExitStatus()
}

async function refreshExitStatus(settingsOnly=false,manual=false,latencySignal=false){
 clearTimeout(exitPoll)
 const host=exitHost
 if(exitWorking||!exitDraft)return
 if(manual){
  exitRefreshing=true
  paintExitStatus()
 }
 if(exitStatusPending)return
 const pending=settingsOnly?exitNative('status'):readExitStatus(latencySignal)
 exitStatusPending=pending
 paintExitSettings()
 try{
  const status=await pending
  if(!exitWorking)exitStatus=status
 }catch(e){
  if(host===exitHost&&!exitWorking){
   exitStatus={...exitStatus,serviceInstalled:null,coreReady:exitStatus.coreReady??false,state:exitStatus.state==='disconnected'?'disconnected':'failed'}
  }
 }finally{
  exitStatusPending=null
  exitRefreshing=false
  if(!exitWorking){
   if(latencySignal&&exitLatencyJob){
    paintExitSettings()
    if(!exitLatencyJob.background&&exitHost?.isConnected)paintExitNodeTest()
   }else paintExitStatus()
  }
  if(!exitWorking&&(exitHost?.isConnected||exitLatencyJob||exitSource()||exitRunning())){
   const fallback=exitLatencyJob?.sendsReady?2000:500
   exitPoll=setTimeout(refreshExitStatus,exitLatencyJob?fallback:exitHost?.isConnected?4000:30000)
  }
 }
}

function exitSettingsPanel(){
 return `<section class="settingsGroup settingsStaticExit" aria-labelledby="settingsExitTitle">
  <h3 class="settingsGroupTitle" id="settingsExitTitle">静态出口设置</h3>
  <div class="settingsPanel">${window.worknookDesktop?`
   <section class="settingsRow" aria-labelledby="settingsScopeTitle">
    <span class="settingsIcon">${icon('globe',24)}</span>
    <div class="settingsCopy"><h3 id="settingsScopeTitle">连接范围</h3></div>
    <select name="networkScope" aria-labelledby="settingsScopeTitle" disabled><option value="system">系统级 TUN</option><option value="browser">仅内置浏览器</option></select>
   </section>
   <section class="settingsRow" aria-labelledby="settingsCoreTitle">
    <span class="settingsIcon">${icon('serverRack',24)}</span>
    <div class="settingsCopy"><h3 id="settingsCoreTitle">Mihomo</h3><button type="button" class="link settingsRelease" data-act="exit:downloadCore">下载 Mihomo${icon('open',13)}</button></div>
    <button type="button" class="outline" data-act="exit:chooseCore" disabled>选择 Mihomo</button>
   </section>`:`
   <section class="settingsRow" aria-labelledby="settingsServiceTitle">
    <span class="settingsIcon">${icon('shield',24)}</span>
    <div class="settingsCopy"><h3 id="settingsServiceTitle">网络服务</h3><p class="settingsServiceStatus" role="status">正在检查安装状态…</p></div>
    <button type="button" class="outline" data-act="exit:installNetworkService" disabled>安装网络服务</button>
   </section>`}</div>
 </section>`
}

function canInstallExitService(){
 return exitStatus.state==='disconnected'&&(exitStatus.serviceInstalled===false||
  (exitStatus.serviceInstalled===true&&exitStatus.serviceNeedsUpdate===true))
}

async function exitNetworkServiceUpdated(){
 if(exitStatusPending)await exitStatusPending.catch(()=>{})
 await refreshExitStatus(true)
}

function paintExitSettings(){
 const panel=$('.settingsStaticExit')
 if(!panel)return
 if(window.worknookDesktop){
  const scope=panel.querySelector('[name=networkScope]')
  scope.value=(exitRunning()?exitStatus.system:exitDraft.system)?'system':'browser'
  scope.disabled=exitStatus.state!=='disconnected'||!!exitWorking||!!exitStatusPending
  const core=panel.querySelector('[data-act="exit:chooseCore"]')
  core.textContent=exitStatus.coreReady?'更换 Mihomo':'选择 Mihomo'
  core.disabled=scope.disabled
  return
 }
 const status=panel.querySelector('.settingsServiceStatus')
 const install=panel.querySelector('[data-act="exit:installNetworkService"]')
 const upgrade=exitStatus.coreStandbySupported?'已安装，更新后可判断是否使用了预热内核':'已安装，更新后可加快连接'
 status.textContent=exitWorking==='installNetworkService'?'正在安装…':
  exitStatus.serviceInstalled===true?(exitStatus.serviceNeedsUpdate?upgrade:'已安装'):exitStatus.serviceInstalled===false?
   (exitStatus.serviceNeedsUpdate?'已安装旧版，需要更新':'尚未安装，安装时需要管理员授权'):
  exitStatus.serviceInstalled===null?'无法确认安装状态':'正在检查安装状态…'
 install.textContent=exitStatus.serviceNeedsUpdate?'更新网络服务':'安装网络服务'
 install.disabled=!canInstallExitService()||!!exitWorking||!!exitStatusPending
}

function mountExitSettings(){
 exitDraft??=exitDefaultDraft()
 const scope=$('.settingsStaticExit [name=networkScope]')
 if(scope)scope.onchange=()=>{
  if(exitStatus.state!=='disconnected'||exitBusy())return
  exitDraft.system=scope.value==='system'
  paintExitStatus()
 }
 if(exitWorking||exitStatusPending)paintExitSettings()
 refreshExitStatus(true)
}

function sameExitMeasurement(source,relay){
 return !!source&&exitLatencyJob?.id===source.id&&exitLatencyJob.text===source.text&&exitLatencyJob.relay===relay
}

// A hint only. The worker keys the candidate by all route inputs and the
// service still checks the policy and current resources when connecting.
function prewarmExitDraft(status,intent=false){
 if(status.state!=='disconnected'||!status.coreReady||exitLibrary().pending)return
 const key=exitConfigurationKey(exitDraft)
 if(key===exitPrewarmKey&&(!intent||Date.now()-exitPrewarmAt<75000))return
 let route
 try{route=exitRoute(exitDraft,exitLibrary())}catch{return}
 exitPrewarmKey=key
 exitPrewarmAt=Date.now()
 return exitNative('prewarm',route).catch(()=>{if(exitPrewarmKey===key)exitPrewarmKey=''})
}

async function startExitLatency(relay,background=false,coreReady=exitStatus.coreReady){
 const source=exitSource()
 if(!source||!source.nodes.length||!coreReady)return
 if(!relay&&source.nodes.length>256){
  if(background)return
  throw Error("单次最多可测速 256 个节点，请使用「测当前节点」。")
 }
 if(sameExitMeasurement(source,relay)){
  exitLatencyJob.background=false
  return
 }
 // startLatency cancels a different in-flight batch before measuring this selection.
 exitLatencyJob=null
 const response=await exitNative('startLatency',{text:source.text,relay,subscriptionID:source.id})
 if(response?.cached&&exitSource()?.id===source.id)showExitDelays(source.id,response.cached)
 exitLatencyJob={id:source.id,text:source.text,relay,background,count:source.nodes.length,sendsReady:response?.sendsReady}
 exitMeasuredAt.set(source.id,Date.now())
}

// A notification only prompts a fresh read. A cancelled or replaced batch
// cannot supply data, even if its wake-up arrives late. Keep polling as fallback.
async function exitLatencyReady(){
 if(exitSelectionProbe){
  exitSelectionProbe.ready=true
  exitSelectionProbe.wake?.()
  return
 }
 if(exitStatusPending)await exitStatusPending.catch(()=>{})
 if(exitLatencyJob&&!exitWorking)await refreshExitStatus(false,false,true)
}

function showExitDelays(id,rows){
 const measurements=exitLatencies.get(id)||new Map()
 for(const row of rows)measurements.set(row.name,row)
 exitLatencies.set(id,measurements)
 const select=exitHost?.querySelector('[name=relay]')
 if(select&&id===exitSource()?.id){
  for(const option of select.options){
   if(!option.value)continue
   const label=exitNodeLabel(id,option.value)
   if(option.textContent!==label)option.textContent=label
  }
  if(!select.parentElement.querySelector('#exitNodeList')?.hidden)updateExitNodeDelays(select)
 }
 return measurements
}

async function readExitStatus(latencySignal=false){
 // Partial replies don't need an extra network-service status check. Keep the
 // normal check at completion and on the independent fallback timer.
 const status=latencySignal?exitStatus:await exitNative('status')
 if(exitWorking||exitLibrary().pending)return status
 const job=exitLatencyJob
 let source=exitSource()
 if(!job&&source&&status.state==='disconnected'){
  source=await upgradeExitSource(source)
  if(exitWorking||source!==exitSource())return status
 }
 try{
  if(!latencySignal){
   if(typeof window!=='undefined'&&window.worknookDesktop){
    // The Windows worker still validates synchronously on its request pipe.
    if(!job)await prewarmExitDraft(status)
    if(exitWorking||source!==exitSource())return status
   }else prewarmExitDraft(status)
  }
  if(!job){
   const last=source&&exitMeasuredAt.get(source.id)
   if(source&&status.coreReady&&(!last||Date.now()-last>=exitLatencyFreshMS)){
    await startExitLatency('',true,status.coreReady)
   }
  }else if(job.id!==source?.id||job.text!==source.text){
   await exitNative('cancelLatency')
   exitLatencyJob=null
  }else{
   const result=await exitNative('latencyResult')
   if(result.pending){
    // Never merge a partial batch into the cache used for automatic selection.
    if(result.preview?.length)job.preview=new Map(result.preview.map(row=>[row.name,row]))
    return status
   }
   exitLatencyJob=null
   const measurements=showExitDelays(job.id,result.rows)
   if(!job.background){
    const succeeded=result.rows.filter(row=>row.ok).length
    const selected=measurements.get(job.relay)
    if(job.relay)notify(selected?.ok?`${job.relay} · ${selected.delay} ms`:selected?.timeout?'当前节点测速超时':'当前节点测速失败',!selected?.ok)
    else{
     const timedOut=result.rows.filter(row=>row.timeout).length
     notify(`${succeeded} / ${result.rows.length} 个节点测速成功${timedOut?'，'+timedOut+' 个超时':''}`,succeeded===0)
    }
   }
  }
 }catch(error){
  exitLatencyJob=null
  if(job&&!job.background)report(error)
 }
 return latencySignal?exitNative('status'):status
}

function exitOptions(rows,chosen,empty){
 return `<option value="">${esc(empty)}</option>`+rows.map(row=>
  `<option value="${esc(row.id)}" ${row.id===chosen?'selected':''}>${esc(row.name)}</option>`).join('')
}

// Keep the existing select/input path for both offline edits and live route changes.
function exitNodePreview(){
 return sameExitMeasurement(exitSource(),'')&&!exitLatencyJob.background?exitLatencyJob.preview:null
}

function updateExitNodeDelays(select){
 const measurements=exitLatencies.get(exitDraft.subscription)
 const preview=exitNodePreview()
 for(const label of select.parentElement.querySelectorAll('.exitOptionDelay')){
  const name=select.options[label.parentElement.dataset.index].value
  const result=(preview||measurements)?.get(name)
  const text=result?exitDelayLabel(result):preview?'测速中…':'未测'
  if(label.textContent!==text)label.textContent=text
  label.classList.toggle('ok',!!result?.ok)
  label.classList.toggle('failed',!!result&&!result.ok)
 }
}

function mountExitNodePicker(){
 const picker=exitHost.querySelector('.exitNodePicker')
 const trigger=picker.querySelector('.exitNodeTrigger'),select=picker.querySelector('select')
 const list=picker.querySelector('#exitNodeList')
 let active=0,query='',typedAt=0
 function highlight(index){
  list.children[active]?.classList.remove('active')
  active=Math.max(0,Math.min(index,list.children.length-1))
  const item=list.children[active]
  item.classList.add('active')
  trigger.setAttribute('aria-activedescendant',item.id)
  if(item.offsetTop<list.scrollTop)list.scrollTop=item.offsetTop
  else if(item.offsetTop+item.offsetHeight>list.scrollTop+list.clientHeight)
   list.scrollTop=item.offsetTop+item.offsetHeight-list.clientHeight
 }
 function open(){
  if(select.disabled||!list.hidden)return
  trigger.focus({preventScroll:true})
  list.innerHTML=Array.from(select.options,(option,i)=>
   `<div id="exitNode-${i}" role="option" data-index="${i}" aria-selected="${option.selected}">
     ${icon('check',16,'choiceCheck')}<span class="exitOptionName">${esc(option.value||option.textContent)}</span>${i?'<span class="exitOptionDelay"></span>':''}
    </div>`).join('')
  updateExitNodeDelays(select)
  const bounds=exitHost.querySelector('.exitOverview').getBoundingClientRect()
  const rect=picker.getBoundingClientRect()
  const below=Math.min(innerHeight,bounds.bottom)-rect.bottom-14
  const above=rect.top-Math.max(0,bounds.top)-14
  list.hidden=false
  const height=Math.min(284,list.scrollHeight+2)
  const up=below<height&&above>below
  list.classList.toggle('above',up)
  list.style.maxHeight=Math.min(284,up?above:below)+'px'
  trigger.setAttribute('aria-expanded','true')
  highlight(select.selectedIndex)
 }
 function close(){
  list.hidden=true
  trigger.setAttribute('aria-expanded','false')
  trigger.removeAttribute('aria-activedescendant')
  query=''
 }
 function choose(index){
  close()
  if(select.disabled)return
  // The first row runs a selection, even when no relay is selected yet.
  if(index===0)return staticExitAction('autoRelay').catch(report)
  if(index===select.selectedIndex)return
  select.selectedIndex=index
  select.dispatchEvent(new Event('input',{bubbles:true}))
 }
 trigger.onmousedown=event=>event.preventDefault()
 trigger.onclick=()=>list.hidden?open():close()
 trigger.onblur=close
 list.onmousedown=event=>event.preventDefault()
 list.onclick=event=>{
  const item=event.target.closest('[role=option]')
  if(item)choose(Number(item.dataset.index))
 }
 trigger.onkeydown=event=>{
  if(event.isComposing||event.ctrlKey||event.metaKey)return
  const key=event.key
  if(key==='Tab'){close();return}
  if(key==='Escape'&&list.hidden)return
  if(!['ArrowDown','ArrowUp','Home','End','Enter','Escape',' '].includes(key)&&key.length!==1)return
  event.preventDefault()
  event.stopPropagation()
  if(key==='Escape')return close()
  if(key==='Enter'||key===' ')return list.hidden?open():choose(active)
  open()
  if(key==='ArrowDown'||key==='ArrowUp')return highlight(active+(key==='ArrowDown'?1:-1))
  if(key==='Home'||key==='End')return highlight(key==='Home'?0:list.children.length-1)
  const now=Date.now()
  query=(now-typedAt<800?query:'')+key.toLowerCase()
  typedAt=now
  const match=Array.from(select.options).findIndex(option=>option.value.toLowerCase().includes(query))
  if(match>0)highlight(match)
 }
}

function drawStaticExit(){
 if(!exitHost?.isConnected)return
 closeExitMenu()
 const overviewScroll=exitHost.querySelector('.exitOverview')?.scrollTop||0
 const railScroll=exitHost.querySelector('.exitRailContent')?.scrollTop||0
 const {subscriptions,exits}=exitLibrary(),source=exitSource()
 exitHost.innerHTML=`<div class="exitWorkspace">
  <aside class="exitRail library" aria-label="机场订阅">
   <header><div class="titleLine"><h2>${icon('staticExit',24)}${moduleTitle('staticExit')}</h2></div></header>
   <div class="exitRailContent">
    <div class="exitSectionTitle"><h2>机场订阅 <span class="exitCount">${subscriptions.length}</span></h2>${button('exit:subscriptionMenu','plus','添加机场订阅','exitAddSource',19,'aria-haspopup="menu" aria-expanded="false"')}</div>
    <input type="file" id="exitImportYAML" accept=".yaml,.yml,text/yaml,application/yaml" hidden>
    <input type="file" id="exitCurrent" accept=".json,application/json" hidden>
    <input type="file" id="exitCSV" accept=".csv,text/csv" hidden>
    <input type="file" id="exitVergeFolder" webkitdirectory hidden>
    ${subscriptions.length?`<ul class="exitSources">${subscriptions.map(row=>subscriptionRow(row,source?.id===row.id)).join('')}</ul>`:
     `<div class="exitSourceEmpty"><p>还没有机场订阅</p><button class="outline" data-act="exit:addSubscription">添加订阅</button><button class="link" data-act="exit:importYAML">导入 YAML</button></div>`}
    ${source?exitPlan(source):''}
    ${!subscriptions.length?`<div class="exitMigration"><strong>已有 Clash Verge 订阅？</strong><button class="outline" data-act="exit:verge">迁移订阅</button></div>`:''}
   </div>
   <footer class="exitRailFooter"><button class="link" data-act="exit:restore">${icon('back',16)}恢复上次配置</button>
    <div class="exitRailStatus"><span class="exitWorkStatus" role="status">就绪 · 数据仅存本机</span><span>${appVersion?'v'+esc(appVersion):''}</span></div></footer>
  </aside>
  <div class="exitOverview">
   <div class="exitContent">
    <div class="exitPageTitle"><div><h1>连接概览</h1><p class="exitRouteSummary"></p></div>
     <div class="exitHeaderActions">
      <button class="outline" data-act="exit:refreshStatus">${icon('exitRefresh',16)}刷新</button>
     </div>
    </div>
    <aside class="exitServiceNotice" hidden>${icon('shield',20)}<span><strong>网络服务尚未安装</strong><small>安装时需要输入一次管理员密码，订阅和静态 IP 可以先离线管理。</small></span><button class="outline" data-act="exit:installNetworkService">安装网络服务</button></aside>
    <section class="exitConnection" aria-label="出口连接">
     <div class="exitConnectionTop"><div class="exitStatus" role="status" aria-live="polite"></div><div class="exitConnectionActions"></div></div>
     <div class="exitNodeBar">
      <div class="exitNodePicker">
       <button class="exitNodeTrigger" type="button" role="combobox" aria-label="选择中转节点" aria-controls="exitNodeList" aria-expanded="false">
        <span class="exitNodeIcon">${icon('serverRack',20)}</span><span class="exitNodeField"><span>中转节点 · 点击切换</span><strong class="exitNodeName"></strong></span><span class="exitNodeMeasurement" hidden></span>${icon('chevrons',16)}
       </button>
       <select name="relay" hidden ${source?'':'disabled'}>${exitOptions((source?.nodes||[]).map(node=>({id:node.name,name:exitNodeLabel(source.id,node.name)})),exitDraft.relay,source?'自动选择':'未选择订阅')}</select>
       <div class="pickerMenu" id="exitNodeList" role="listbox" aria-label="中转节点" hidden></div>
      </div>
      <div class="exitNodeTest"></div>
     </div>
    </section>
    <section class="exitSection" aria-labelledby="exitSettingsTitle">
     <div class="exitSectionTitle"><h2 id="exitSettingsTitle">出口设置<small>出口路由与环境一致性</small></h2></div>
     <div class="exitSettings">
      <label class="exitSetting"><span><strong>使用静态 IP</strong><small>${exitDraft.useStatic?(exitDraft.chinaDirect?'国外 TCP 经静态出口，国内直连':'全部公网流量经静态出口'):'已关闭，仅通过中转节点出口'}</small></span><input class="exitSwitch" type="checkbox" role="switch" name="useStatic" ${exitDraft.useStatic?'checked':''}></label>
      <label class="exitSetting"><span><strong>时区跟随出口</strong><small class="exitZoneLabel">系统时区与出口所在地保持一致</small></span><input class="exitSwitch" type="checkbox" role="switch" name="followTimezone" ${exitDraft.followTimezone?'checked':''}></label>
      <label class="exitSetting"><span><strong>国内也走静态 IP</strong><small>${exitDraft.useStatic?'国内网站也经静态出口，关闭则直连更快':'需先开启「使用静态 IP」'}</small></span><input class="exitSwitch" type="checkbox" role="switch" name="routeChinaThroughExit" ${!exitDraft.chinaDirect?'checked':''}></label>
      <label class="exitSetting"><span><strong>Chrome 英文语言</strong><small>浏览器界面与请求语言设为英文</small></span><input class="exitSwitch" type="checkbox" role="switch" name="chromeLanguage" title="切换时会退出并重开正在运行的 Chrome"></label>
      <div class="exitSetting exitBypass"><span><strong>直连白名单</strong><small>${esc(exitBypassSummary())}</small></span><button class="outline" data-act="exit:bypass">编辑</button></div>
     </div>
     <p class="exitSettingStatus" role="status" hidden></p>
    </section>
    <section class="exitSection" aria-labelledby="exitLibraryTitle">
     <div class="exitSectionTitle"><h2 id="exitLibraryTitle">静态 IP 库 <span class="exitCount">${exits.length}</span></h2>
      <div class="exitHeaderActions"><button class="outline" data-act="exit:current" aria-label="从 active.json 导入静态 IP">导入 active.json</button><button class="outline" data-act="exit:csv">${icon('trayDownload',16)}导入 CSV</button><button class="outline exitAccent" data-act="exit:profile">${icon('plus',16)}添加</button></div></div>
     <div class="exitLibraryTools"><div class="exitFilters" role="group" aria-label="按出口有效期筛选"></div>
      <label class="exitSearch">${icon('search',16)}<input type="search" name="exitQuery" aria-label="搜索名称或 IP" placeholder="搜索名称或 IP" value="${esc(exitQuery)}" autocomplete="off"></label></div>
     <div class="exitTableWrap"><table class="exitTable"><thead></thead><tbody></tbody></table><div class="exitTableStatus" role="status"></div></div>
    </section>
   </div>
  </div>
 </div>`
 for(const [selector,action] of [['#exitImportYAML','importSubscription'],['#exitCSV','importCSV'],['#exitCurrent','importCurrent'],['#exitVergeFolder','importVerge']]){
  const picker=exitHost.querySelector(selector)
  picker.onchange=()=>{
   const files=Array.from(picker.files)
   picker.value=''
   if(files.length)staticExitAction(action,action==='importVerge'?files:files[0]).catch(report)
  }
 }
 exitHost.querySelector('.exitTable').onclick=event=>{
  if(exitBusy())return
  const row=event.target.closest('[data-profile]')
  if(row&&!event.target.closest('button')&&!window.getSelection()?.toString())row.querySelector('.exitSelectProfile').click()
 }
 exitHost.oninput=event=>{
  if(exitBusy())return
  const field=event.target
  switch(field.name){
   case 'exitQuery':exitQuery=field.value;paintExitLibrary();break
   case 'relay':
    exitDraft.relay=field.value
    paintExitStatus()
    if(exitRunning())staticExitAction('connect').catch(report)
    else if(!window.worknookDesktop)prewarmExitDraft(exitStatus)
    break
   case 'useStatic':case 'routeChinaThroughExit':staticExitAction('routingSetting',field).catch(report);break
   case 'followTimezone':case 'chromeLanguage':staticExitAction(field.name,{checked:field.checked}).catch(report);break
  }
 }
 // A fresh user gesture may renew an expired standby. Polls alone never do.
 const actions=exitHost.querySelector('.exitConnectionActions')
 actions.onpointerenter=actions.onfocusin=()=>{
  if(!window.worknookDesktop&&!exitBusy())prewarmExitDraft(exitStatus,true)
 }
 mountExitNodePicker()
 paintExitLibrary()
 paintExitStatus()
 exitHost.querySelector('.exitOverview').scrollTop=overviewScroll
 exitHost.querySelector('.exitRailContent').scrollTop=railScroll
}

const exitStates=new Map(Object.entries({
 "Alabama":"阿拉巴马州","Alaska":"阿拉斯加州","Arizona":"亚利桑那州","Arkansas":"阿肯色州",
 "California":"加利福尼亚州","Colorado":"科罗拉多州","Connecticut":"康涅狄格州","Delaware":"特拉华州",
 "District of Columbia":"哥伦比亚特区","Florida":"佛罗里达州","Georgia":"佐治亚州","Hawaii":"夏威夷州",
 "Idaho":"爱达荷州","Illinois":"伊利诺伊州","Indiana":"印第安纳州","Iowa":"艾奥瓦州",
 "Kansas":"堪萨斯州","Kentucky":"肯塔基州","Louisiana":"路易斯安那州","Maine":"缅因州",
 "Maryland":"马里兰州","Massachusetts":"马萨诸塞州","Michigan":"密歇根州","Minnesota":"明尼苏达州",
 "Mississippi":"密西西比州","Missouri":"密苏里州","Montana":"蒙大拿州","Nebraska":"内布拉斯加州",
 "Nevada":"内华达州","New Hampshire":"新罕布什尔州","New Jersey":"新泽西州","New Mexico":"新墨西哥州",
 "New York":"纽约州","North Carolina":"北卡罗来纳州","North Dakota":"北达科他州","Ohio":"俄亥俄州",
 "Oklahoma":"俄克拉何马州","Oregon":"俄勒冈州","Pennsylvania":"宾夕法尼亚州","Rhode Island":"罗得岛州",
 "South Carolina":"南卡罗来纳州","South Dakota":"南达科他州","Tennessee":"田纳西州","Texas":"得克萨斯州",
 "Utah":"犹他州","Vermont":"佛蒙特州","Virginia":"弗吉尼亚州","Washington":"华盛顿州",
 "West Virginia":"西弗吉尼亚州","Wisconsin":"威斯康星州","Wyoming":"怀俄明州"
}))
const exitCities=new Map(Object.entries({
 "Seattle":"西雅图","Portland":"波特兰","San Francisco":"旧金山","San Jose":"圣何塞",
 "Santa Clara":"圣克拉拉","Los Angeles":"洛杉矶","San Diego":"圣地亚哥","Las Vegas":"拉斯维加斯",
 "Phoenix":"凤凰城","Denver":"丹佛","Salt Lake City":"盐湖城","Dallas":"达拉斯",
 "Houston":"休斯敦","Chicago":"芝加哥","Kansas City":"堪萨斯城","Atlanta":"亚特兰大",
 "Miami":"迈阿密","Ashburn":"阿什本","Washington":"华盛顿","New York City":"纽约",
 "Newark":"纽瓦克","Secaucus":"锡考克斯","Buffalo":"布法罗","Boston":"波士顿",
 "Philadelphia":"费城","Tokyo":"东京","Osaka":"大阪","Seoul":"首尔",
 "Singapore":"新加坡","Hong Kong":"香港","Taipei":"台北","London":"伦敦",
 "Frankfurt am Main":"法兰克福","Frankfurt":"法兰克福","Amsterdam":"阿姆斯特丹","Paris":"巴黎",
 "Sydney":"悉尼","Toronto":"多伦多","Vancouver":"温哥华"
}))

function exitPlaceLabel(place){
 if(!place)return ''
 let {country,region,city}=place
 if(country==='US'||country==='美国')region=exitStates.get(region)||region
 if(/^[A-Z]{2}$/.test(country)&&Intl.DisplayNames)country=new Intl.DisplayNames(['zh-CN'],{type:'region'}).of(country)
 return [...new Set([country,region,exitCities.get(city)||city].filter(Boolean))].map(esc).join(' · ')
}

function paintExitNodeTest(){
 const nodeTest=exitHost.querySelector('.exitNodeTest')
 const preview=exitNodePreview()
 const measurement=(preview||exitLatencies.get(exitDraft.subscription))?.get(exitDraft.relay)
 const badge=exitHost.querySelector('.exitNodeMeasurement')
 const nodeName=exitHost.querySelector('.exitNodeName')
 const progress=exitLatencyJob&&!exitLatencyJob.background&&exitLatencyJob.id===exitDraft.subscription
 const measuring=progress&&(!exitLatencyJob.relay||exitLatencyJob.relay===exitDraft.relay)&&!preview?.has(exitDraft.relay)
 nodeName.textContent=exitDraft.relay||(exitDraft.subscription?'自动选择或手动选节点':'请先选择订阅')
 nodeName.title=measurement?.testedAt?exitDraft.relay+' · '+new Date(measurement.testedAt).toLocaleString():exitDraft.relay||''
 badge.hidden=!exitDraft.relay
 if(exitDraft.relay){
  badge.classList.toggle('ok',!!measuring||!!measurement?.ok)
  const text=measuring?'测速中…':measurement?exitDelayLabel(measurement):'未测'
  if(badge.dataset.label!==text){badge.innerHTML=icon('activity',14)+esc(text);badge.dataset.label=text}
 }
 const mayTest=exitStatus.coreReady&&!!exitDraft.subscription
 const nodeMarkup=exitSelectionProbe?
  '<span role="status"><i class="exitSpinner" aria-hidden="true"></i>正在测速并选择中转节点…</span><button class="outline" data-act="exit:cancelSelectionLatency">取消切换</button>':
  progress?
  `<span role="status"><i class="exitSpinner" aria-hidden="true"></i><span class="exitTestProgress"></span></span><button class="outline" data-act="exit:cancelLatency">取消测速</button>`:
  `<button class="outline" data-act="exit:testNode" ${mayTest&&exitDraft.relay?'':'disabled'}>${icon('gauge',16)}测当前节点</button>
  <button class="outline exitAccent" data-act="exit:testAll" ${mayTest?'':'disabled'}>${icon('exitRefresh',16)}测全部节点</button>`
 if(nodeTest.dataset.markup!==nodeMarkup){nodeTest.innerHTML=nodeMarkup;nodeTest.dataset.markup=nodeMarkup}
 if(progress&&!exitSelectionProbe){
  const label=nodeTest.querySelector('.exitTestProgress')
  const text=exitLatencyJob.relay?'正在测当前节点…':preview?`已测 ${preview.size} / ${exitLatencyJob.count} 个节点`:`正在测全部 ${exitLatencyJob.count} 个节点…`
  if(label.textContent!==text)label.textContent=text
 }
 if(!exitHost.querySelector('#exitNodeList').hidden)updateExitNodeDelays(exitHost.querySelector('[name=relay]'))
}

function paintExitStatus(){
 paintExitSettings()
 if(!exitHost?.isConnected)return
 const working=exitBusy()
 const state=exitStatus.state
 const active=state!=='disconnected',running=state==='connected'||state==='unverified'
 const configured=exitHost.querySelector('.exitEntryName small')
 if(configured)configured.textContent=running?'使用中':'已保存'
 const bundledCore=!window.worknookDesktop
 const system=bundledCore||(running?!!exitStatus.system:!!exitDraft.system)
 const routing=exitDraft.useStatic?(exitDraft.chinaDirect?'国内直连 · 国外 TCP 使用静态出口':'全部公网流量使用静态出口'):'国内直连 · 国外经中转节点'
 exitHost.querySelector('.exitRouteSummary').textContent=system?routing:'仅 WorkNook 内置浏览器生效'
 const needsService=bundledCore&&exitStatus.serviceInstalled===false
 const service=exitHost.querySelector('.exitServiceNotice')
 service.hidden=!needsService||active
 const serviceUpdate=!!exitStatus.serviceNeedsUpdate
 service.querySelector('strong').textContent=serviceUpdate?'网络服务需要更新':'网络服务尚未安装'
 service.querySelector('small').textContent=serviceUpdate?'更新网络服务后即可连接，需要输入一次管理员密码。':'安装时需要输入一次管理员密码，订阅和静态 IP 可以先离线管理。'
 service.querySelector('button').textContent=serviceUpdate?'更新网络服务':'安装网络服务'
 service.querySelector('button').disabled=!canInstallExitService()||working
 const place=exitPlaceLabel(exitStatus.location)||'地点暂不可用'
 const verified=exitStatus.verifiedAt?new Date(exitStatus.verifiedAt).toLocaleTimeString('zh-CN',{hour:'numeric',minute:'2-digit',second:'2-digit',hour12:false}):''
 const connecting=exitWorking==='connect'
 const headline=connecting?'等待验证':exitStatus.ip||({disconnected:'尚未连接',connected:'等待检测',unverified:'等待检测',failed:'状态待确认'}[state]||'尚未连接')
 const label=connecting?(running?'切换中':'连接中'):{disconnected:'未连接',connected:'已连接',unverified:'待验证',failed:'状态未知'}[state]||'未连接'
 const detail=connecting&&system?'正在验证系统路由、出口 IP 和 DNS…':connecting||exitWorking==='verify'?'正在通过当前线路检测…':
  exitStatus.ip?`${icon('locationPin',16)}${place}${exitStatus.location?.stale?' 历史缓存':''}${verified?' · 已实测 '+verified:''}`:
  running?'检测后显示实际公网出口':state==='failed'?'无法确认连接状态，请刷新或停止连接':
  exitStatus.coreReady?'选择订阅与中转节点（静态 IP 可选），然后开始连接':
  !bundledCore?'选择 Mihomo 可执行文件后开始连接。':exitStatus.coreReady===null?'正在检查内置 Mihomo…':'内置 Mihomo 不可用，请重新安装 WorkNook。'
 const status=exitHost.querySelector('.exitStatus')
 const badge=connecting?'<span class="exitSpinner" aria-hidden="true"></span>':`<i data-state="${esc(state)}"></i>`
 const statusMarkup=`<span class="exitBadge" data-state="${connecting?'connecting':esc(state)}">${badge}${label}</span><span class="exitIPLabel">${system?'当前公网出口':'内置浏览器出口'}</span><div class="exitIPRow"><strong class="exitIP">${esc(headline)}</strong>${exitStatus.ip&&!connecting?button('exit:copyIP','copy','复制出口 IP','',16):''}</div><p>${detail}</p>`
 if(status.dataset.markup!==statusMarkup){status.innerHTML=statusMarkup;status.dataset.markup=statusMarkup}
 const needsApply=appliedExitDraft!==exitConfigurationKey(exitDraft)
 const valid=(!exitDraft.subscription||exitDraft.relay)&&(!exitDraft.useStatic||(exitProfile()&&exitAvailability(exitProfile())!=='expired'))&&(exitDraft.relay||exitDraft.useStatic)
 const connect=`<button class="primary" data-act="exit:connect" ${valid&&exitStatus.coreReady&&!needsService?'':'disabled'}>${icon('power',18)}${exitWorking==='connect'?'正在连接…':'开始连接'}</button>`
 const disconnect=`<button class="outline exitDisconnect" data-act="exit:disconnect">${icon('power',17)}断开连接</button>`
 const saved=valid&&exitConfigurationKey(exitDraft)===exitConfigurationKey(exitDefaultDraft())
 const choice=saved&&(!active||!needsApply)?`<span class="exitDefaultStatus">${icon('check',16)}已保存为默认</span>`:
  valid?`<button class="outline" data-act="exit:${active?'connect':'saveChoice'}">${icon('bookmark',15)}${active?'应用所选出口':'保存选择'}</button>`:''
 const connectAction=bundledCore||exitStatus.coreReady?connect:'<button class="primary" data-act="exit:chooseCore">选择 Mihomo</button>'
 const actionMarkup=exitLibrary().pending?'<button class="outline" data-act="exit:disconnect">停止并清除恢复记录</button><button class="primary" data-act="exit:restore">恢复上次配置</button>':
  `${running?'<button class="exitRecheck" data-act="exit:verify">重新检测</button>':''}${choice}${active?disconnect:connectAction}`
 const actions=exitHost.querySelector('.exitConnectionActions')
 if(actions.dataset.markup!==actionMarkup){actions.innerHTML=actionMarkup;actions.dataset.markup=actionMarkup}
 const zone=running&&exitDraft.followTimezone&&!exitStatus.timezoneWarning&&exitStatus.location?.timezone
 exitHost.querySelector('.exitZoneLabel').textContent=running&&exitDraft.followTimezone&&exitStatus.timezonePending?
  '正在同步出口时区…':zone?'已设为 '+zone:'系统时区与出口所在地保持一致'
 paintExitNodeTest()
 const trigger=exitHost.querySelector('.exitNodeTrigger')
 if(working)trigger.blur()
 trigger.disabled=exitHost.querySelector('[name=relay]').disabled=working||!exitDraft.subscription
 trigger.setAttribute('aria-label','选择中转节点，'+exitHost.querySelector('.exitNodeName').textContent)
 exitHost.querySelectorAll('.exitSwitch').forEach(control=>{
  control.disabled=working||(control.name==='useStatic'&&!exitDraft.useStatic&&!exitLibrary().exits.length)||
   (control.name==='routeChinaThroughExit'&&!exitDraft.useStatic&&!!exitDraft.chinaDirect)
 })
 exitHost.querySelector('[name=followTimezone]').checked=!!exitDraft.followTimezone
 const chrome=exitHost.querySelector('[name=chromeLanguage]')
 if(!exitWorking){chrome.checked=exitStatus.chromeLanguage==='on';chrome.indeterminate=exitStatus.chromeLanguage==='pending'}
 const settingStatus=exitHost.querySelector('.exitSettingStatus')
 const chromeMessage=exitWorking==='chromeLanguage'?'正在切换 Chrome 语言…':
  exitStatus.chromeLanguage==='pending'?'Chrome 语言设置尚未完成，请重试。':''
 const recovery=exitLibrary().pending&&!exitWorking?'上次线路切换中断，请恢复上次配置或停止连接。':''
 const upgrade=exitUpgradeWarning&&exitUpgradeWarning===exitDraft.subscription?'订阅更新失败，仍使用旧节点。请点击「更新节点」重试。':''
 const warning=[recovery,upgrade,exitStatus.networkWarning,exitStatus.timezoneWarning,chromeMessage].filter(Boolean).join(' ')
 if(settingStatus.textContent!==warning)settingStatus.textContent=warning
 settingStatus.hidden=!warning
 if(working||exitHost.hasAttribute('data-working')){
  for(const control of exitHost.querySelectorAll('button,[name=exitQuery]')){
   control.inert=working&&control.dataset.act!=='exit:cancelSelectionLatency'
  }
 }
 const workStatus=exitHost.querySelector('.exitWorkStatus')
 const message=exitRefreshing?'正在刷新状态…':exitWorking?(exitWorkLabels[exitWorking]||'正在处理…'):''
 if(workStatus.dataset.message!==message){
  workStatus.innerHTML=message?`<i class="exitSpinner" aria-hidden="true"></i>${message}`:'就绪 · 数据仅存本机'
  workStatus.dataset.message=message
 }
 if(working)exitHost.dataset.working=exitWorking||'refreshStatus'
 else exitHost.removeAttribute('data-working')
}

const isExitBypassApp=value=>value.startsWith('/')||/^[a-z]:[\\/]/i.test(value)
function exitBypassEntries(text){
 return text.split(/[\r\n\u2028\u2029]+/).flatMap(line=>{
  const value=line.trim()
  return isExitBypassApp(value)?[value]:value.split(/[，,\s]+/).filter(Boolean)
 })
}

function exitBypassLines(draft){
 return [draft.bypass||'',...(draft.apps||[])].filter(Boolean).join('\n')
}

function normalizeExitBypass(text){
 const rules=new Set(),apps=new Set()
 for(const token of exitBypassEntries(text)){
  if(isExitBypassApp(token)){
   apps.add(token.startsWith('/')?token.replace(/\/+$/,''):token)
   continue
  }
  let value=token.toLowerCase().replace(/^[+*]\./,'').replace(/^\.+/,'')
  const network=/^(?:(?:\d+\.){3}\d+|[0-9a-f.:]*:[0-9a-f.:]*)\/\d+$/.test(value)
  const wildcard=!value.includes('/')&&/[?*]/.test(value)
  if(!network&&!wildcard&&(/[\/@#]/.test(value)||/^\[/.test(value)||/^[^:]+:\d+$/.test(value)||/[^\x00-\x7f]/.test(value))){
   try{
    const url=new URL(value.includes('://')?value:'http://'+value)
    if(!url.hostname||url.username||url.password||/[?*]/.test(url.hostname))throw Error()
    value=url.hostname.replace(/^\[|\]$/g,'')
   }catch{throw Error('请检查白名单里的网址或域名。')}
  }
  value=value.replace(/\.$/,'')
  if(!value)throw Error('请检查白名单里的域名。')
  rules.add(value)
 }
 return {bypass:[...rules].join('\n'),apps:[...apps]}
}

function exitBypassSummary(){
 const items=exitBypassEntries(exitBypassLines(exitDraft)).map(value=>isExitBypassApp(value)?value.split(/[\\/]/).at(-1).replace(/\.app$/i,''):value)
 return items.length?`${items.length} 条 · ${items.slice(0,3).join('、')}${items.length>3?'…':''}`:'命中的网站与 IP 用本机网络直连，不经静态 IP 和中转节点'
}

function paintExitBypassEditor(form){
 form.querySelector('.exitBypassCount').textContent=exitBypassEntries(form.querySelector('#exitBypassText').value).length+' 条'
 form.querySelector('.exitFormError').hidden=true
}

const exitGiB=bytes=>new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(bytes/1073741824)+' GiB'
function exitExpiryDays(date){
 if(!date)return null
 const now=new Date()
 return Math.round((Date.parse(date)-Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()))/86400000)
}

function subscriptionRow(row,selected){
 const detail=row.usage?`${exitUsageLabel(row.usage.used)} / ${exitUsageLabel(row.usage.total)}`:`${row.nodes.length} 个节点`
 const id=`data-id="${esc(row.id)}" aria-haspopup="menu" aria-expanded="false"`
 return `<li class="exitSourceRow"><button class="item exitSource${selected?' selected':''}" data-act="exit:selectSubscription" data-id="${esc(row.id)}" aria-pressed="${selected}">
  <span class="exitSourceIcon">${icon('globe',17)}</span><span class="truncate"><b>${esc(row.name)}</b><small>${esc(detail)}</small></span>${selected?icon('check',17):''}</button>
  ${button('exit:manageSubscription','more','管理订阅 '+row.name,'exitSourceMore',16,id)}</li>`
}

const exitUsageLabel=bytes=>Number.isFinite(bytes)&&bytes>=0?exitGiB(bytes):'未提供'

function exitPlan(row){
 const quota=row.usage,hasRatio=quota?.total>0&&quota.used>=0
 const percent=hasRatio?Math.round(quota.used/quota.total*100):null
 const until=quota?.until?new Date(quota.until*1000):null
 const validDate=until&&Number.isFinite(+until)
 const date=validDate?until.toLocaleDateString('sv-SE'):''
 const days=exitExpiryDays(date)
 const snapshot=row.usageUpdated||row.updated
 const refreshed=snapshot?new Date(snapshot).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):''
 const id=`data-id="${esc(row.id)}"`
 return `<section class="exitPlan" aria-label="当前套餐">
  <div class="exitSectionTitle"><h3>当前套餐<small title="${esc(row.name)}">${esc(row.name)}</small></h3>${row.url?button('exit:refreshUsage','refresh','刷新套餐用量','',16,id):''}</div>
  ${quota?`<div class="exitPlanUsage"><div class="exitRing" style="--usage:${Math.min(100,percent||0)}%" role="img" aria-label="${hasRatio?`已使用 ${percent}%`:'未提供用量比例'}"><b>${hasRatio?percent+'%':'—'}</b></div>
   <div><small>已用流量</small><strong>${esc(exitUsageLabel(quota.used))}</strong><small>共 ${esc(exitUsageLabel(quota.total))}</small></div></div>`:'<p class="exitEmpty">订阅未提供套餐用量。</p>'}
  <dl class="exitPlanDetails">
   ${date?`<div><dt>到期</dt><dd>${esc(date)}<span class="exitPlanRemaining">${days<0?'已过期':days===0?'今天到期':`剩 ${days} 天`}</span></dd></div>`:''}
   ${refreshed?`<div><dt>更新</dt><dd>${esc(refreshed)}</dd></div>`:''}</dl>
  ${row.usageStale?'<p class="exitEmpty">用量尚未刷新，正在显示上次的数据。</p>':''}
  ${row.url?`<button class="outline exitUpdateNodes" data-act="exit:refresh" ${id}>${icon('refresh',15)}更新节点</button>`:''}
 </section>`
}

function exitDelayLabel(result){
 if(result.ok)return `${result.delay} ms`
 return result.timeout?'超时':'失败'
}

function exitNodeLabel(source,name){
 const result=exitLatencies.get(source)?.get(name)
 return result?`${name}　${exitDelayLabel(result)}`:name
}

function exitAvailability(row){
 const days=exitExpiryDays(row.expires)
 return days===null||days>14?'available':days<0?'expired':'soon'
}

function expiredExitIDs(){
 const configured=exitDefaultDraft()
 return new Set(exitLibrary().exits.filter(row=>exitAvailability(row)==='expired'&&
  !(configured.useStatic&&configured.exit===row.id)&&!(exitDraft.useStatic&&exitDraft.exit===row.id)).map(row=>row.id))
}

function paintExitLibrary(){
 const options={all:'全部',available:'可用',soon:'即将到期',expired:'已过期'}
 const indexed=exitLibrary().exits.map(row=>({row,state:exitAvailability(row)}))
 exitHost.querySelector('.exitLibraryTools').hidden=!indexed.length
 exitHost.querySelector('.exitTable thead').hidden=!indexed.length
 exitHost.querySelector('.exitTableStatus').hidden=!indexed.length
 const counts={all:indexed.length,available:0,soon:0,expired:0}
 indexed.forEach(({state})=>counts[state]++)
 exitHost.querySelector('.exitFilters').innerHTML=Object.entries(options).map(([key,label])=>
  `<button type="button" data-act="exit:filter" data-id="${key}" aria-pressed="${key===exitFilter}">${key==='all'?'':`<i data-state="${key}"></i>`}${label}<span>${counts[key]}</span></button>`).join('')
 const query=exitQuery.trim().toLowerCase()
 const filtered=indexed.filter(({row,state})=>(exitFilter==='all'||state===exitFilter)&&(!query||[row.name,row.server,exitAddress(row)].some(text=>text.toLowerCase().includes(query))))
 filtered.sort(({row:a},{row:b})=>{
  if(exitSort==='name')return a.name.localeCompare(b.name,'zh-CN')*(exitSortDescending?-1:1)
  if(!a.expires||!b.expires)return Number(!a.expires)-Number(!b.expires)
  return a.expires.localeCompare(b.expires)*(exitSortDescending?-1:1)
 })
 const header=(key,label)=>`<th scope="col" aria-sort="${key===exitSort?(exitSortDescending?'descending':'ascending'):'none'}"><button data-act="exit:sort" data-id="${key}">${label}<span aria-hidden="true">${key===exitSort?(exitSortDescending?'↓':'↑'):'↕'}</span></button></th>`
 exitHost.querySelector('.exitTable thead').innerHTML=`<tr><th scope="col"><span class="exitVisuallyHidden">选择</span></th>${header('name','名称')}<th scope="col">代理地址</th><th scope="col">协议</th>${header('expiry','到期时间')}<th scope="col"><span class="exitVisuallyHidden">操作</span></th></tr>`
 exitHost.querySelector('.exitTable tbody').innerHTML=filtered.length?filtered.map(({row,state})=>exitProfileRow(row,state)).join(''):
  `<tr><td colspan="6" class="exitTableEmpty">${indexed.length?
   '没有匹配的静态 IP。<button class="link" data-act="exit:clearFilters">清除筛选</button>':
   '<strong>还没有保存的静态 IP</strong><p>可导入服务商 CSV，或只用中转节点连接。</p><button class="outline exitAccent" data-act="exit:csv">导入 CSV</button>'}</td></tr>`
 const selected=exitDraft.useStatic?exitProfile():null
 const count=expiredExitIDs().size
 exitHost.querySelector('.exitTableStatus').innerHTML=`<span>显示 ${filtered.length} / ${indexed.length} 个 · 当前选择 ${esc(selected?.server||'不使用静态 IP')}</span>
  ${count?`<button class="link red" data-act="exit:purge">清理已过期（${count}）</button>`:''}`
}

const exitAddress=row=>(row.server.includes(':')?'['+row.server+']':row.server)+':'+row.port
function exitProfileRow(row,state){
 const selected=row.id===exitDraft.exit&&exitDraft.useStatic
 const id=`data-id="${esc(row.id)}"`
 const days=exitExpiryDays(row.expires)
 const expiry=days===null?'':days<0?`已过期 ${-days} 天`:`剩 ${days} 天`
 const configured=exitDefaultDraft()
 const label=configured.useStatic&&configured.exit===row.id?(exitRunning()?'使用中':'已保存'):''
 const disabled=state==='expired'&&!selected
 return `<tr data-profile="${esc(row.id)}" class="${selected?'selected':''}"><td>${button('exit:selectProfile',selected?'check':'circle',selected?'已选择 '+row.name:'选择 '+row.name,'exitSelectProfile',16,`${id} aria-pressed="${selected}" ${disabled?'disabled':''}`)}</td>
  <td class="exitEntryName"><strong>${esc(row.name)}</strong>${label?` <small>${label}</small>`: ''}</td><td class="exitAddress">${esc(exitAddress(row))}</td><td><span class="exitProtocol">${esc((row.protocol||'socks5').toUpperCase())}</span></td>
  <td class="exitTableExpiry" data-state="${state}">${esc(row.expires||'—')}${expiry?` <span>${expiry}</span>`:''}</td><td><div class="exitRowActions">${button('exit:manageProfile','more','更多操作 '+row.name,'',16,id+' aria-haspopup="menu" aria-expanded="false"')}</div></td></tr>`
}

function exitSubscriptionDialog(row){
 dialog('编辑订阅',`<div class="exitEditor">
  ${input('exitSourceName','订阅名称',row?.name||'','', 'required',120)}
  ${input('exitSourceURL','订阅链接','',row.url?'留空沿用已保存链接':'https://…','type="text" spellcheck="false" autocapitalize="off" inputmode="url"',4096)}
  <label class="control">或导入 Clash / Mihomo YAML<input id="exitSourceFile" type="file" accept=".yaml,.yml,text/yaml"></label>
 </div>`,'exit:saveSubscription','保存')
 $('#dialog').dataset.id=row.id
 $('#exitSourceURL').value=row.url||''
}

function subscriptionLinkValid(value){
 try{
  const raw=value.trim(),url=new URL(raw)
  return /^https?:\/\/[^/\\]/i.test(raw)&&!!url.hostname&&!url.username&&!url.password&&!url.hash
 }catch{return false}
}

function focusExitAddButton(){
 exitHost?.querySelector('[data-act="exit:subscriptionMenu"]')?.focus({preventScroll:true})
}

function closeExitMenu(restoreFocus=false){
 const anchor=exitMenuAnchor
 $('#exitSubscriptionMenu')?.remove()
 exitMenuAnchor=null
 anchor?.setAttribute('aria-expanded','false')
 if(restoreFocus&&anchor?.isConnected)anchor.focus({preventScroll:true})
}

function openExitMenu(anchor,source,profile){
 if(!anchor?.isConnected)return
 const wasOpen=anchor===exitMenuAnchor
 closeExitMenu()
 if(wasOpen)return
 const menu=document.createElement('div')
 menu.id='exitSubscriptionMenu'
 menu.setAttribute('role','menu')
 menu.setAttribute('aria-label',profile?'管理静态 IP':source?'管理订阅':'添加机场订阅')
 const item=(action,label,attributes='')=>`<button type="button" role="menuitem" tabindex="-1" data-act="exit:${action}" ${attributes}>${label}</button>`
 if(profile){
  const id=`data-id="${esc(profile.id)}"`
  menu.innerHTML=item('profile','编辑',id)+item('removeprofile','删除',id)
 }else if(source){
  const id=`data-id="${esc(source.id)}"`
  const canDelete=!exitRunning()||source.id!==exitLibrary().connection.subscription
  menu.innerHTML=item('subscription','编辑订阅',id)+item('removesubscription','删除订阅',id+(canDelete?'':' disabled'))
 }else menu.innerHTML=item('addSubscription','添加订阅链接')+item('importYAML','导入本地 YAML')
 document.body.append(menu)
 exitMenuAnchor=anchor
 anchor.setAttribute('aria-expanded','true')
 const rect=anchor.getBoundingClientRect()
 menu.style.left=Math.max(8,Math.min(rect.left,innerWidth-menu.offsetWidth-8))+'px'
 menu.style.top=(rect.bottom+menu.offsetHeight+8<=innerHeight?rect.bottom+3:rect.top-menu.offsetHeight-3)+'px'
 menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true})
}

document.addEventListener('pointerdown',event=>{
 if(exitMenuAnchor&&!event.target.closest('#exitSubscriptionMenu')&&!exitMenuAnchor.contains(event.target))closeExitMenu()
})
document.addEventListener('keydown',event=>{
 const menu=$('#exitSubscriptionMenu')
 if(!menu)return
 if(event.key==='Escape' ||event.key==='Tab'){
  closeExitMenu(true)
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation()}
 }else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
  const items=Array.from(menu.querySelectorAll('button:not(:disabled)'))
  const current=items.indexOf(document.activeElement)
  const index=event.key==='Home'?0:event.key==='End'?items.length-1:(current+items.length+(event.key==='ArrowDown'?1:-1))%items.length
  items[index]?.focus()
  event.preventDefault()
  event.stopPropagation()
 }
},true)
document.addEventListener('scroll',event=>{
 if(exitMenuAnchor&&!event.target.closest?.('#exitSubscriptionMenu'))closeExitMenu()
},true)
document.addEventListener('contextmenu',event=>{
 const entry=event.target.closest('.exitTable [data-profile]')
 if(entry&&!exitBusy()&&!busy){
  event.preventDefault()
  const anchor=entry.querySelector('[data-act="exit:manageProfile"]')
  openExitMenu(anchor,null,exitLibrary().exits.find(item=>item.id===entry.dataset.profile))
  return
 }
 const row=event.target.closest('.exitSourceRow')
 if(!row||exitBusy()||busy)return
 const anchor=row.querySelector('.exitSourceMore')
 const source=exitLibrary().subscriptions.find(item=>item.id===anchor.dataset.id)
 if(source){event.preventDefault();openExitMenu(anchor,source)}
})

function addExitSubscriptionDialog(){
 dialog('添加机场订阅',`<div class="exitEditor exitLinkEditor">
  <p class="hint">粘贴订阅链接，名称将自动获取。</p>
  ${input('exitSourceURL','订阅链接','','','type="password" required spellcheck="false" inputmode="url"',4096)}
  <p class="hint">订阅链接可能包含访问凭证，只在本机保存。添加后可随时更新节点。</p>
  <p class="exitFormError" role="alert" hidden></p>
 </div>`,'exit:saveSubscriptionLink','添加订阅','','exitSubscriptionDialog')
 const form=$('#dialog'),field=$('#exitSourceURL'),submit=form.querySelector('[type=submit]')
 const validate=()=>{
  submit.disabled=!subscriptionLinkValid(field.value)
  form.querySelector('.exitFormError').hidden=true
 }
 field.oninput=validate
 form.onDismiss=()=>{dismiss(false);focusExitAddButton()}
 validate()
}

function exitProfileDialog(row){
 const attr=row?'placeholder="留空保留密码"':''
 dialog(row?'编辑静态 IP':'添加静态 IP',`<div class="exitProfileEditor">
  <fieldset>
   <legend>代理信息</legend>
   <div class="exitProfileFields">
    ${input('exitName','名称',row?.name||'','','',120)}
    ${input('exitServer','服务器地址',row?.server||'','主机名或 IP','required spellcheck="false"')}
    ${input('exitPort','端口',row?.port||443,'443','type="number" required min="1" max="65535"',0)}
    <label class="control">协议<select id="exitProtocol">${['socks5','http','https'].map(value=>
     `<option value="${value}" ${value===(row?.protocol||'socks5')?'selected':''}>${value.toUpperCase()}</option>`).join('')}</select></label>
   </div>
  </fieldset>
  <fieldset>
   <legend>认证与校验</legend>
   <div class="exitProfileFields">
    ${input('exitUser','账号',row?.username||'','','',255)}
    ${input('exitPassword','密码','','',`type="password" ${attr}`,255)}
    ${input('exitExpected','预期公网 IP',row?.expected||'','留空时只检查公网连通性','spellcheck="false"')}
    ${input('exitExpires','到期日',row?.expires||'','','type="date"',0)}
   </div>
  </fieldset>
 </div>`,'exit:saveProfile','保存','','exitProfileDialog')
 const form=$('#dialog')
 form.dataset.id=row?.id||''
 const validate=()=>{
  const port=Number($('#exitPort').value)
  form.querySelector('[type=submit]').disabled=!$('#exitServer').value.trim()||!Number.isInteger(port)||port<1||port>65535
 }
 form.addEventListener('input',validate)
 validate()
}

async function exitFile(file){
 if(!file)return ''
 if(file.size>16*1024*1024)throw Error('文件超过 16 MB。')
 let bytes
 try{bytes=await file.arrayBuffer()}catch{throw Error('无法读取所选文件，请检查访问权限后重试。')}
 try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes)}
 catch{throw Error('文件编码无效，请将文件另存为 UTF-8 后重试。')}
}

function mergeExitCSV(existing,rows){
 const exits=existing.slice()
 const key=row=>JSON.stringify([row.server.toLowerCase(),row.port,row.username])
 const indices=new Map()
 for(const [index,row] of existing.entries()){
  if(!indices.has(key(row)))indices.set(key(row),index)
 }
 for(const row of rows){
  const endpoint=key(row)
  const index=indices.get(endpoint)??exits.length
  exits[index]={...row,id:exits[index]?.id||uuid()}
  indices.set(endpoint,index)
 }
 return exits
}

async function writeStaticExit(change){
 const saved=await commit(()=>{db.staticExit=change(exitLibrary())},{keepDialog:true})
 if(saved)cleanExitDraft(exitLibrary())
 return saved
}

const exitRunning=()=>['connected','unverified'].includes(exitStatus.state)

function exitRoute(draft,library){
 const relay=library.subscriptions.find(row=>row.id===draft.subscription)
 const selected=draft.useStatic?library.exits.find(row=>row.id===draft.exit):null
 if(draft.subscription&&!relay)throw Error('原订阅已删除，请重新选择。')
 if(relay&&!relay.nodes.some(node=>node.name===draft.relay))throw Error('请选择可用的中转节点。')
 if(draft.useStatic&&!selected)throw Error('请从静态 IP 库选择出口。')
 if(!relay&&!selected)throw Error('请至少选择一个中转节点或静态出口。')
 return {text:relay?.text||'',relay:relay?draft.relay:'',exit:selected||null,chinaDirect:!selected||!!draft.chinaDirect,
  bypass:draft.bypass||'',followTimezone:!!draft.followTimezone,system:exitSystemMode(draft),apps:draft.apps||[]}
}

async function applyExitSelection(draft,subscriptions=exitLibrary().subscriptions,reconnect=exitRunning(),restoring=false){
 draft=exitDraftFrom(draft)
 const previous=exitLibrary(),wasRunning=exitRunning()
 const current=exitDefaultDraft()
 const original=previous.subscriptions.find(row=>row.id===current.subscription)
 const replacement=subscriptions.find(row=>row.id===current.subscription)
 const snapshot={connection:current,running:wasRunning}
 if(original&&original.text!==replacement?.text)snapshot.source=original
 const route=reconnect?exitRoute(draft,{...previous,subscriptions}):null
 const switching=reconnect||(restoring&&wasRunning)
 if(previous.pending&&!restoring)throw Error('请先恢复上次配置或停止连接。')
 // Until the final atomic vault write the library still contains the original
 // subscription, credentials and settings. The journal only marks intent.
 if(route&&(route.system||route.followTimezone)&&!wasRunning&&exitStatus.serviceInstalled===false)throw Error('请先安装网络服务。')
 const clearPending=()=>writeStaticExit(data=>({...data,pending:undefined}))
 if(switching&&!previous.pending){
  if(!await writeStaticExit(data=>({...data,pending:{connection:current,running:wasRunning}})))return false
 }
 let next
 try{
  if(route){
   exitPrewarmKey=''
   next=await exitNative('connect',route)
   if(route.system&&(!next.system||!next.dns||next.state!=='connected')){
    await exitNative('disconnect')
    throw Error('未能确认系统 TUN 与 DNS 接管，已停止连接。')
   }
  }
  else if(switching)next=await exitNative('disconnect')
 }catch(error){
  if(!previous.pending){
   const status=await exitNative('status').catch(()=>null)
   if(status){
    exitStatus=status
    if(wasRunning?exitRunning():status.state==='disconnected')await clearPending()
   }
  }
  throw error
 }
 const changed=next||exitConfigurationKey(current)!==exitConfigurationKey(draft)
 if(!await writeStaticExit(data=>({...data,pending:undefined,subscriptions,connection:{...draft},previous:changed?snapshot:data.previous}))){
  if(next){
   try{
    exitStatus=wasRunning?await exitNative('connect',exitRoute(current,previous)):await exitNative('disconnect')
   }catch{
    throw Error('保存失败且无法恢复原出口，请恢复上次配置或停止连接。')
   }
   if(!previous.pending)await clearPending()
  }
  return false
 }
 if(next){
  exitStatus=next
  appliedExitDraft=reconnect?exitConfigurationKey(draft):undefined
  if(reconnect)exitMeasuredAt.delete(draft.subscription)
 }
 return true
}

async function restoreExitConfiguration(library){
 const previous=library.pending||library.previous
 if(!previous){
  exitDraft=exitDefaultDraft()
  cleanExitDraft(library)
  notify('已载入默认选择，尚无上次切换记录。')
  return
 }
 const draft=exitDraftFrom(previous.connection)
 if(draft.subscription&&!library.subscriptions.some(row=>row.id===draft.subscription))throw Error('原订阅已被删除。')
 if(draft.useStatic&&!library.exits.some(row=>row.id===draft.exit))throw Error('原静态 IP 已被删除。')
 const subscriptions=library.subscriptions.map(row=>row.id===previous.source?.id?previous.source:row)
 if(previous.running&&exitRunning()&&!!exitStatus.system!==!!draft.system)throw Error('连接范围已变化，请先断开再恢复。')
 if(await applyExitSelection(draft,subscriptions,previous.running,true)){
  exitDraft=draft
  if(previous.source){
   exitLatencies.delete(previous.source.id)
   exitMeasuredAt.delete(previous.source.id)
  }
  notify(previous.running?'已恢复上次配置并验证出口':'已恢复上次配置，当前未连接')
 }
}

function rememberedSubscriptionRelay(source,draft){
 if(!source)return ''
 const remembered=draft.relays?.[source.id]
 return source.nodes.some(node=>node.name===remembered)?remembered:''
}

function subscriptionSelection(source,draft,relay=rememberedSubscriptionRelay(source,draft)||source?.nodes[0]?.name||''){
 const relays={...draft.relays}
 if(draft.subscription&&draft.relay)relays[draft.subscription]=draft.relay
 if(source&&relay)relays[source.id]=relay
 return {...draft,subscription:source?.id||'',relay,relays}
}

function lowestLatencyRelay(source,measurements){
 let best='',delay=Infinity
 for(const {name} of source.nodes){
  const row=measurements.get(name)
  if(row?.ok&&row.delay>0&&row.delay<delay){
   best=name
   delay=row.delay
  }
 }
 return best
}

// An empty result allows offline selection without picking an unverified node.
// Undefined means the user cancelled the switch.
async function selectSubscriptionRelay(source){
 const remembered=rememberedSubscriptionRelay(source,exitDraft)
 if(remembered||!source||source.nodes.length<=1)return remembered||source?.nodes[0]?.name||''
 try{return await fastestExitRelay(source)}
 catch(error){
  if(exitRunning())throw error
  return ''
 }
}

function recentExitRelay(source){
 const measurements=exitLatencies.get(source.id)
 const cutoff=Date.now()-exitLatencyFreshMS
 return source.nodes.every(({name})=>measurements?.get(name)?.testedAt>cutoff)?lowestLatencyRelay(source,measurements):''
}

async function fastestExitRelay(source){
 const best=recentExitRelay(source)
 if(best)return best
 const probe={cancelled:false,ready:false}
 exitSelectionProbe=probe
 paintExitStatus()
 let finished=false
 try{
  if(sameExitMeasurement(source,'')){
   exitLatencyJob=null
  }else await exitNative('startSelectionLatency',{text:source.text,subscriptionID:source.id})
  while(!probe.cancelled){
   probe.ready=false
   const result=await exitNative('latencyResult')
   if(!result.pending){
    finished=true
    if(probe.cancelled)return
    exitLatencies.delete(source.id)
    const rows=showExitDelays(source.id,result.rows)
    exitMeasuredAt.set(source.id,Date.now())
    return lowestLatencyRelay(source,rows)
   }
   if(!probe.ready&&!probe.cancelled)await new Promise(resolve=>{
    const timer=setTimeout(resolve,350)
    probe.wake=()=>{clearTimeout(timer);resolve()}
   })
   probe.wake=null
  }
 }catch(error){
  if(probe.cancelled)return
  if(exitRunning())throw Error('无法测量节点延迟，已保留当前线路。'+(error.message||''))
  throw error
 }finally{
  if(!finished)await exitNative('cancelLatency').catch(()=>{})
  exitSelectionProbe=null
  paintExitStatus()
 }
}

function updateExitUsage(row,quota){
 return {...row,usage:quota||row.usage,usageStale:!quota&&!!row.usage,usageUpdated:quota?new Date().toISOString():row.usageUpdated||row.updated}
}

async function installExitService(){
 if(exitStatus.serviceInstalled===true&&!exitStatus.serviceNeedsUpdate)return
 if(!canInstallExitService())throw Error('请在断开连接并确认网络服务状态后重试。')
 const installed=await exitNative('installNetworkService')
 if(!installed?.serviceInstalled)throw Error('网络服务尚未安装。')
 exitStatus={...exitStatus,serviceInstalled:true,serviceNeedsUpdate:false}
}

async function staticExitAction(action,el){
 if(action==='cancelSelectionLatency'){
  if(exitSelectionProbe){
   exitSelectionProbe.cancelled=true
   exitSelectionProbe.wake?.()
  }
  return
 }
 if(exitBusy())return
 const library=exitLibrary(),id=el?.dataset?.id||$('#dialog')?.dataset.id
 if(library.pending&&!['restore','disconnect','copyIP','installNetworkService'].includes(action))throw Error('请先恢复上次配置或停止连接。')
 const source=library.subscriptions.find(row=>row.id===id)
 const profile=library.exits.find(row=>row.id===id)
 if(action==='subscriptionMenu')return openExitMenu(el)
 if(action==='manageProfile'&&profile)return openExitMenu(el,null,profile)
 if(action==='manageSubscription'&&source)return openExitMenu(el,source)
 closeExitMenu()
 if(action==='addSubscription')return addExitSubscriptionDialog()
 if(action==='copyIP'&&exitStatus.ip){await native('copy',exitStatus.ip);notify('已复制出口 IP');return}
 if(action==='csv')return exitHost.querySelector('#exitCSV').click()
 if(action==='current'){
  return exitHost.querySelector('#exitCurrent').click()
 }
 if(action==='verge'){
  return exitHost.querySelector('#exitVergeFolder').click()
 }
 if(action==='importYAML'){
  exitHost.querySelector('#exitImportYAML').click()
  focusExitAddButton()
  return
 }
 if(action==='downloadCore')return native('external','https://github.com/MetaCubeX/mihomo/releases/latest')
 if(action==='refreshStatus'){
  if(!exitRunning())return refreshExitStatus(false,true)
  action='verify'
 }
 if(action==='restore'){
  const detail=library.pending?'上次切换意外中断，恢复切换前的配置和连接状态。':library.previous?.running?'恢复上次切换前的连接并重新验证出口。':
   library.previous?'恢复上次切换前的未连接状态和配置。':'重新载入已保存的默认选择。'
  if(await confirmationDialog('restoreExit','恢复上次配置？',detail,'恢复')!=='confirm')return
 }
 if(action==='saveChoice'&&await confirmationDialog('saveExitChoice','保存这个出口选择？',
  [exitDraft.useStatic?exitProfile()?.server:'不使用静态 IP',exitDraft.relay].filter(Boolean).join(' · ')+'。点击开始连接后生效。','保存选择')!=='confirm')return
 if(action==='selectSubscription'){
  if(exitDraft.subscription===(source?.id||''))return
  if(exitRunning()&&await confirmationDialog('switchExitSubscription','切换机场订阅？',
   `${source?`切换到「${source.name}」`:'切换为不使用中转'}，保留当前静态出口和直连规则。`,'切换')!=='confirm')return
 }
 if(action==='clearFilters'){
  exitQuery=''
  exitFilter='all'
  exitHost.querySelector('[name=exitQuery]').value=''
  paintExitLibrary()
  return
 }
 if(action==='purge'){
  const ids=expiredExitIDs()
  if(!ids.size||await confirmationDialog('purgeExits','清理已过期的静态 IP？',`删除 ${ids.size} 条已过期的静态 IP 及其密码。保留当前选择和已保存的出口。`,'全部删除')!=='confirm')return
  if(await writeStaticExit(data=>({...data,exits:data.exits.filter(row=>!ids.has(row.id)),
   previous:ids.has(data.previous?.connection.exit)?undefined:data.previous})))drawStaticExit()
  return
 }
 if(action==='filter'||action==='sort'){
  if(action==='filter')exitFilter=id
  else{
   exitSortDescending=exitSort===id&&!exitSortDescending
   exitSort=id
  }
  paintExitLibrary()
  Array.from(exitHost.querySelectorAll(`[data-act="exit:${action}"]`)).find(button=>button.dataset.id===id)?.focus({preventScroll:true})
  return
 }
 if(action==='bypass'){
  dialog('直连白名单',`<div class="exitEditor exitBypassEditor">
   <p class="hint" id="exitBypassDescription">每行一个域名、网址、IP/网段或应用。命中的流量用本机网络直连，不经静态 IP 和中转节点。</p>
   <textarea id="exitBypassText" aria-label="直连白名单条目" aria-describedby="exitBypassDescription exitBypassHint" rows="10" spellcheck="false" autocapitalize="off" autocomplete="off">${esc(exitBypassLines(exitDefaultDraft()))}</textarea>
   <p class="hint" id="exitBypassHint">例：example.com（含所有子域名）、https://a.example.com/path、203.0.113.5、203.0.113.0/24；通配符 api*.example.com（* 任意字符，? 单个字符，沿用默认 DNS 策略）。应用包内的进程在系统级 TUN 下均可直连，域名解析无法按应用区分。已连接时保存会立即重新应用并验证。</p>
   <p class="exitFormError" role="alert" hidden></p>
  </div>`,'exit:saveBypass','保存',`<button type="button" class="outline" data-act="exit:addBypassApp">添加应用…</button><span class="exitBypassCount" aria-live="polite"></span>`,'exitBypassDialog')
  const form=$('#dialog'),editor=form.querySelector('#exitBypassText')
  editor.addEventListener('input',()=>paintExitBypassEditor(form))
  paintExitBypassEditor(form)
  editor.focus()
  return
 }
 if(action==='subscription'&&source)return exitSubscriptionDialog(source)
 if(action==='profile')return exitProfileDialog(profile)
 if(action==='removesubscription'||action==='removeprofile'){
  const row=source||profile
  if(profile&&exitRunning()&&exitDefaultDraft().useStatic&&profile.id===library.connection.exit)throw Error('请先断开连接或切换到其他静态 IP。')
  if(source&&exitRunning()&&source.id===library.connection.subscription)throw Error('请先断开连接或切换到其他订阅，再删除当前订阅。')
  if(!row||await confirmationDialog('removeExit','移除记录',`移除「${row.name}」？`,'移除')!=='confirm')return
  const subscriptions=library.subscriptions.filter(item=>item.id!==id)
  let connection=library.connection
  if(source&&connection.subscription===id)connection=subscriptionSelection(subscriptions[0],connection)
  if(profile&&connection.exit===id)connection={...connection,exit:'',useStatic:false}
  const previous=library.previous
  const forget=previous&&(previous.connection.subscription===id||previous.connection.exit===id)
  if(await writeStaticExit(data=>({...data,previous:forget?undefined:previous,connection,subscriptions,exits:data.exits.filter(item=>item.id!==id)}))){
   if(source){exitLatencies.delete(id);exitMeasuredAt.delete(id)}
   if(source&&!exitDraft.subscription)exitDraft=exitDraftFrom(connection)
   drawStaticExit()
  }
  return
 }
 const form=$('#dialog')
 const requestedEnabled=!!el?.checked
 exitWorking=action
 clearTimeout(exitPoll)
 form?.setAttribute('aria-busy','true')
 if(form)form.querySelector('[type=submit]').disabled=true
 const bypassEditor=['addBypassApp','saveBypass'].includes(action)?form?.querySelector('#exitBypassText'):null
 if(bypassEditor){
  bypassEditor.readOnly=true
  form.querySelector('[data-act="exit:addBypassApp"]').disabled=true
  form.querySelector('.exitFormError').hidden=true
 }
 paintExitStatus()
 let saved=false,redraw=false
 try{
  await exitStatusPending?.catch(()=>{})
  const reuseBatch=action==='autoRelay'&&exitLatencyJob?.sendsReady&&sameExitMeasurement(exitSource(),'')&&!recentExitRelay(exitSource())
  if(exitLatencyJob&&!reuseBatch&&['chooseCore','connect','disconnect','autoRelay','selectSubscription','selectProfile','routingSetting','saveBypass','refresh','saveSubscription','importVerge','importCurrent','restore'].includes(action)){
   await exitNative('cancelLatency')
   exitLatencyJob=null
  }
  switch(action){
   case 'restore':
    await restoreExitConfiguration(library)
    redraw=true
    break
   case 'installNetworkService':
    if(exitStatus.serviceInstalled===true&&!exitStatus.serviceNeedsUpdate)break
    await installExitService()
    exitPrewarmKey=''
    notify('网络服务已安装')
    break
   case 'chooseCore':
    exitStatus={...exitStatus,...await exitNative(action)}
    break
   case 'saveChoice':case 'connect':{
    const draft=exitDraftFrom(exitDraft)
    if(draft.subscription&&draft.relay)draft.relays={...draft.relays,[draft.subscription]:draft.relay}
    try{
     exitRoute(draft,library)
     if(await applyExitSelection(draft,library.subscriptions,action==='connect')){
      // Keep the picker, search and scrolled lists mounted for route-only updates.
      redraw=draft.exit!==library.connection.exit||draft.useStatic!==(library.connection.useStatic??!!library.connection.exit)
      exitDraft=draft
     }
    }catch(error){
     if(exitRunning()){
      exitDraft=exitDefaultDraft()
      cleanExitDraft(exitLibrary())
      redraw=true
     }
     throw error
    }
    break
   }
   case 'autoRelay':{
    const current=exitSource()
    if(!current?.nodes.length)throw Error('当前订阅没有可用节点。')
    const relay=await fastestExitRelay(current)
    if(relay===undefined)break
    if(!relay)throw Error('没有测速成功的节点，已保留原选择。')
    if(relay!==exitDraft.relay){
     const draft=subscriptionSelection(current,exitDraft,relay)
     if(exitRunning()&&!await applyExitSelection(draft))break
     exitDraft=draft
     redraw=true
    }
    notify('已自动选择：'+relay)
    break
   }
   case 'selectSubscription':{
    const relay=await selectSubscriptionRelay(source)
    if(relay===undefined)break
    if(source&&!relay&&exitRunning())throw Error('新订阅没有测速成功的节点，已保留当前线路。')
    const nextDraft=subscriptionSelection(source,exitDraft,relay)
    const draft={...exitDefaultDraft(),subscription:nextDraft.subscription,relay,relays:nextDraft.relays}
    if(await applyExitSelection(draft)){
     exitDraft=exitRunning()?draft:nextDraft
     redraw=true
     if(source&&!relay)notify('未找到测速成功的节点，请在下拉框手动选择。',true)
    }
    break
   }
   case 'selectProfile':{
    if(!profile||(exitDraft.useStatic&&profile.id===exitDraft.exit))break
    if(exitAvailability(profile)==='expired')throw Error('静态 IP 已过期，续费后请先编辑到期时间。')
    const draft={...(exitRunning()?exitDefaultDraft():exitDraft),exit:profile.id,useStatic:true}
    if(!exitRunning()||await applyExitSelection(draft)){exitDraft=draft;redraw=true}
    break
   }
   case 'routingSetting':{
    const draft={...(exitRunning()?exitDefaultDraft():exitDraft)}
    redraw=true
    if(el.name==='useStatic'){
     draft.useStatic=requestedEnabled
     if(requestedEnabled){
      const usable=library.exits.filter(row=>exitAvailability(row)!=='expired')
      const visible=exitHost.querySelector('.exitSelectProfile:not(:disabled)')?.dataset.id
      const chosen=[draft.exit,library.connection.exit,visible].map(id=>usable.find(row=>row.id===id)).find(Boolean)||usable[0]
      if(!chosen)throw Error('请先在静态 IP 库添加可用的出口。')
      draft.exit=chosen.id
     }
     if(!exitRunning()){exitDraft=draft;break}
    }else{
     draft.chinaDirect=!requestedEnabled
     if(!draft.useStatic&&exitRunning()){
      if(await writeStaticExit(data=>({...data,connection:{...data.connection,chinaDirect:draft.chinaDirect}}))){
       exitDraft=draft
       if(exitRunning())appliedExitDraft=exitConfigurationKey(draft)
      }
      break
     }
    }
    if(exitRunning()){
     if(await applyExitSelection(draft))exitDraft=draft
    }else if(await writeStaticExit(data=>({...data,connection:{...data.connection,chinaDirect:draft.chinaDirect}}))){
     exitDraft=draft
    }
    break
   }
   case 'disconnect':case 'verify':
    exitStatus=await exitNative(action)
    if(action==='disconnect'&&library.pending)await writeStaticExit(data=>({...data,pending:undefined}))
    break
   case 'addBypassApp':{
    if(!bypassEditor)break
    const choice=await exitNative('chooseBypassApplication')
    const paths=choice.paths||(choice.path?[choice.path]:[])
    const existing=new Set(exitBypassEntries(bypassEditor.value).map(value=>value.startsWith('/')?value.replace(/\/+$/,''):value))
    const added=[...new Set(paths)].filter(path=>!existing.has(path))
    if(added.length){
     const text=bypassEditor.value
     bypassEditor.value=text+(text&&!text.endsWith('\n')?'\n':'')+added.join('\n')
     paintExitBypassEditor(form)
    }
    break
   }
   case 'saveBypass':{
    const {bypass,apps}=await exitNative('normalizeBypass',normalizeExitBypass(bypassEditor.value))
    const current=exitDefaultDraft(),next={...current,bypass,apps}
    if(exitConfigurationKey(current)!==exitConfigurationKey(next)){
     if(!await applyExitSelection(next))throw Error('白名单保存失败，请重试。')
    }
    Object.assign(exitDraft,{bypass,apps})
    notify(`已保存直连白名单（${exitBypassEntries(exitBypassLines(next)).length} 条）`)
    redraw=saved=true
    break
   }
   case 'followTimezone':{
    const enabled=requestedEnabled
    const previous=!!exitDraft.followTimezone
    if(enabled&&exitRunning()&&exitStatus.serviceInstalled===false)throw Error('请先安装网络服务。')
    exitStatus=await exitNative('timezone',{enabled})
    if(enabled&&exitRunning()&&exitStatus.timezoneWarning){
     const warning=exitStatus.timezoneWarning
     exitStatus=await exitNative('timezone',{enabled:false})
     notify(warning,true)
     break
    }
    if(!await writeStaticExit(data=>({...data,connection:{...data.connection,followTimezone:enabled}}))){
     exitStatus=await exitNative('timezone',{enabled:previous})
     break
    }
    exitDraft.followTimezone=enabled
    if(exitStatus.timezoneWarning)notify(exitStatus.timezoneWarning,true)
    break
   }
   case 'chromeLanguage':{
    exitStatus=await exitNative('chromeLanguage',{enabled:requestedEnabled})
    const message=requestedEnabled?'Chrome 已设为英文':'Chrome 已恢复原语言'
    if(exitStatus.chromeReopened===false)notify(message+'，请手动重新打开 Chrome',true)
    else notify(message+(exitStatus.chromeReopened?'，已重新打开':'，下次启动时生效'))
    break
   }
   case 'testNode':case 'testAll':
    await startExitLatency(action==='testNode'?exitDraft.relay:'')
    break
   case 'cancelLatency':
    if(exitLatencyJob)await exitNative('cancelLatency')
    exitLatencyJob=null
    break
   case 'saveSubscriptionLink':case 'importSubscription':{
    const fromFile=action==='importSubscription'
    const url=fromFile?'':$('#exitSourceURL').value.trim()
    if(!fromFile&&!subscriptionLinkValid(url))throw Error('请填写有效的 HTTP 或 HTTPS 订阅链接。')
    const patch=await exitNative('subscription',fromFile?{text:await exitFile(el),filename:el.name}:{url})
    const row={...updateExitUsage(patch,patch.usage),formatVersion:exitSubscriptionVersion,id:uuid(),name:patch.name||'新订阅',url,updated:new Date().toISOString()}
    const selectingFirst=!exitRunning()&&library.subscriptions.length===0
    const connection=selectingFirst?subscriptionSelection(row,exitDraft):library.connection
    saved=await writeStaticExit(data=>({...data,connection,subscriptions:[...data.subscriptions,row]}))
    if(saved){
     if(selectingFirst)exitDraft=exitDraftFrom(connection)
     redraw=true
     notify(fromFile?'已导入本地订阅':'已添加机场订阅')
    }
    break
   }
   case 'refreshUsage':{
    if(!source?.url)break
    let quota
    try{({usage:quota}=await exitNative('subscriptionUsage',{url:source.url}))}catch(error){report(error)}
    const row=updateExitUsage(source,quota)
    redraw=await writeStaticExit(data=>({...data,subscriptions:data.subscriptions.map(item=>item.id===row.id?row:item)}))
    if(redraw&&quota)notify('已刷新套餐用量')
    else if(redraw&&row.usageStale)notify('已保留上次的套餐用量')
    break
   }
   case 'saveSubscription':case 'refresh':{
    const refreshing=action==='refresh'
    if(!source)break
    if(refreshing&&!source?.url)break
    const file=refreshing?null:$('#exitSourceFile').files[0]
    const enteredURL=refreshing?source.url:$('#exitSourceURL').value.trim()
    const url=file?'':enteredURL||source?.url||''
    const name=refreshing?source.name:$('#exitSourceName').value.trim()
    if(!name)throw Error('请填写订阅名称。')
    const changingNodes=!!(file||refreshing||(enteredURL&&enteredURL!==source.url))
    const patch=changingNodes?await exitNative('subscription',{url,text:await exitFile(file)}):source
    const row={...source,...patch,id:source.id,name,url,updated:changingNodes?new Date().toISOString():source.updated}
    if(changingNodes)Object.assign(row,updateExitUsage({...row,usage:file?undefined:source.usage},patch.usage),{formatVersion:exitSubscriptionVersion})
    const subscriptions=library.subscriptions.map(item=>item.id===row.id?row:item)
    if(changingNodes&&exitRunning()&&library.connection.subscription===row.id){
     const draft=exitDefaultDraft()
     if(!row.nodes.some(node=>node.name===draft.relay))throw Error('新订阅缺少正在使用的中转节点，已保留旧订阅。请先切换节点或断开连接。')
     saved=await applyExitSelection(draft,subscriptions,true)
    }else{
     let connection=library.connection
     if(changingNodes&&connection.subscription===row.id&&!row.nodes.some(node=>node.name===connection.relay)){
      connection=subscriptionSelection(row,{...connection,relay:''})
     }
     saved=await writeStaticExit(data=>({...data,connection,subscriptions}))
     if(saved&&exitDraft.subscription===row.id&&!exitDraft.relay)exitDraft=subscriptionSelection(row,exitDraft)
    }
    if(saved&&changingNodes){
     exitPrewarmKey=''
     exitLatencies.delete(row.id)
     exitMeasuredAt.delete(row.id)
     if(exitUpgradeWarning===row.id)exitUpgradeWarning=''
     if(refreshing)notify('已更新订阅节点')
    }
    redraw=saved
    break
   }
   case 'importVerge':{
    const files={}
    let size=0
    for(const file of el){
     const path=file.webkitRelativePath.split('/').slice(1).join('/')
     if(!/^(profiles\.yaml|profiles\/[^/]+\.ya?ml)$/i.test(path))continue
     size+=file.size
     if(size>16*1024*1024)throw Error('Clash Verge 的 YAML 文件合计超过 16 MB。')
     files[path]=await exitFile(file)
    }
    const imported=await exitNative('importVerge',{files})
    const subscriptions=[...library.subscriptions]
    const {subscription,relay,relays}=library.connection
    const selection={subscription,relay,relays:{...relays}}
    for(const row of imported.subscriptions){
     let index=subscriptions.findIndex(item=>item.vergeID===row.vergeID||(row.url&&item.url===row.url))
     if(index<0)index=subscriptions.push({...row,formatVersion:exitSubscriptionVersion,usageStale:!!row.usage,id:uuid()})-1
     const existing=subscriptions[index]
     if(!existing.usage&&row.usage)subscriptions[index]={...existing,usage:row.usage,usageStale:true,usageUpdated:row.updated}
     const relay=existing.nodes.some(node=>node.name===row.relay)?row.relay:existing.nodes[0]?.name||''
     selection.relays[existing.id]=relay
     if(row.vergeID===imported.current||!selection.subscription)selection.subscription=existing.id
    }
    if(selection.relays[selection.subscription])selection.relay=selection.relays[selection.subscription]
    saved=await writeStaticExit(data=>({...data,subscriptions,connection:{...data.connection,...selection}}))
    if(saved){
     exitDraft={...exitDraft,...selection}
     cleanExitDraft(exitLibrary())
     const added=subscriptions.length-library.subscriptions.length
     notify(added?`已迁移 ${added} 个订阅`:'订阅已存在，已保留原订阅')
    }
    redraw=saved
    break
   }
   case 'importCurrent':{
    const row=await exitNative('importCurrent',{text:await exitFile(el)})
    const exits=[...library.exits]
    const index=exits.findIndex(item=>item.server.toLowerCase()===row.server.toLowerCase()&&item.port===row.port&&item.username===row.username)
    if(index<0)exits.push({...row,id:uuid()})
    else exits[index]={...exits[index],password:row.password,protocol:row.protocol}
    const selection={exit:exits[index<0?exits.length-1:index].id,useStatic:true}
    saved=await writeStaticExit(data=>({...data,exits,connection:{...data.connection,...selection}}))
    if(saved){
     exitDraft={...exitDraft,...selection}
     notify(index<0?'已导入静态 IP':'已更新静态 IP')
    }
    redraw=saved
    break
   }
   case 'saveProfile':{
    const server=$('#exitServer').value.trim(),port=Number($('#exitPort').value),username=$('#exitUser').value
    const protocol=$('#exitProtocol').value
    const sameEndpoint=server===profile?.server&&port===profile.port&&username===profile.username&&protocol===(profile.protocol||'socks5')
    const raw={name:$('#exitName').value,server,port,protocol,username,password:$('#exitPassword').value||(sameEndpoint?profile.password:''),
     expected:$('#exitExpected').value,expires:$('#exitExpires').value}
    if(profile?.password&&!sameEndpoint&&!raw.password&&username)throw Error('地址、协议或账号已变化，请重新输入对应的密码。')
    const row={...await exitNative('validateExit',{exit:raw}),id:profile?.id||uuid()}
    saved=await writeStaticExit(data=>({...data,exits:profile?data.exits.map(item=>item.id===row.id?row:item):[...data.exits,row]}))
    if(saved&&row.id===library.connection.exit)appliedExitDraft=undefined
    if(saved&&row.id===exitDraft.exit)exitPrewarmKey=''
    redraw=saved
    break
   }
   case 'importCSV':{
    const rows=await exitNative('csv',{text:await exitFile(el)})
    const exits=mergeExitCSV(library.exits,rows)
    saved=await writeStaticExit(data=>({...data,exits}))
    if(saved){
     if(library.exits.some((row,i)=>row.id===library.connection.exit&&exits[i]!==row))appliedExitDraft=undefined
     exitPrewarmKey=''
     exitQuery=''
     exitFilter='all'
     redraw=true
     notify(`已导入或更新 ${rows.length} 条静态 IP，协议按 SOCKS5 保存。`)
    }
    break
   }
  }
 }catch(error){
  if(!['saveSubscriptionLink','saveBypass','addBypassApp'].includes(action)||!form?.isConnected)throw error
  const notice=form.querySelector('.exitFormError')
  notice.textContent=error.message||'操作失败，请重试。'
  notice.hidden=false
 }finally{
  exitWorking=''
  form?.removeAttribute('aria-busy')
  if(form)form.querySelector('[type=submit]').disabled=action==='saveSubscriptionLink'&&!subscriptionLinkValid(form.querySelector('#exitSourceURL').value)
  if(bypassEditor){
   bypassEditor.readOnly=false
   form.querySelector('[data-act="exit:addBypassApp"]').disabled=false
  }
  if(saved&&form&&form===$('#dialog'))dismiss(false)
  if(redraw)drawStaticExit()
  else paintExitStatus()
  refreshExitStatus()
  if((saved&&action==='saveSubscriptionLink')||action==='importSubscription')focusExitAddButton()
  if(action==='routingSetting'&&exitHost?.isConnected)exitHost.querySelector(`[name=${el.name}]`)?.focus({preventScroll:true})
 }
}
