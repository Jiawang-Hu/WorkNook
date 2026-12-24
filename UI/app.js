'use strict'
const $=s=>document.querySelector(s), $$=s=>Array.from(document.querySelectorAll(s))
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;")
const native=(action,value='',data={})=>{
 const request={...data,action,value}
 return window.worknookDesktop?window.worknookDesktop.request(request):window.webkit.messageHandlers.desktop.postMessage(request)
}
const uuid=()=>crypto.randomUUID()
const names={dashboard:'驾驶舱',mail:'邮箱',account:'账号',project:'项目',todo:'待办事项',note:'备忘录',staticExit:'静态出口'}
const moduleTitle=id=>names[id]+(['mail','account','project'].includes(id)?'管理':'')
const providers={
 'Gmail':'https://mail.google.com/', 'Outlook':'https://outlook.live.com/mail/',
 'iCloud':'https://www.icloud.com/mail/', 'Microsoft 365':'https://outlook.office.com/mail/',
 'QQ 邮箱':'https://mail.qq.com/'
}
function notify(msg,error=false){
 clearTimeout(timeout)
 $('#toast').innerHTML=icon(error?'close':'check',17)+esc(msg)
 $('#toast').className=error?'show error':'show'
 timeout=setTimeout(()=>$('#toast').className='',error?4500:1900)
}
const button=(act,ic,label,cl='',size=18,attr='')=>`<button type="button" class="ib ${cl}" data-act="${act}" title="${esc(label)}" aria-label="${esc(label)}" ${attr}>${icon(ic,size)}</button>`
const passwordMask='••••••••••••'
function showDetailPassword(password=''){
 const secret=$('#secret'),eye=$('[data-act="reveal"]')
 if(!secret||!eye)return
 secret.textContent=password||passwordMask
 secret.dataset.visible=password?'yes':''
 eye.innerHTML=icon(password?'eyeOff':'eye',19)
 eye.title=password?'隐藏密码':'显示密码'
 eye.setAttribute('aria-label',eye.title)
}
function conceal(){
 clearTimeout(maskTimer)
 showDetailPassword()
 if($('#pass')){ $('#pass').type='password'; $('[data-act=formEye]').innerHTML=icon('eye') }
}
const input=(id,label,value='',placeholder='',attr='',maxLength=240)=>`<label class="control">${label}<input id="${id}" name="${id}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${maxLength?`maxlength="${maxLength}" `:''}autocomplete="off" ${attr}></label>`
function options(values,value){
 return values.map(x=>`<option ${x===value?'selected':''}>${esc(x)}</option>`).join('')
}
function checkedURL(raw){
 raw=raw.trim()
 if(!raw)return ''
 // A port after a bare hostname is not a scheme.
 const hasScheme=/^[a-z][a-z\d+.-]*:/i.test(raw)&&!/^[^:/?#]+:\d+(?:[/?#]|$)/.test(raw)
 const address=hasScheme?raw:'https:'+(raw.startsWith('//')?'':'//')+raw
 if(!/^https?:\/\/[^/\\?#]/i.test(address))throw Error()
 const url=new URL(address)
 if(!url.hostname||url.username||url.password)throw Error()
 return url.href
}

const providerFor=url=>Object.keys(providers).find(p=>providers[p]===url)||'自定义'
const mailServices=Object.fromEntries(Object.entries(providers).map(([name,url])=>[new URL(url).hostname,name]))
const defaultDomains={Gmail:'gmail.com',Outlook:'outlook.com',iCloud:'icloud.com','QQ 邮箱':'qq.com'}
function mailProvider(user){
 const at=user.indexOf('@')
 if(at<1)return
 const domain=user.slice(at+1).toLowerCase()
 if(['hotmail.com','live.com','msn.com'].includes(domain))return 'Outlook'
 if(['me.com','mac.com'].includes(domain))return 'iCloud'
 if(domain==='googlemail.com')return 'Gmail'
 return Object.keys(defaultDomains).find(name=>defaultDomains[name]===domain)
}
const mailLoginURL=user=>providers[mailProvider(user)]||''
function validMailAddress(user){
 if(!user||user.length>240||!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(user))return false
 const input=document.createElement('input')
 input.type='email'
 input.value=user
 return input.validity.valid
}
function validMailLogin(user){
 return typeof user==='string'&&/^[^\s\x00-\x1f\x7f]{1,240}$/.test(user)&&
   (!user.includes('@')||validMailAddress(user))
}
function outlookInternalAddress(value){
 return typeof value==='string'&&/^outlook_[a-z0-9]{8,}(?:@outlook\.com)?$/i.test(value.trim())
}
function mailLabel(r){
 const host=r.url?new URL(r.url).hostname:''
 const service=mailServices[host]||host||r.user?.split('@')[1]?.toLowerCase()||'其他邮箱'
 const name=r.name?.trim()||''
 // Older entries used "Gmail 1", the service name, or the address prefix.
 const automatic=[service,host].some(base=>name===base||
   (name.startsWith(base)&&/^\s*\d+$/.test(name.slice(base.length))))
 const namedAddress=/^[^@\s]+@[^@\s]+$/.test(name)?name:''
 const rawAccount=r.user?.trim()||namedAddress
 const internal=!r.loginInput&&['Outlook','Microsoft 365'].includes(service)&&outlookInternalAddress(rawAccount)
 const login=internal?'':rawAccount
 const account=r.loginInput||login
 const address=/^[^@\s]+@[^@\s]+$/.test(login)?login:''
 const domain=address.split('@')[1]
 const alias=automatic||[rawAccount,rawAccount.split('@')[0],account,r.detectedAccount||''].some(x=>x.toLowerCase()===name.toLowerCase())?'':name
 let subtitle=service
 if(alias&&account)subtitle=account
 else if(host&&domain&&domain.toLowerCase()!==(defaultDomains[service]||host))subtitle=service+' · '+domain
 if(!alias&&!account){
   const stamp=r.updated?new Date(r.updated).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):''
   subtitle=stamp?'待标记 · '+stamp:'待补充账号'
 }
 const title=alias||account||service
 return {title,subtitle,alias,account,address,login,service,hint:account||[title,subtitle].join(' · ')}
}
let db,appVersion,section='dashboard',selection={},formItem,timeout,maskTimer,busy=false,webID=null
const items=()=>section==='todo'?(db.todos||[]):db.items.filter(r=>r.type===section)
const current=()=>items().find(r=>r.id===selection[section])
const report=e=>notify(e.message||'操作未完成',true)
const addText=()=>section==='todo'?'新建待办':section==='project'?'新建项目':'添加'+names[section]

let warmGeneration=0
const isBrowserEntry=r=>r?.type==='mail'||r?.type==='project'
function restoreTabs(recent){
 const restored=new Map()
 for(const r of db.items){
  if(!isBrowserEntry(r)||!r.url||tabsFor(r.id).length||
     !Object.hasOwn(recent.open,r.id))continue
  const tab=addTab(r)
  tab.selected=recent.open[r.id]
  restored.set(r.id,tab)
 }
 return restored
}
async function warmPages(recent,restored=restoreTabs(recent)){
 const generation=++warmGeneration
 const eligible=r=>isBrowserEntry(r)&&r.url&&r.id!==webID
 const entries=db.items.filter(r=>eligible(r)&&(restored.has(r.id)||!tabsFor(r.id).length))
 const mail=entries.filter(r=>r.type==='mail'&&restored.has(r.id)).map(r=>r.id)
 const mailboxes=[...new Set([...recent.mail.filter(id=>mail.includes(id)),...mail])]
 function sites(type){
  const ids=entries.filter(r=>r.type===type&&restored.has(r.id)).map(r=>r.id)
  const last=ids.indexOf(recent[type])
  if(last>0)ids.unshift(...ids.splice(last,1))
  return ids
 }
 const groups=[mailboxes,sites('project')]
 // Restore live tabs first. Native code ranks the remaining saved IDs.
 const byID=new Map(entries.map(r=>[r.id,r]))
 const pages=[],connections=[]
 for(let i=0;i<Math.max(...groups.map(group=>group.length));i++){
  for(const group of groups){
   const entry=byID.get(group[i])
   if(!entry)continue
   if(entry.type!=='mail'&&/[?#]/.test(entry.url))connections.push(entry.id)
   else pages.push(entry.id)
   byID.delete(entry.id)
  }
 }
 connections.push(...byID.keys())
 const available=(id,live)=>{
  const entry=live.get(id),tab=restored.get(id)
  return entry&&eligible(entry)&&(tab?tabsFor(id).includes(tab):!tabsFor(id).length)
 }
 if(pages.length&&generation===warmGeneration){
  const live=new Map(db.items.map(r=>[r.id,r]))
  const results=await Promise.all(pages.filter(id=>available(id,live)).map(id=>{
   const entry=live.get(id)
   return native('warmPage',id,{kind:entry.type,url:entry.url}).catch(()=>null)
  }))
  if(results.includes('stop'))return
 }
 if(connections.length&&generation===warmGeneration){
  const live=new Map(db.items.map(r=>[r.id,r]))
  await native('preconnect','',{ids:connections.filter(id=>available(id,live))})
 }
}
async function init(){
 try{
  const data=await native('load')
  db=data?JSON.parse(data):{items:[]}
  // Retired examples never enter the workspace, even if once enabled.
  db.items=db.items.filter(r=>!r.sample)
  assignProjectIcons(projectRecords())
  delete db.showSamples
  // Drop obsolete preferences on the next regular save.
  delete db.idle
  delete db.onLaunch
  delete db.accountAutofill
  for(const item of db.items)if(item.type==='mail'){
   delete item.engine
   delete item.restore
  }
  const missing=missingAccountMailboxes(db.items)
  if(missing.length)await commit(()=>addAccountMailboxes(missing),{keepDialog:true})
  const [recent,version]=await Promise.all([native('recentPages'),native('appVersion').catch(()=>null)])
  appVersion=version
  selection.mail=recent.lastMail
  selection.account=recent.lastAccount
  const restored=restoreTabs(recent)
  render()
  warmPages(recent,restored).catch(()=>{})
  if(db.staticExit)monitorStaticExit()
  if(typeof mountMemo==='function'){
   native('memoCloud','resume').then(status=>{if(status?.resume&&!memoWorkspace)return mountMemo()}).catch(()=>{})
  }
 }catch(e){
  $('#root').innerHTML=`<div class="center blank">${esc(e.message)}<button class="outline" data-act="retry">重试</button></div>`
 }
}
let compact=false,newMailboxID=null,checkingUpdate=false
const updateCheckLabel=()=>checkingUpdate?'正在检查…':'检查更新'
function sidebar(){
 const entries=Object.keys(names).map((id,i)=>{
  const title=moduleTitle(id)
  const shortcut=id==='note'?6:id==='staticExit'?5:i
  return `<button class="module" data-act="nav" data-id="${id}" aria-label="${title}" aria-current="${section===id?'page':'false'}" title="${title}  ${window.worknookDesktop?'Ctrl+':'⌘'}${shortcut}">
   ${icon(id==='mail'&&section===id?'mailFilled':id,20)}<span>${title}</span></button>`
 }).join('')
 return `<aside class="sidebar">
  <div class="lights">${button('panel','panel',compact?'展开侧栏':'收起侧栏','',18)}</div>
  <div class="brand" title="WorkNook">${brandLogo}<span>WorkNook</span></div>
  <nav aria-label="功能导航">${entries}</nav>
  <button type="button" class="module settings" data-act="settings" aria-label="设置" title="设置  ⌘,">${icon('settings',19)}<span>设置</span></button>
 </aside>`
}
function setCheckingUpdate(checking){
 checkingUpdate=checking
 for(const control of $$('[data-act="checkForUpdates"]')){
  control.disabled=checking
  control.setAttribute('aria-busy',String(checking))
  control.querySelector('span').textContent=updateCheckLabel()
 }
}
const descriptions={
 mail:'统一管理多个邮箱，快速切换与登录',
 account:'按网站整理账号，快速查找登录信息'
}
function category(r){
 if(r.type==='mail')return mailLabel(r).service
 if(r.type==='account')return accountLabel(r).service
 return projectOwner(r)
}
function toolbar(rows){
 const name=names[section]
 const filterLabel={mail:'按邮箱服务商筛选',account:'按网站筛选',project:'按项目归属筛选',todo:'按关联项目筛选'}[section]
 const available=new Set(section==='todo'?[]:rows.map(category))
 const categories=section==='project'?projectOwners.filter(owner=>available.has(owner)):[...available]
 const placeholder={mail:'搜索别名或邮箱地址',account:'搜索账号、邮箱或网站',project:'搜索项目名称或域名',todo:'搜索任务名称'}[section]
 return `<header>
  <div class="titleLine"><h2>${icon(section,24)}${moduleTitle(section)}</h2>
   <button data-act="new" class="primary" title="${addText()}  ⌘N">${icon('plus',18)}${addText()}</button>
  </div>
  ${descriptions[section]?`<p>${descriptions[section]}</p>`:''}
  <div class="searchBox">
   <label class="search">${icon('search',18)}<input type="search" id="q" autocomplete="off" spellcheck="false" aria-label="搜索${name}" title="搜索${name}  ⌘K" placeholder="${placeholder}…"></label>
   <div class="filter" ${section==='project'&&categories.length<2?'hidden':''}>
    <button id="filterButton" type="button" title="${filterLabel}" aria-label="${filterLabel}" data-label="${filterLabel}" aria-haspopup="menu" aria-expanded="false" aria-controls="filterMenu">${icon('filter',19)}</button>
    <select id="filter" hidden><option value="">全部${section==='todo'?'项目':name}</option>${section==='todo'?todoProjectOptions():options(categories,'')}</select>
    <div id="filterMenu" role="menu" aria-label="${filterLabel}" hidden></div>
   </div>
  </div>
  <button class="applied" data-act="clearFilter" hidden title="清除筛选"><span></span>${icon('close',14)}</button>
  ${section==='todo'?todoToolbar():''}
 </header>`
}
function emptyView(){
 if(section==='mail')return `<main class="empty">${mailboxForm(true)}</main>`
 return `<main class="empty"><div class="welcome sheet">
  <div class="emptyIcon">${icon(section,34)}</div><h1>还没有${names[section]}</h1>
  <p>${section==='account'?'添加常用网站的账号和密码，按网站分组管理。':'创建第一个项目，记录归属、域名和备注。'}</p>
  <button data-act="new" class="primary">${icon('plus',18)}${addText()}</button>
 </div></main>`
}
function mailboxForm(first=false){
 const cards=Object.entries(providers).map(([name,url])=>`
  <button type="button" class="provider" data-act="provider" data-id="${esc(name)}" aria-pressed="false">
   ${logo({type:'mail',name,url},28)}${esc(name)}
  </button>`).join('')
 return `<form class="mailboxForm ${first?'first sheet':'dialog'}" ${first?'id="first"':'id="dialog" role="dialog" aria-modal="true"'} aria-label="添加邮箱">
  ${first?'<div class="intro"><div class="emptyIcon">'+icon('mail',30)+'</div><div><h1>添加邮箱</h1><p>输入邮箱地址，或选择邮箱类型</p></div></div>':'<h2>添加邮箱</h2>'}
  <div class="providers" role="group" aria-label="邮箱类型">${cards}
   <button class="provider custom" data-act="provider" data-id="custom" type="button" aria-pressed="false"><span class="logo">${icon('globe',19)}</span>其他邮箱</button>
  </div>
  <div id="customURL" hidden>${input('url','网页登录网址（选填）','','mail.example.com','spellcheck="false" disabled',null)}</div>
  <label class="control"><span id="mailboxAccountLabel">邮箱账号</span>
   <span class="fieldInput mailboxAddress">
    <input id="user" name="user" type="email" required placeholder="name@example.com" maxlength="240" autocomplete="off" spellcheck="false" autocapitalize="none" autocorrect="off" aria-labelledby="mailboxAccountLabel" aria-describedby="mailboxSuffix">
    <span class="mailboxSuffix" id="mailboxSuffix" aria-live="polite"></span>
   </span>
  </label>
  ${passwordField('邮箱密码（选填）','使用扫码或验证码登录时可留空')}
  <p class="loginHint">${icon('shield',16)}<span>账号和密码仅在本机加密保存。<span id="loginGuide"></span></span></p>
  <div class="foot">${first?'':'<div class="spacer"></div><button type="button" class="cancel" data-act="close">取消</button>'}
   <button type="submit" class="primary" disabled>保存</button>
  </div>
 </form>`
}
function chooseProvider(){
 if($('#first'))return $('.provider').focus()
 conceal()
 hideBrowser()
 $('#root').inert=true
 $('#overlay').innerHTML=`<div class="shade">${mailboxForm()}</div>`
 $('.provider').focus()
}
function clearFormError(){
 if($('#toast').classList.contains('error'))$('#toast').className=''
}
function mailboxSuffix(provider,account,preview=false){
 const domain=defaultDomains[provider]
 if(!domain||/[@\s]/.test(account))return ''
 if(provider==='QQ 邮箱'&&account){
  if(!/^[1-9]\d{0,11}$/.test(account)||(!preview&&account.length<5))return ''
 }
 return '@'+domain
}
function showMailboxSuffix(){
 const provider=$('.mailboxForm').dataset.provider
 const suffix=mailboxSuffix(provider,$('#user').value.trim(),true)
 const box=$('#mailboxSuffix')
 if(box.textContent!==suffix)box.textContent=suffix
}
function mailboxProvider(form,account){
 if(form.dataset.provider)return form.dataset.provider
 const detected=mailProvider(account)
 return detected&&validMailAddress(account)?detected:''
}
function updateMailboxForm(form){
 const account=$('#user').value.trim()
 const id=mailboxProvider(form,account)
 const custom=id==='custom',qq=id==='QQ 邮箱'
 for(const card of form.querySelectorAll('.provider'))card.setAttribute('aria-pressed',String(card.dataset.id===id))
 $('#customURL').hidden=!custom
 $('#url').disabled=!custom
 const domain=defaultDomains[form.dataset.provider]
 $('#user').type=domain?'text':'email'
 $('#user').placeholder=qq&&domain?'QQ 号或完整邮箱地址':domain?'用户名或完整邮箱地址':'name@example.com'
 showMailboxSuffix()
 const opens=!!providers[id]||(custom&&!!$('#url').value.trim())
 $('#loginGuide').textContent=!opens?'':qq?'保存数字 QQ 号和密码后，会优先打开账密登录。':custom?'自定义邮箱请从工具栏复制账号和密码。':
  id==='iCloud'?'点登录页输入框即可选择账号。':'换号登录成功后自动更新邮箱地址，原密码会清空。'
 const submit=form.querySelector('[type=submit]')
 const label=opens?'保存并打开登录页':'保存'
 if(submit.textContent!==label)submit.innerHTML=label+(opens?icon('arrow',18):'')
 submit.disabled=!account&&!form.dataset.provider
}
// A WebKit document can lose keyboard focus while still reporting the
// selected field as active. Only request native recovery for that mismatch.
let focusRequest=0
async function focusLocalField(field){
 const request=++focusRequest
 if(document.activeElement!==field)field.focus()
 if(document.hasFocus())return
 const ready=await native('restoreInput')
 if(!ready||request!==focusRequest||!field.isConnected)return
 if(document.activeElement===document.body)field.focus()
}
function selectProvider(el){
 clearFormError()
 const form=el.form
 const previous=mailboxProvider(form,$('#user').value.trim())
 if(previous&&previous!==el.dataset.id){
   $('#pass').value=''
   conceal()
 }
 form.dataset.provider=el.dataset.id
 updateMailboxForm(form)
 return focusLocalField($(el.dataset.id==='custom'?'#url':'#user'))
}
async function saveMailbox(){
 const form=$('.mailboxForm')
 const loginInput=$('#user').value.trim()
 const id=mailboxProvider(form,loginInput)
 let url=providers[id]||''
 if(id==='custom'){
   try{url=checkedURL($('#url').value)}
   catch{return notify('请填写有效的网页登录网址',true)}
 }
 const user=loginInput?loginInput+mailboxSuffix(id,loginInput):''
 if(!validMailAddress(user)){
   $('#user').focus()
   return notify(id==='QQ 邮箱'?'请填写 QQ 号或完整邮箱地址':'请填写完整邮箱地址',true)
 }
 const login=loginKey(user), {service}=mailLabel({url,user})
 const duplicate=db.items.some(r=>{
  if(r.type!=='mail'||r.sample||Boolean(r.url)!==Boolean(url))return false
  const label=mailLabel(r)
  return label.service===service&&loginKey(label.address)===login
 })
 if(duplicate&&!(await confirmDuplicate('mail',service,user)))return $('#user').focus()
 await addMailbox(url,user,$('#pass').value,loginInput)
}
function mailboxRecord(url,user,pass=''){
 return {id:uuid(),type:'mail',url,name:'',user,pass,updated:Date.now()}
}
async function addMailbox(url,user='',pass='',loginInput=user){
 // Complete a single address-only entry without breaking its website links.
 const {byAddress,duplicates}=accountMailboxes(),key=loginKey(user)
 const match=!duplicates.has(key)&&byAddress.get(key)
 const pending=url&&match&&!match.url&&db.items.find(item=>item.id===match.id&&item.type==='mail'&&!item.pass)
 const r=pending?{...pending,url,user,pass,updated:Date.now()}:mailboxRecord(url,user,pass)
 if(loginInput)r.loginInput=loginInput
 if(await commit(()=>{
   if(pending)db.items[db.items.indexOf(pending)]=r
   else db.items.unshift(r)
 })){
   selection.mail=r.id
   if(url){
    newMailboxID=r.id
    addTab(r)
   }
   await render()
 }
}
const searchQuery=()=>($('#q')?.value||'').trim().toLowerCase()
const collapsedGroups={mail:new Set(),project:new Set(),todo:new Set()}
function closeFilterMenu(restoreFocus=false){
 const trigger=$('#filterButton')
 if(!trigger||trigger.getAttribute('aria-expanded')!=='true')return false
 trigger.setAttribute('aria-expanded','false')
 $('#filterMenu').hidden=true
 if(restoreFocus)trigger.focus()
 return true
}
function mountFilter(){
 const control=$('.filter'),trigger=$('#filterButton'),filter=$('#filter'),menu=$('#filterMenu')
 function focusOption(option){
  option.focus({preventScroll:true})
  if(option===menu.firstElementChild)menu.scrollTop=0
  else if(option===menu.lastElementChild)menu.scrollTop=menu.scrollHeight
  else option.scrollIntoView({block:'nearest'})
 }
 function open(){
  menu.innerHTML=Array.from(filter.options,option=>`<button type="button" role="menuitemradio" tabindex="-1" data-value="${esc(option.value)}" aria-checked="${option.selected}" title="${esc(option.textContent)}"><span>${esc(option.textContent)}</span>${icon('check',16,'choiceCheck')}</button>`).join('')
  menu.hidden=false
  trigger.setAttribute('aria-expanded','true')
  focusOption(menu.children[filter.selectedIndex]||menu.firstElementChild)
 }
 trigger.onclick=()=>menu.hidden?open():closeFilterMenu(true)
 menu.onclick=e=>{
  const option=e.target.closest('[role=menuitemradio]')
  if(!option)return
  filter.value=option.dataset.value
  closeFilterMenu(true)
  list()
 }
 control.onfocusout=e=>{if(!control.contains(e.relatedTarget))closeFilterMenu()}
 control.onkeydown=e=>{
  if(e.isComposing||e.metaKey||e.ctrlKey||e.altKey)return
  if(e.key==='Escape'&&!menu.hidden)closeFilterMenu(true)
  else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   if(menu.hidden)open()
   else{
    const choices=Array.from(menu.children),index=choices.indexOf(document.activeElement)
    focusOption(choices[(index+choices.length+(e.key==='ArrowDown'?1:-1))%choices.length])
   }
  }else if((e.key==='Home'||e.key==='End')&&!menu.hidden){
   focusOption(e.key==='Home'?menu.firstElementChild:menu.lastElementChild)
  }else if(e.key==='Tab'&&!menu.hidden){closeFilterMenu(true);return}
  else return
  e.preventDefault()
  e.stopPropagation()
 }
}
function mailGroups(rows){
 const groups=new Map()
 for(const r of rows){
  const label=mailLabel(r)
  if(!groups.has(label.service))groups.set(label.service,[])
  groups.get(label.service).push({r,label})
 }
 return groups
}
function filteredRows(){
 const filter=$('#filter')?.value
 return filter?items().filter(r=>category(r)===filter):items()
}
function matchingMail(){
 const query=searchQuery(),q=loginAddress(query)||query
 const rows=filteredRows()
 if(!q)return rows
 return rows.filter(r=>{
   const label=mailLabel(r)
   return [label.alias,label.account,label.address].some(text=>text.toLowerCase().includes(q))
 })
}
function listed(){
 // The rendered list already knows the search, filter and group order.
 const byID=new Map(items().map(r=>[r.id,r]))
 const grouped=['project','todo'].includes(section)
 return $$('.entries .item').filter(el=>!grouped||!el.closest('[hidden]')).map(el=>byID.get(el.dataset.id)).filter(Boolean)
}
function rowMore(id,title,group=false){
 return button('rowMore','more',title+' 的更多操作','',18,`data-id="${esc(id)}" aria-expanded="false" ${group?'data-menu="todoGroup"':''}`)
}
function collapsibleGroup(type,id,heading,add,rows,searching){
 const open=searching||!collapsedGroups[type].has(id)
 const title=rows?`<button class="groupToggle" data-act="toggleGroup" data-id="${esc(id)}" aria-expanded="${open}">
  ${icon('down',16,'chevron')}${heading}
 </button>`:`<div class="groupToggle">${heading}</div>`
 const content=rows?`<div class="${type}Rows" ${open?'':'hidden'}>${rows}</div>`:''
 return `<section class="${type}Group"><div class="groupLine">${title}${add}</div>${content}</section>`
}
function mailList(groups,selected,searching,query=''){
 return [...groups].map(([service,entries])=>{
  const rows=entries.map(({r,label})=>{
   const showAddress=query&&label.account.toLowerCase().includes(query)&&!label.title.toLowerCase().includes(query)
   const subtitle=showAddress?label.account:label.subtitle
   const secondary=subtitle!==service||!label.account
   return `<div class="actionRow mailRow">
    <button class="item ${selected===r.id?'selected':''}" data-act="select" data-id="${esc(r.id)}" title="${esc(label.hint)}" aria-pressed="${selected===r.id}">
     ${logo(r,24)}
     <span class="truncate"><b>${esc(label.title)}</b><small ${secondary?'':'hidden'}>${esc(subtitle)}</small></span>
    </button>
    ${rowMore(r.id,label.title)}
   </div>`
  }).join('')
  const provider=providerFor(entries[0].r.url)
  const heading=`${logo(entries[0].r,24)}<strong title="${esc(service)}">${esc(service)}</strong><span>(${entries.length})</span>`
  const add=button('addToGroup','plus',provider==='自定义'?'添加其他邮箱':'添加 '+provider,'',17,`data-id="${esc(provider)}"`)
  return collapsibleGroup('mail',service,heading,add,rows,searching)
 }).join('')
}
function closeRowMenu(){
 $('#rowMenu')?.remove()
 $('[data-act=rowMore][aria-expanded=true]')?.setAttribute('aria-expanded','false')
}
function rowMenu(el){
 const group=section==='todo'&&el.dataset.menu==='todoGroup'
 const r=group?todoProject(el.dataset.id):items().find(x=>x.id===el.dataset.id)
 if(!r&&!(group&&el.dataset.id===''))return
 const expanded=el.getAttribute('aria-expanded')==='true'
 closeRowMenu()
 if(expanded)return
 el.setAttribute('aria-expanded','true')
 const entry=(action,ic,label)=>`<button data-act="rowOption" data-id="${esc(el.dataset.id)}" data-option="${action}" ${group?'data-menu="todoGroup"':''}>${icon(ic,16)}${label}</button>`
 const menu=document.createElement('div')
 menu.id='rowMenu'
 menu.setAttribute('role','group')
 menu.setAttribute('aria-label',el.getAttribute('aria-label'))
 const name=names[section]
 if(group){
  menu.className='todoGroupMenu'
  menu.innerHTML=(r?entry('addChild','folderAdd','添加子项目'):'')+
   (projectTodos(el.dataset.id).length?entry('transfer','transfer','转移全部待办')+entry('delete','trash','删除全部待办'):'')
 }else if(section==='todo'){
  menu.innerHTML=entry('edit','edit','编辑待办')+entry('delete','trash','删除待办')
 }else{
  menu.innerHTML=(section==='project'?entry('newTodo','plus','新建待办')+entry('addChild','folderAdd','添加子项目'):'')+
   entry('edit','edit','编辑'+name)+entry('delete','trash','移除'+name)
 }
 $('.library').append(menu)
 const rect=el.getBoundingClientRect()
 menu.style.left=(rect.right-menu.offsetWidth)+'px'
 menu.style.top=(rect.bottom+menu.offsetHeight+18<innerHeight?rect.bottom+3:rect.top-menu.offsetHeight-3)+'px'
 menu.firstElementChild.focus({preventScroll:true})
}
function setGroupOpen(toggle,open){
 toggle.setAttribute('aria-expanded',String(open))
 toggle.closest('section').querySelector('.'+section+'Rows').hidden=!open
 if(!searchQuery()&&!$('#filter').value){
  if(open)collapsedGroups[section].delete(toggle.dataset.id)
  else collapsedGroups[section].add(toggle.dataset.id)
 }
}
function setProjectOpen(toggle,open){
 const row=toggle.closest('.actionRow')
 if(toggle.dataset.act==='toggleProjectTodos'){
  const tasks=row.parentElement.querySelector(':scope > .projectTasks')
  // A parent shown only as search context initially omits its own tasks.
  if(open&&!tasks.childElementCount)tasks.innerHTML=projectTodos(toggle.dataset.id).map(projectTodoRow).join('')
  tasks.hidden=!open
  for(const button of row.querySelectorAll('[data-act=toggleProjectTodos]'))button.setAttribute('aria-expanded',String(open))
  if(open)expandedProjectTodos.add(toggle.dataset.id)
  else expandedProjectTodos.delete(toggle.dataset.id)
  return
 }
 toggle.setAttribute('aria-expanded',String(open))
 row.parentElement.querySelector(':scope > .projectChildren:not(.projectTasks)').hidden=!open
 if(!searchQuery()&&!$('#filter').value){
  if(open)collapsedProjects.delete(toggle.dataset.id)
  else collapsedProjects.add(toggle.dataset.id)
 }
}
function clearFilter(){
 $('#filter').value=''
 list()
}
function list({refresh=false,details=false,task}={}){
 closeRowMenu()
 const filter=$('#filter').value,query=searchQuery()
 $('.applied').hidden=!filter
 $('.applied span').textContent=filter?$('#filter').selectedOptions[0].textContent:''
 const trigger=$('#filterButton')
 if(trigger){
  trigger.classList.toggle('active',!!filter)
  trigger.title=trigger.dataset.label+(filter?' · '+$('#filter').selectedOptions[0].textContent:'')
  trigger.setAttribute('aria-label',trigger.title)
 }
 if(section==='todo')return listTodos(query,filter)
 const selected=selection[section]
 const searching=!!(filter||query)
 if(section==='mail'){
  const content=mailList(mailGroups(matchingMail()),selected,searching,query)
  $('.entries').innerHTML=content||noMatches(!query&&!!filter)
  if(refresh)return show(details)
  return
 }
 const projects=section==='project'
 const viewingTask=projects&&$('.projectTodoName.selected')
 const groups=projects?projectGroups(items(),query,filter):accountGroups(filteredRows(),query)
 const target=projects?projectSelection(selected,searching,refresh):selected
 const entries=groups.flatMap(group=>group.entries)
 const active=(entries.find(({r,context})=>r.id===target&&!context)||entries.find(entry=>!entry.context)||entries[0])?.r
 selection[section]=active?.id
 if(projects&&refresh&&active){
  collapsedGroups.project.delete(projectOwner(active))
  for(const parent of projectAncestors(active))collapsedProjects.delete(projectKey(parent))
 }
 $('.entries').innerHTML=projects?projectList(groups,selection.project,searching)||noMatches(!query&&!!filter):
  accountList(groups,entries.length,query,selection.account)
 if(!active){hideBrowser();$('main').innerHTML=''}
 else if(projects&&task)return select(active.id,task)
 else if(refresh||selection[section]!==selected||viewingTask)return show(details)
 else $('.entries .selected')?.scrollIntoView({block:'nearest'})
}
function noMatches(onlyFilter=false){
 return `<div class="none" role="status">${icon('search',26)}没有找到匹配的${names[section]}
  <button class="link" data-act="${onlyFilter?'clearFilter':'clearSearch'}">${onlyFilter?'清除筛选':'清除搜索'}</button></div>`
}
function render({details=false,task}={}){
 const rows=items()
 if(!current())selection[section]=section==='mail'?rows[0]?.id:undefined
 const scroll=$('nav')?.scrollTop||0
 $('#root').className=compact?'compact':''
 $('#root').dataset.section=section
 if(section==='note'){
  const hiding=hideBrowser()
  $('#root').innerHTML=sidebar()
  $('nav').scrollTop=scroll
  $('[aria-current="page"]').scrollIntoView({block:'nearest'})
  return Promise.all([hiding,mountMemo()])
 }
 if(section==='staticExit'){
  const hiding=hideBrowser()
  $('#root').innerHTML=sidebar()+'<main class="staticExit" aria-label="静态出口"></main>'
  $('nav').scrollTop=scroll
  $('[aria-current="page"]').scrollIntoView({block:'nearest'})
  mountStaticExit($('main'))
  return hiding
 }
 if(section==='dashboard'){
  const hiding=hideBrowser()
  $('#root').innerHTML=sidebar()+'<main class="dashboard" aria-label="驾驶舱"></main>'
  mountDashboard($('main'))
  return hiding
 }
 const hasList=rows.length||section==='todo'
 const library=hasList?`<section class="library" aria-label="${names[section]}列表">${toolbar(rows)}<div class="entries"></div></section>`:''
 $('#root').innerHTML=sidebar()+library+(hasList?'<main></main>':emptyView())
 $('nav').scrollTop=scroll
 $('[aria-current="page"]').scrollIntoView({block:'nearest'})
 if(!hasList)return hideBrowser()
 if(section==='todo')mountTodoGrouping()
 mountFilter()
 $('#q').oninput=list
 $('#filter').onchange=list
 $('.entries').onscroll=closeRowMenu
 if(section==='mail')collapsedGroups.mail.delete(category(current()))
 return list({refresh:true,details,task})
}
// Only send a saved ID. Native code resolves the origin and its assigned
// storage. Brief pointer crossings and selection changes do not start work.
let anticipation=0
function anticipate(id,row){
 const ticket=++anticipation
 setTimeout(()=>{
  if(ticket!==anticipation||webID===id||document.hidden)return
  if(row?(!row.isConnected||!row.matches(':hover')):current()?.id!==id)return
  const entry=db.items.find(item=>item.id===id)
  if(!isBrowserEntry(entry)||!entry.url||tabsFor(id).length)return
  native('anticipate',id).catch(()=>{})
 },row?160:90)
}
document.addEventListener('pointerover',event=>{
 const row=event.target.closest('.entries [data-act="select"]')
 if(row&&!row.contains(event.relatedTarget))anticipate(row.dataset.id,row)
})
function select(id,task){
 const item=items().find(r=>r.id===id)
 if(!item)return
 selection[section]=id
 if(section==='project')rememberProjectChoice(item)
 const findRow=()=>task?$$('.projectTodoName').find(row=>row.dataset.id===task.id):
  $$('.entries .item').find(row=>row.dataset.id===id)
 let next=findRow()
 // The overview includes siblings and direct tasks even during a child search.
 if(!next&&section==='project'&&searchQuery()){
  $('#q').value=''
  list()
  next=findRow()
 }
 if(next){
   const previous=$('.entries .selected')
   previous?.classList.remove('selected')
   previous?.setAttribute('aria-pressed','false')
   next.classList.add('selected')
   next.setAttribute('aria-pressed','true')
   if(section==='account')next.closest('details').open=true
   else{
    setGroupOpen(next.closest('section').querySelector('.groupToggle'),true)
    for(let branch=next.closest('.projectChildren');branch;branch=branch.parentElement.closest('.projectChildren')){
     const control=branch.classList.contains('projectTasks')?'.projectTodoCount':'.projectBranchToggle'
     setProjectOpen(branch.parentElement.querySelector(control),true)
    }
   }
 }else list()
 // Selecting a project shows its materials while keeping its tabs available.
 return show(section==='project',task)
}
function show(details=false,task){
 const r=current()
 $('.selected')?.scrollIntoView({block:'nearest'})
 $('main').scrollTop=0
 if(section==='todo')return showTodo(r)
 if(task)return showTodo(task)
 const tab=lastTab(r.id)
 if(!details&&tab)return openBrowser(r)
 if(section!=='project')for(const t of tabsFor(r.id))t.selected=false
 const hiding=hideBrowser(details||r.type==='account'?r:undefined)
 if(isBrowserEntry(r)&&(!details||section==='project')&&!tab)anticipate(r.id)
 else anticipation++
 const strip=tabStrip(r,null)
 const detail=section==='account'?accountDetail(r):section==='project'?projectDetail(r):mailDetail(r)
 $('main').innerHTML=strip?strip+'<div class="detailBody">'+detail+'</div>':detail
 if(section==='project'){
  const tree=$('.materialTree')
  if(tree)mountMaterialTree(tree,r)
  else mountMaterials()
 }
 if(section==='mail')return native('selectMail',r.id).catch(report)
 return hiding
}
function browserToolbar(r){
 const tab=lastTab(r.id)
 return `${tabStrip(r,tab)}<div class="webbar" role="group" aria-label="${names[r.type]}浏览器">
  ${button('back','back','后退','',19,'disabled')}
  ${button('forward','forward','前进','',19,'disabled')}
  ${button('refresh','refresh','刷新','',20)}
  <div class="site">${icon('globe',17,'protocol')}
   <div class="location"><div class="host" dir="rtl"><bdi dir="ltr" class="address">${tab?.blank?'输入网址':esc(tab?.host||new URL(r.url).hostname)}</bdi></div>
   <input class="tabURL" aria-label="输入网址" autocomplete="off" spellcheck="false" placeholder="输入网址" hidden>
   <button class="link retryOutlook" data-act="retryOutlook" title="在当前邮箱中重新打开微软登录页，保留已有登录状态" hidden>重新打开登录页</button></div>
   ${button('external','open','在外部浏览器打开原网址','',17)}
  </div>
  ${button('home','home','回到保存的网址')}
  <div class="loading"></div></div><div class="webPage" aria-hidden="true"></div>`
}
function openBrowser(r,newTab=false,destination){
 if(!isBrowserEntry(r)||!r.url)return
 conceal()
 const tab=newTab?addTab(r,!destination,destination):lastTab(r.id)||addTab(r)
 $('main').innerHTML=browserToolbar(r)
 revealTab()
 bindTabAddress(r)
 const opening=resumeBrowser(destination)
 if(tab.blank)editAddress()
 return opening
}
function detailField(ic,label,val,action=''){
 return `<div class="field"><span class="label">${icon(ic,19)}${label}</span>
  <div class="value">${val||'<span class="dim">未填写</span>'}</div>${action}</div>`
}
function detailPassword(password,copy){
 if(!password)return detailField('lock','密码','')
 return detailField('lock','密码',`<span id="secret">${passwordMask}</span>`,
  button('reveal','eye','显示密码','',19,'aria-controls="secret"')+copy)
}
// The remote web view stays alive offscreen while a dialog or another tab is visible.
function hideBrowser(detail){
 const id=webID
 webID=null
 if(detail?.type==='account')return native('showAccountDetails',detail.id).catch(report)
 if(id)return native('hide',id,{details:!!detail}).catch(report)
}
// Snap the native page slot to whole AppKit points.
function browserFrame(){
 const slot=$('.webPage')
 const rect=slot.getBoundingClientRect()
 return {left:Math.round(rect.left),top:Math.round(rect.top),inset:Math.round(innerWidth-rect.right),
         radius:Math.round(parseFloat(getComputedStyle(slot).borderRadius))}
}
function layoutBrowser(){
 closeRowMenu()
 if(webID)native('layoutBrowser',webID,browserFrame()).catch(report)
 revealTab()
}
window.addEventListener?.('resize',layoutBrowser)
window.addEventListener?.('blur',closeRowMenu)
window.addEventListener?.('blur',closeTodoGrouping)
window.addEventListener?.('blur',()=>closeFilterMenu())
document.addEventListener('focusin',e=>{
 if($('#rowMenu')&&!e.target.closest('#rowMenu,[data-act=rowMore]'))closeRowMenu()
})
function resumeBrowser(destination){
 const r=current()
 if(!isBrowserEntry(r)||!$('.webPage')||$('#overlay').firstChild)return
 webID=r.id
 const newMailbox=newMailboxID===r.id
 newMailboxID=null
 const tab=lastTab(r.id)
 const preferQQPassword=!!r.pass&&qqMailNumber(r)
 return native('browse',r.id,{kind:r.type,url:r.url,preferQQPassword,...(tab?{tab:tab.id,blank:tab.blank}:{}),...(destination?{destination}:{}),...browserFrame(),newMailbox}).catch(e=>{
  if(webID!==r.id||(tab&&lastTab(r.id)!==tab))return
  if(section==='mail')hideBrowser()
  else show(true)
  report(e)
 })
}
const pendingLabels=new Map()
let savingMailIdentity
function flushLabels(){
 const labels=[...pendingLabels.values()]
 pendingLabels.clear()
 for(const data of labels)updateMailIdentity(data)
}
async function commit(change,{keepDialog=false,removeProjects,removeTodos,editedLogin}={}){
 if(busy)return false
 busy=true
 const before=JSON.stringify(db)
 try{
  change()
  const removals={}
  if(removeProjects)removals.removeProjects=removeProjects
  if(removeTodos)removals.removeTodos=removeTodos
  await native('save',JSON.stringify(db),removals)
  // A credential edit submitted while the inbox was loading takes priority.
  if(editedLogin)pendingLabels.delete(editedLogin)
  if(!keepDialog)dismiss(false)
  return true
 }catch(e){
  db=JSON.parse(before)
  report(e)
  return false
 }finally{
  busy=false
  flushLabels()
 }
}
function dismiss(resume=true){
 if($('#dialog[aria-busy=true]'))return
 if(resume&&$('#dialog')?.onDismiss)return $('#dialog').onDismiss()
 $('#overlay').innerHTML=''
 $('#root').inert=false
 formItem=null
 if(!busy)flushLabels()
 if(resume&&db)resumeBrowser()
}
function dialog(title,content,action,label,extra='',className=''){
 hideBrowser()
 conceal()
 $('#root').inert=true
 $('#overlay').innerHTML=`<div class="shade"><form class="dialog${className?' '+esc(className):''}" id="dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}">
  <h2>${esc(title)}</h2>${content}
  <div class="foot">${extra}<div class="spacer"></div>${action==='close'?'':'<button type="button" class="cancel" data-act="close">取消</button>'}<button class="${action.startsWith('delete')?'danger':'primary'}" type="submit">${label}</button></div></form></div>`
 $('#dialog').onsubmit=e=>{e.preventDefault();run(action).catch(report)}
 $('#dialog input:not([type=checkbox])')?.focus()
}
async function confirmationDialog(id,title,message,confirmLabel,skipLabel=''){
 $('#overlay').insertAdjacentHTML('beforeend',`<dialog class="dialog confirmationDialog" id="${id}" role="alertdialog"
  aria-labelledby="${id}Title" aria-describedby="${id}Message">
  <h2 id="${id}Title">${esc(title)}</h2>
  <p class="hint" id="${id}Message">${esc(message)}</p>
  <div class="foot"><div class="spacer"></div><button type="button" class="cancel" data-choice="cancel" autofocus>取消</button>
   ${skipLabel?`<button type="button" class="outline" data-choice="skip">${esc(skipLabel)}</button>`:''}
   <button type="button" class="primary" data-choice="confirm">${esc(confirmLabel)}</button></div>
 </dialog>`)
 const popup=$('#'+id)
 const choice=await new Promise(resolve=>{
  const finish=choice=>{
   popup.close()
   popup.remove()
   resolve(choice)
  }
  for(const button of popup.querySelectorAll('[data-choice]'))button.onclick=()=>finish(button.dataset.choice)
  popup.oncancel=e=>{e.preventDefault();finish('cancel')}
  popup.showModal()
 })
 if(choice==='cancel')flushLabels()
 return choice
}
async function confirmDuplicate(type,service,user){
 return (await confirmationDialog('duplicateDialog',`${names[type]}已存在`,
  `「${service}」中已添加「${user}」。是否继续添加？`,'继续添加'))==='confirm'
}
// Shared by the account login and todo project fields. The caller decides
// which typed values count as a selection and what a choice inserts.
function mountSearchPicker(picker,{selected,search,option,onInput,onChoose,empty}){
 const input=picker.querySelector('input'),trigger=picker.querySelector('button')
 const menu=picker.querySelector('[role=listbox]')
 let active=-1,visibleRows=[],options=[]
 function highlight(index){
  options[active]?.classList.remove('active')
  active=index
  const option=options[index]
  if(!option){input.removeAttribute('aria-activedescendant');return}
  option.classList.add('active')
  input.setAttribute('aria-activedescendant',option.id)
  option.scrollIntoView({block:'nearest'})
 }
 function expand(open,query=''){
  highlight(-1)
  if(open){
   const currentChoice=selected()
   visibleRows=search(query)
   open=visibleRows.length>0||(!query&&!!empty)
   menu.innerHTML=visibleRows.map((row,i)=>{
    const {key,title,content}=option(row)
    return `<div role="option" id="${menu.id}-${i}" data-key="${esc(key)}" title="${esc(title)}" aria-selected="${row===currentChoice}">
     ${content}${icon('check',18,'choiceCheck')}</div>`
   }).join('')+(!query&&empty?`<p>${esc(empty)}</p>`:'')
   options=Array.from(menu.querySelectorAll('[role=option]'))
  }
  menu.hidden=!open
  for(const el of [input,trigger])el.setAttribute('aria-expanded',String(open))
  if(open){
   menu.scrollTop=0
   options[visibleRows.indexOf(selected())]?.scrollIntoView({block:'nearest'})
  }
 }
 function choose(index){
  onChoose(visibleRows[index])
  expand(false)
  input.focus()
 }
 trigger.onmousedown=e=>e.preventDefault()
 trigger.onclick=()=>{input.focus();expand(menu.hidden)}
 input.onclick=()=>expand(true,selected()?'':input.value.trim().toLowerCase())
 input.oninput=()=>{
  onInput()
  expand(true,input.value.trim().toLowerCase())
 }
 menu.onmousedown=e=>{if(e.target.closest('[role=option]'))e.preventDefault()}
 menu.onclick=e=>{
  const option=e.target.closest('[role=option]')
  if(option)choose(options.indexOf(option))
 }
 menu.onpointermove=()=>{if(active!==-1)highlight(-1)}
 picker.onfocusout=e=>{if(!picker.contains(e.relatedTarget))expand(false)}
 input.form.onpointerdown=e=>{if(!picker.contains(e.target))expand(false)}
 picker.onkeydown=e=>{
  if(e.isComposing)return
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   const down=e.key==='ArrowDown'
   input.focus()
   if(menu.hidden)expand(true)
   if(!visibleRows.length)return
   const start=active<0?visibleRows.indexOf(selected()):active
   highlight(start<0?(down?0:visibleRows.length-1):(start+(down?1:-1)+visibleRows.length)%visibleRows.length)
  }else if(e.key==='Escape'&&!menu.hidden)expand(false)
  else if(e.key==='Enter'&&!menu.hidden&&active>=0)choose(active)
  else if(e.key==='Tab'){expand(false);return}
  else return
  e.preventDefault()
  e.stopPropagation()
 }
}
function mailInputs(r,fillOrigin){
 const optional=fillOrigin?'':'（选填）'
 const fields=`${input('user','登录账号'+optional,mailLabel(r).account,'name@example.com','spellcheck="false"')}
   ${passwordField('邮箱密码'+optional,'请输入邮箱密码')}`
 if(fillOrigin)return `${fields}<p class="loginHint">先在本机加密保存，再填入 ${esc(new URL(fillOrigin).hostname)} 的登录页。</p>`
 const custom=providerFor(r.url)==='自定义'?input('url',r.url?'网页登录网址':'网页登录网址（选填）',r.url,'mail.example.com',(r.url?'required ':'')+'spellcheck="false"',null):''
 const {alias}=mailLabel(r)
 return `${fields}
   ${input('name','别名（选填）',alias,'留空显示账号')}${custom}`
}
function editor(r,{fillOrigin='',owner=''}={}){
 if(section==='todo')return editTodo(r)
 if(section==='mail'&&!r)return chooseProvider()
 if(section==='account')return accountEditor(r)
 if(section==='project')return editProject(r,{owner})
 const content=mailInputs(r,fillOrigin)
 const extra=r.url?'<button class="reset" type="button" data-act="confirmMailReset">清除登录状态</button>':''
 if(fillOrigin){
  dialog('添加账号和密码',content,'submit','保存并填入登录页')
  $('#dialog').dataset.fillOrigin=fillOrigin
  $('#user').required=true
  $('#pass').required=true
  if($('#user').value)$('#pass').focus()
 }else{
  dialog('编辑邮箱',content,'submit','保存',extra)
 }
 formItem=r
 if($('#pass'))$('#pass').value=r?.pass||''
}
async function submit(r){
 if(section==='project')return saveProject(r)
 const mail=section==='mail'
 const account=section==='account'
 const fillOrigin=mail&&$('#dialog').dataset.fillOrigin
 const loginInput=$('#user').value.trim()
 const previousLogin=mail?mailLabel(r):null
 const user=mail&&loginInput===previousLogin.account?previousLogin.login:
   mail&&loginInput?loginInput+mailboxSuffix(providerFor(r.url),loginInput):loginInput
 if(mail&&loginInput&&(!validMailLogin(loginInput)||!validMailLogin(user)))return notify('请填写有效的登录账号',true)
 const name=account?user:fillOrigin?r.name:$('#name').value.trim()
 if(!mail&&(!name||!user))return notify('请填写必填项',true)
 let url
 try{url=$('#url')?checkedURL($('#url').value):r.url}
 catch{return notify('请填写有效的网址',true)}
 if(mail&&r.url&&!url)return notify('请填写网页登录网址',true)
 if(mail&&!url&&!user)return notify('请保留邮箱地址或填写网页登录网址',true)
 // A label change never replaces the web profile.
 const fresh=mail&&!!r.url&&url!==r.url
 if(fresh&&!$('#confirmBox')){
  $('#url').parentElement.insertAdjacentHTML('afterend','<label class="tip row"><input type="checkbox" id="confirmBox">更换网址会清除原登录状态和已保存的邮箱密码，确认更换</label>')
  return
 }
 if(fresh&&!$('#confirmBox').checked)return notify('请先确认更换网址',true)
 const resetProfile=r&&!mail&&(url!==r.url||account&&user!==r.user)
 const value={...r,id:r&&!fresh&&!resetProfile?r.id:uuid(),type:section,name,user,url,updated:Date.now()}
 if(account){
  if(!r&&(!url||!$('#pass').value))return notify('请填写密码和登录网址',true)
  const site=platformById($('#dialog').dataset.platform)
  if(site){
   value.platformId=site.id
   value.platformName=site.name
  }else if(!r||url!==r.url){
   delete value.platformId
   delete value.platformName
  }
  const mailId=$('#user').readMailId()
  if(mailId===undefined)delete value.mailId
  else value.mailId=mailId
  if(!r){
   const login=loginKey(user), {service}=accountLabel(value)
   const platform=loginKey(service)
   const duplicate=db.items.some(row=>row.type==='account'&&!row.sample&&
    (loginKey(row.user)||loginKey(row.name))===login&&loginKey(accountLabel(row).service)===platform)
   if(duplicate&&!(await confirmDuplicate('account',service,user)))return $('#user').focus()
  }
 }
 if(mail){
   value.loginInput=loginInput
   if(user||fresh)delete value.detectedAccount
 }
 const previousAddress=previousLogin?.address||''
 const addressChanged=mail&&loginKey(user)!==loginKey(previousLogin.login)
 if(account||mail){
  const password=$('#pass').value
  value.pass=fresh||(addressChanged&&password===r.pass)?'':password
 }
 const editedLogin=mail&&(loginInput!==previousLogin.account||user!==previousLogin.login||value.pass!==(r.pass||''))?r.id:null
 const linked=addressChanged&&user?linkedAccounts(r):[]
 let syncAccounts=false
 if(linked.length){
  const choice=await confirmationDialog('mailLinkDialog','同步更新关联账号？',
   `邮箱地址将从「${previousAddress}」改为「${user}」。是否同时更新「账号管理」中关联的 ${linked.length} 个网站登录账号？`,
   '同步更新','仅保存邮箱')
  if(choice==='cancel')return $('#user').focus()
  syncAccounts=choice==='confirm'
 }
 if(await commit(()=>{
  if(account&&value.mailId===undefined)addAccountMailboxes(missingAccountMailboxes([value]))
  if(syncAccounts){
   for(const website of linked){
    if(website.name===website.user)website.name=user
    website.user=user
    website.mailId=value.id
   }
  }else if(mail)updateMailboxLinks(r,value)
  if(r)db.items[db.items.findIndex(x=>x.id===r.id)]=value
  else db.items.unshift(value)
 },{editedLogin})){
  if(fresh||resetProfile)tabGroups.delete(r.id)
  if(fresh||resetProfile)await native('remove',r.id)
  if(!r||r.id===selection[section])selection[section]=value.id
  await render()
  if(fillOrigin&&!fresh)await fillLogin(value,fillOrigin)
 }
}
function step(direction){
 const rs=listed()
 if(!rs.length)return
 const index=rs.findIndex(x=>x.id===selection[section])
 const start=direction>0?0:rs.length-1
 select(rs[index<0?start:(index+direction+rs.length)%rs.length].id)
}
function confirmRemoval(r){
 if(section==='todo')return confirmTodoRemoval(r)
 const name=section==='mail'?mailLabel(r).hint:section==='account'?accountLabel(r).service+' · '+accountName(r):
  [projectPath(r),projectOwner(r)+'项目',projectHost(r)].filter(Boolean).join(' · ')
 const descendants=section==='project'?projectDescendants(r):[]
 const childCount=descendants.length
 const childTodos=descendants.reduce((count,child)=>count+projectTodos(projectKey(child)).length,0)
 const parent=section==='project'?projectParent(r):undefined
 const childOption=childCount?`<label class="row projectRemoveChildren"><input type="checkbox" id="removeChildren" checked>同时移除子项目（${childCount} 个）</label>
  <p class="hint childRemovalNotice" id="childRemovalNotice"></p>`:''
 const linked=section==='mail'&&linkedAccounts(r).length
 const mailNotice=linked?`使用此邮箱登录的 ${linked} 个网站账号及其密码会保留。`:''
 const projectNotice=section==='project'?'项目资料文件夹及其中的全部文件将移到废纸篓，包括拖入的原件。'+todoRemovalNotice(r):''
 dialog('移除'+names[section],`<p class="hint">确认移除「${esc(name)}」？${section==='mail'?'WorkNook 会清除此条目保存的账号、密码和登录状态。邮箱中的邮件仍会保留。'+mailNotice:section==='project'?projectNotice:'此操作无法撤销。'}</p>${childOption}`,'deleteItem','移除')
 if(childCount){
  const checkbox=$('#removeChildren')
  const update=()=>{$('#childRemovalNotice').textContent=checkbox.checked?
   `所属的 ${childCount} 个子项目及其资料文件夹也将移除。${childTodos?`子项目关联的 ${childTodos} 条待办将保留在「未关联项目」中。`:''}`:
   (parent?`直属子项目将移至「${projectPath(parent)}」下，保留子项目及其资料和待办。`:
    descendants.length===projectChildren(r).length?`所属的 ${childCount} 个子项目将提升为独立项目，保留其资料和待办。`:
    '直属子项目将提升为独立项目，保留各自的下级项目、资料和待办。')}
  checkbox.onchange=update
  update()
 }
 formItem=r
}
async function run(action,el){
 if(action==='details'&&section==='mail'&&savingMailIdentity){
   // A click just as the inbox appears must survive the automatic save.
   const id=webID
   while(savingMailIdentity)await savingMailIdentity
   if(!id||webID!==id)return
 }
 if(action==='exit:disconnect'&&section==='staticExit'&&window.worknookDesktop)return staticExitAction('disconnect',el)
 if(busy||$('.confirmationDialog'))return
 if(action==='retry')return init()
 if(!db)return
 if(section==='note'){
  if(memoWorkspace?.modal())return
  if(['search','new','next','previous','edit','memoUndo','memoRedo'].includes(action))return memoWorkspace?.command(action)
 }
 if(action.startsWith('exit:')&&(section==='staticExit'||$('.settingsDialog')))return staticExitAction(action.slice(5),el)
 const id=el?.dataset.id
 const r=['delete','deleteItem','deleteTodo'].includes(action)&&formItem?formItem:current()
 if(action==='nav'||Object.hasOwn(names,action)){
  const next=id||action
  if(section==='note'&&memoWorkspace){
   if(next==='note')return memoWorkspace.command('today')
   if(!await memoWorkspace.leave())return
  }
  if(next===section&&section!=='dashboard')return
  if(section==='dashboard'&&next==='todo')todoStatus=''
  if(section==='staticExit')closeExitMenu()
  if(el?.dataset.record)selection[next]=el.dataset.record
  section=next
  if(section!=='dashboard')native('enterModule',section).catch(()=>{})
  if(section==='project'){collapsedGroups.project.clear();collapsedProjects.clear();expandedProjectTodos.clear()}
  await render({details:section==='project'&&!!el?.dataset.record})
  if(el?.dataset.record)$('.entries .selected')?.focus({preventScroll:true})
  return
 }
 switch(action){
  case 'panel':{
   compact=!compact
   $('#root').classList.toggle('compact',compact)
   el.title=compact?'展开侧栏':'收起侧栏'
   el.setAttribute('aria-label',el.title)
   layoutBrowser()
   break
  }
  case 'select':await select(id);break
  case 'toggleGroup':setGroupOpen(el,el.getAttribute('aria-expanded')!=='true');break
  case 'toggleProject':case 'toggleProjectTodos':setProjectOpen(el,el.getAttribute('aria-expanded')!=='true');break
  case 'addToGroup':
   chooseProvider()
   await selectProvider($$('.provider').find(card=>card.dataset.id===id)||$('.custom'))
   break
  case 'rowMore':rowMenu(el);break
  case 'rowOption':{
   if(section==='todo'&&el.dataset.menu==='todoGroup'){
    todoGroupAction(id,el.dataset.option)
    break
   }
   const row=items().find(x=>x.id===id)
   if(!row)break
   if(el.dataset.option==='edit')editor(row)
   else if(el.dataset.option==='delete')confirmRemoval(row)
   else if(section==='project'&&el.dataset.option==='addChild')editProject(null,{parent:row})
   else if(section==='project'&&el.dataset.option==='newTodo')editTodo(null,undefined,{project:row})
   break
  }
  case 'clearFilter':clearFilter();break
  case 'clearSearch':
   $('#q').value=''
   list()
   $('#q').focus()
   break
  case 'allAccounts':
   $('#q').value=''
   clearFilter()
   $('.entries .selected')?.scrollIntoView({block:'nearest'})
   break
  case 'previous':step(-1);break
  case 'next':step(1);break
  case 'search':{const search=$('#q');if(search){search.focus();search.select()}else $('.provider')?.focus();break}
  case 'provider':await selectProvider(el);break
  case 'managePlatforms':managePlatforms();break
  case 'pickPlatform':pickPlatform(platformById(id));break
  case 'newPlatform':platformEditor();break
  case 'editPlatform':platformEditor(platformById(id));break
  case 'removePlatform':platformEditor(platformById(id),true);break
  case 'closeManager':case 'cancelPlatform':closePlatform();break
  case 'openDraftURL':{
   let url
   try{url=checkedURL($('#url').value);if(!url)throw Error()}
   catch{return notify('请填写有效的网址',true)}
   conceal()
   await native('external',url)
   break
  }
  case 'saveMailbox':await saveMailbox();break
  case 'setMailURL':
   if(r?.type==='mail'&&!r.url){
    editor(r)
    $('#url').focus()
   }
   break
  case 'openAccountMail':{
   if(r?.type!=='account'||accountMailboxes().resolve(r)?.id!==id)break
   const mail=db.items.find(item=>item.type==='mail'&&item.id===id)
   if(!mail)break
   selection.mail=id
   if(mail.url)selectTab(tabsFor(id).find(tab=>tab.primary)||addTab(mail))
   section='mail'
   native('enterModule',section).catch(()=>{})
   await render()
   if(!mail.url)openEntry(mail)
   break
  }
  case 'mailAccount':
   if(r?.type==='mail'&&linkedAccounts(r).some(account=>account.id===id)){
    selection.account=id
    await run('account')
   }
   break
  case 'todoStatus':todoStatus=id;list();break
  case 'newProjectTodo':{
   const project=section==='todo'?todoProject(id):section==='project'?r:undefined
   if(project)editTodo(null,undefined,{project})
   break
  }
  case 'todoSave':await saveTodo();break
  case 'saveProject':await saveProject(formItem);break
  case 'todoTransfer':await transferProjectTodos();break
  case 'deleteProjectTodos':await removeProjectTodos();break
  case 'deleteTodo':await removeTodo(r);break
  case 'todoMaterials':case 'projectTodo':{
   if(section!=='project')break
   const task=db.todos?.find(t=>t.id===id)
   const project=todoProject(task?.projectKey)
   if(!project)break
   selection.todo=task.id
   if(action==='todoMaterials')return select(project.id,task)
   selection.project=project.id
   if(todoStatus&&todoStatus!==task.status)todoStatus=''
   await run('todo')
   $('.todoRows .selected')?.focus({preventScroll:true})
   break
  }
  case 'openTodoMaterials':case 'addTodoMaterials':case 'todoProject':{
   const task=action!=='todoProject'&&section==='todo'?r:undefined
   const project=section==='project'?r:todoProject(r?.projectKey)
   if(!project)break
   if(section!=='project')expandedProjectTodos.clear()
   selection.project=project.id
   section='project'
   native('enterModule',section).catch(()=>{})
   await render({details:true,task})
   if(task&&action==='addTodoMaterials'){
    const panel=$('.materials')
    if(panel?.dataset.owner==='todo:'+task.id)panel.openAddDialog()
   }
   break
  }
  case 'new':
   if(section==='dashboard')await run('todo')
   if(section==='todo')editTodo(null,id)
   else editor(null,{owner:id})
   break
  case 'prepareLogin':{
   const origin=$('.webbar')?.dataset.origin
   if(origin&&r?.id===webID)editor(r,section==='mail'?{fillOrigin:origin}:{})
   break
  }
  case 'fillLogin':await fillLogin(r,$('.webbar').dataset.origin);break
  case 'edit':
   if(section==='project'&&$('.projectTodoName.selected')){
    await run('projectTodo',$('.projectTodoName.selected'))
    if(section==='todo')editTodo(current())
   }else if(r)editor(r)
   break
  case 'close':dismiss();break
  case 'submit':await submit(formItem);break
  case 'confirmMailReset':
   if(section==='mail'&&formItem)dialog('重新登录',
    `<p class="hint">清除「${esc(mailLabel(formItem).hint)}」的登录状态并打开登录页？已保存的账号和密码会保留。</p>`,
    'resetMailLogin','重新登录')
   break
  case 'resetMailLogin':{
   const index=db.items.findIndex(item=>item.type==='mail'&&item.id===formItem?.id)
   if(section!=='mail'||index<0)break
   const mailbox=db.items[index]
   // Start with an empty store for provider and third-party sign-ins.
   const fresh={...mailbox,id:uuid(),dedicated:true}
   if(await commit(()=>{
    updateMailboxLinks(mailbox,fresh)
    db.items[index]=fresh
   })){
    tabGroups.delete(mailbox.id)
    selection.mail=fresh.id
    newMailboxID=fresh.id
    addTab(fresh)
    const removal=native('remove',mailbox.id).catch(report)
    await render()
    await removal
   }
   break
  }
  case 'delete':if(r)confirmRemoval(r);break
  case 'deleteItem':{
   const cascade=!!$('#removeChildren')?.checked
   const removed=[r,...(cascade&&r.type==='project'?projectDescendants(r):[])]
   const removedIDs=new Set(removed.map(item=>item.id))
   let neighbor
   if(section==='project'&&removedIDs.has(selection.project)){
    const peers=projectGroups(items()).flatMap(group=>group.entries.map(({r})=>r)).filter(item=>projectOwner(item)===projectOwner(r))
    const index=peers.findIndex(item=>item.id===selection.project)
    neighbor=peers.slice(index+1).find(item=>!removedIDs.has(item.id))||peers.slice(0,index).reverse().find(item=>!removedIDs.has(item.id))
   }
   if(await commit(()=>{
     if(r.type==='mail')updateMailboxLinks(r)
     if(r.type==='project'){
      for(const project of removed)detachTodos(project)
      if(!cascade){
       const parent=projectParent(r)
       for(const child of projectChildren(r)){
        if(parent)child.parentKey=projectKey(parent)
        else delete child.parentKey
       }
      }
     }
     db.items=db.items.filter(x=>!removedIDs.has(x.id))
   },r.type==='project'?{removeProjects:[...removedIDs]}:{})){
    for(const item of removed){
     tabGroups.delete(item.id)
     await native('remove',item.id).catch(report)
    }
    if(neighbor)selection.project=neighbor.id
    render()
   }
   break
  }
  case 'checkForUpdates':
   if(checkingUpdate)break
   setCheckingUpdate(true)
   try{await native('checkForUpdates')}
   finally{setCheckingUpdate(false)}
   break
  case 'releaseNotes':await native('external','https://github.com/Jiawang-Hu/WorkNook/releases');break
  case 'recognitionSettings':await recognitionSettings();break
  case 'settings':
   dialog('设置',`${button('close','close','关闭设置','settingsClose',20)}
    <section class="settingsGroup" aria-labelledby="settingsGeneralTitle">
     <h3 class="settingsGroupTitle" id="settingsGeneralTitle">通用设置</h3>
     <div class="settingsPanel">
     <section class="settingsRow settingsUpdate" aria-labelledby="settingsUpdateTitle">
      <span class="settingsIcon">${icon('refresh',24)}</span>
      <div class="settingsCopy">
       <h3 id="settingsUpdateTitle">软件更新</h3>
       <p>当前版本 <span class="settingsVersion">${appVersion?'v'+esc(appVersion):'未知'}</span></p>
       <button type="button" class="link settingsRelease" data-act="releaseNotes">在 GitHub 查看发布记录${icon('open',13)}</button>
      </div>
      <button type="button" class="outline updateCheck" data-act="checkForUpdates" aria-busy="${checkingUpdate}" ${checkingUpdate?'disabled':''}><span>${updateCheckLabel()}</span></button>
     </section>
     <section class="settingsRow">
      <span class="settingsIcon">${icon('bot',24)}</span>
      <div class="settingsCopy"><h3>智能识别</h3><p>备忘录图片文字识别和语义检索</p></div>
      <button type="button" class="outline" data-act="recognitionSettings">配置服务</button>
     </section>
     </div>
    </section>
    ${exitSettingsPanel()}`,'close','完成','','settingsDialog')
   mountExitSettings()
   $('#dialog [type=submit]').focus()
   break
  case 'open':case 'loginAccount':if(r)await openEntry(r);break
  case 'details':await show(true);break
  case 'switchTab':if(r)await activateTab(tabsFor(r.id).find(t=>t.id===id));break
  case 'newTab':await openBrowser(r,true);break
  case 'closeActiveTab':case 'closeTab':
   if(r)await closeTab(r,id||lastTab(webID)?.id)
   break
  case 'editAddress':editAddress();break
  case 'external':await native('external',r.url);break
  case 'home':await native('home',r.id);break
  case 'retryOutlook':if(webID===r.id)await native('retryOutlook',r.id);break
  case 'back':case 'forward':case 'refresh':await native(action);break
  case 'copy':{
   const key=el.dataset.key
   const value=r.type==='mail'&&key==='user'?mailLabel(r).account:r[key]
   await native('copy',value,{secret:key==='pass'})
   if(r.type==='mail'){
     const original=el.innerHTML
     el.disabled=true
     el.innerHTML=icon('check',17)+'<span>已复制</span>'
     setTimeout(()=>{el.innerHTML=original;el.disabled=false},1200)
   }else notify(key==='pass'?'密码已复制，30 秒后清除':'已复制')
   break
  }
  case 'reveal':
   if($('#secret').dataset.visible){conceal();break}
   clearTimeout(maskTimer)
   showDetailPassword(r.pass)
   maskTimer=setTimeout(conceal,15000)
   break
  case 'formEye':{
   const input=$('#pass')
   input.type=input.type==='text'?'password':'text'
   el.innerHTML=icon(input.type==='text'?'eyeOff':'eye')
   break
  }
 }
}
async function updateMailIdentity(data){
 if(!db||!data.signedIn)return
 const r=db.items.find(x=>x.type==='mail'&&x.id===data.id)
 const tab=lastTab(data.id)
 const account=data.loginInput
 if(!r||r.url!==data.home||!tab||tab.id!==data.tab||!validMailLogin(account))return
 if(busy||$('.confirmationDialog')||formItem?.id===r.id){
   pendingLabels.set(r.id,data)
   return
 }
 const label=mailLabel(r)
 const provider=providerFor(r.url)
 const savedSpelling=account.toLowerCase()===label.account.toLowerCase()
 const user=provider==='QQ 邮箱'&&/^[1-9]\d{4,11}$/.test(account)?account+'@qq.com':
   !account.includes('@')&&savedSpelling&&label.address?account+label.address.slice(label.address.indexOf('@')):account
 const changed=loginKey(label.login)!==loginKey(user)
 if(user===r.user&&account===label.account)return
 const saving=commit(()=>{
   if(changed)updateMailboxLinks(r,{...r,user,loginInput:account})
   r.name=label.alias
   r.user=user
   r.loginInput=account
   if(changed)r.pass=''
   r.updated=Date.now()
   delete r.detectedAccount
 },{keepDialog:true})
 savingMailIdentity=saving
 const saved=await saving
 if(savingMailIdentity===saving)savingMailIdentity=null
 if(!saved||db.items.find(item=>item.id===data.id)!==r)return
 // Refresh both views without recreating the browser or closing a dialog.
 if(section==='mail'){
   list()
   if(r===current()&&$('.mailDetail'))$('.mailDetail').outerHTML=mailDetail(r)
   if(r===current()&&$('.tabStrip'))refreshMailTabLabels(r)
 }else if(section==='account'){
   if(searchQuery())list()
   if($('.accountDetail'))$('.accountDetail').outerHTML=accountDetail(current())
 }
}
function receive(command,data){
 if(command==='materialTreeDrag'||command==='materialTreeDropStart'||command==='materialTreeDropFinish'){
  const tree=$('.materialTree')
  if(!tree||tree.dataset.owner!==data.id)return
  if(command==='materialTreeDrag')tree.treeDrag(data)
  else if(command==='materialTreeDropStart')tree.treeDropStart()
  else tree.treeDropFinish(data).catch(report)
  return
 }
 if(command==='materialMenu'){
  const panel=$('.materials')
  if(panel&&panel.dataset.owner===data.id&&!$('#dialog'))panel.menuAt(data.x,data.y)
  return
 }
 if(command==='materialDrag'||command==='materialShortcut'){
  const panel=activeMaterialPanel()
  if(data.id!==panel?.dataset.owner||!materialTarget(panel))return
  if(command==='materialDrag')return materialDrag(data.state)
  if(!busy&&materialKeysEnabled())panel.handleKey(data.key,true)
  return
 }
 if(command==='materialError')return notify(data.message,true)
 if(command==='conceal')return conceal()
 if(command==='tabTitle'){
   updateTabTitle(data)
   return
 }
 if(command==='openLinkTab'){
   if(webID===data.id&&lastTab(webID)?.id===data.tab&&!busy)
    openBrowser(current(),true,data.url)?.catch(report)
   return
 }
 if(command==='loginFieldChanged')return notify('登录框已变化，请重新选择账号',true)
 if(command==='chooseLogin'){
   if(data.tab&&lastTab(webID)?.id!==data.tab)return
   if(!webID||data.id!==webID||data.origin!==$('.webbar')?.dataset.origin)return
   if(['edit','prepareLogin','fillLogin'].includes(data.action))run(data.action).catch(report)
   return
 }
 if(command==='mailIdentity')return updateMailIdentity(data)
 if(command==='address'){
   if(!webID||data.id!==webID)return
   if(data.tab){
    const tab=lastTab(webID)
    if(tab?.id!==data.tab)return
    $('.tabURL').dataset.url=data.url
   }
   $('[data-act=refresh]').disabled=!!data.blank
   $('[data-act=external]').disabled=!!data.blank
   const address=$('.address'),text=data.blank?'输入网址':data.host
   if(address.textContent!==text)address.textContent=text
   address.title=text
   $('.retryOutlook').hidden=!data.retryOutlook
   $('.webbar').dataset.origin=data.loginOrigin||''
   $('.loading').style.width=data.error||data.progress>=1?'0':(data.progress*100)+'%'
   $('[data-act=back]').disabled=!data.back
   $('[data-act=forward]').disabled=!data.forward
   const secure=data.https&&!data.error
   $('.protocol path').setAttribute('d',secure?paths.lock:paths.globe)
   return
 }
 if($('#dialog'))return
 closeRowMenu()
 run(command).catch(report)
}
document.addEventListener('input',e=>{
 const form=e.target.form
 if(!form?.matches('.mailboxForm'))return
 clearFormError()
 if(e.target.id==='user'||e.target.id==='url')updateMailboxForm(form)
})
document.addEventListener('submit',e=>{
 if(!e.target.matches('.mailboxForm'))return
 e.preventDefault()
 run('saveMailbox').catch(report)
})
document.addEventListener('click',e=>{
 const el=e.target.closest('[data-act]')
 if(el?.dataset.act!=='rowMore')closeRowMenu()
 if(!e.target.closest('.todoGroupBy'))closeTodoGrouping()
 if(!e.target.closest('.filter'))closeFilterMenu()
 if(el)run(el.dataset.act,el).catch(report)
 else if(e.target.matches('form input:not([type=checkbox],[type=radio]),form textarea')){
  focusLocalField(e.target).catch(report)
 }
})
document.addEventListener('wheel',e=>{
 const strip=e.target.closest('.tabList')
 if(strip&&Math.abs(e.deltaY)>Math.abs(e.deltaX)&&strip.scrollWidth>strip.clientWidth){
  e.preventDefault()
  strip.scrollLeft+=e.deltaY
 }
},{passive:false})
document.addEventListener('keydown',e=>{
 if(e.isComposing||busy||!db||$('.confirmationDialog'))return
 if(!e.altKey&&!e.ctrlKey&&materialKey(e,e.key.length===1?e.key.toLowerCase():e.key,e.metaKey))return
 if($('#rowMenu')){
   if(e.key==='Escape'){
    $('[data-act=rowMore][aria-expanded=true]')?.focus()
    closeRowMenu()
   }else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault()
    const options=$$('#rowMenu button')
    const index=options.indexOf(document.activeElement)
    options[(index+options.length+(e.key==='ArrowDown'?1:-1))%options.length].focus()
   }
   return
 }
 if(e.key==='Escape'){
   if(closeFilterMenu(true))return
   if($('.siteShade'))closePlatform()
   else if($('#dialog'))dismiss()
   else if($('#q')?.value){$('#q').value='';list()}
   else if($('#filter')?.value)clearFilter()
   else conceal()
   return
 }
 if($('#dialog')||!current()||e.target.matches?.('select,.todoChoices input'))return
 if(e.key==='Enter'&&document.activeElement===$('#q')){
   e.preventDefault()
   const results=listed()
   const target=results.find(r=>r.id===selection[section])||results[0]
   if(target)select(target.id)
   $('#q').blur()
 }
 if(['ArrowDown','ArrowUp'].includes(e.key)){
  e.preventDefault()
  step(e.key==='ArrowDown'?1:-1)
 }
})
init()
