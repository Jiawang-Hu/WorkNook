'use strict'

// Match hosts, never path/query text. Unknown sites keep their own hostname.
const accountSites = {
 'Claude':['claude.ai'], 'ChatGPT':['chatgpt.com','chat.openai.com'],
 'GitHub':['github.com'], 'Vercel':['vercel.com'], 'Cloudflare':['cloudflare.com'],
 'AWS':['aws.amazon.com','amazonaws.com'], 'Docker':['docker.com'], 'Stripe':['stripe.com'],
 'Gmail':['mail.google.com'], 'Google':['google.com'], 'Outlook':['outlook.live.com','outlook.office.com'],
 'Figma':['figma.com'], 'Notion':['notion.so','notion.com'], 'Linear':['linear.app']
}
function accountLabel(r){
 const name=r.name.trim()
 const suffix=name.match(/^(.+?)\s*[（(]([^()（）]+)[）)]$/)
 const usage=r.usage||suffix?.[2].trim()||''
 const base=suffix&&suffix[2].trim()===usage?suffix[1]:name
 const title=usage&&base===name?name+'（'+usage+'）':name
 let host='',hostname=''
 if(r.url){
  try{const url=new URL(r.url);host=url.host;hostname=url.hostname.replace(/^www\./,'')}catch{}
 }
 const brand=Object.keys(accountSites).find(site=>hostname?
  accountSites[site].some(domain=>hostname===domain||hostname.endsWith('.'+domain)):
  new RegExp('^'+site+'(?![a-z0-9])','i').test(base))
 return {service:r.platformName||brand||hostname||base,brand,usage,title,base,host}
}
function accountGroups(rows,query){
 const groups=new Map()
 for(const r of rows){
  const label=accountLabel(r)
  if(query&&![label.title,r.user,label.host].some(text=>text?.toLowerCase().includes(query)))continue
  const key=label.service.toLowerCase()
  if(!groups.has(key))groups.set(key,{...label,entries:[]})
  groups.get(key).entries.push({r,title:label.title,host:label.host})
 }
 return [...groups.values()]
}
function accountLogo({service,brand}){
 return logo({type:'account',name:service,brand})
}
function accountList(groups,total,query,selected){
 const cards=groups.map(group=>{
  const {service,entries}=group
  const open=query||entries.some(({r})=>r.id===selected)
  const titles=new Set(entries.map(entry=>entry.title))
  const duplicate=titles.size!==entries.length
  const children=entries.map(({r,title,host})=>{
   const userMatches=query&&r.user?.toLowerCase().includes(query)
   const hostMatches=query&&host.toLowerCase().includes(query)
   const subtitle=[duplicate||userMatches?r.user:'',hostMatches?host:''].filter(Boolean).join(' · ')
   const hint=[title,r.user,hostMatches?host:''].filter(Boolean).join(' · ')
   return `
   <div class="actionRow">
    <button class="item ${selected===r.id?'selected':''}" data-act="select" data-id="${esc(r.id)}" aria-pressed="${r.id===selected}" title="${esc(hint)}">
     <span class="truncate">${esc(title)}${subtitle?`<small>${esc(subtitle)}</small>`:''}</span>
    </button>
    ${rowMore(r.id,duplicate?title+' · '+r.user:title)}
   </div>`
  }).join('')
  return `<details class="accountGroup" ${open?'open':''}>
   <summary>${icon('down',16)}${accountLogo(group)}<b title="${esc(service)}">${esc(service)}</b><span class="accountCount">${entries.length}</span></summary>
   <div class="accountChildren">${children}</div>
  </details>`
 }).join('')
 return `<button class="accountAll" data-act="allAccounts">全部<span class="accountCount">${total}</span></button>`+
  (cards||(query?noMatches():''))
}
function accountSuggestions(r){
 return !!r.user
}
function accountDetail(r){
 const label=accountLabel(r)
 const openTitle='在 WorkNook 中打开登录页'
 const fillTitle=accountSuggestions(r)?'打开登录页后，点击空白登录框选择此账号':openTitle
 const disabled=r.url?'':'disabled'
 const copy=(key,title)=>button('copy','copy','复制'+title,'',19,`data-key="${key}"`)
 const site=r.url?`<button class="link" data-act="open" title="${openTitle}">${esc(r.url.replace(/^(https:\/\/[^/]+)\/$/,'$1'))}</button>`:''
 return `<div class="detail sheet accountDetail" data-account-id="${esc(r.id)}">
  <div class="heading">
   ${accountLogo(label)}
   <div class="accountTitle"><h1 title="${esc(label.title)}">${esc(label.title)}</h1>
    <div class="accountTags"><b title="${esc(label.service)}">${esc(label.service)}</b></div>
   </div>
   <div class="tools">${button('delete','trash','移除账号')}</div>
  </div>
  ${detailField('user','账号',esc(r.user),r.user?copy('user','账号'):'')}
  ${detailPassword(r.pass,copy('pass','密码'))}
  ${authenticatorField(r)}
  ${detailField('link','登录网址',site,r.url?copy('url','登录网址'):'')}
  ${detailField('note','备注',r.note?`<div class="note">${esc(r.note)}</div>`:'')}
  <div class="actions">
   <button class="outline" data-act="edit">${icon('edit',16)}编辑账号</button>
   <button class="primary" data-act="loginAccount" ${disabled} title="${r.url?fillTitle:'请先编辑账号并填写登录网址'}">打开登录页${icon('arrow',19)}</button>
  </div>
 </div>`
}

// An empty saved list means the user removed every preset.
const defaultPlatforms=[
 {id:'claude',name:'Claude',url:'https://claude.ai/'},
 {id:'chatgpt',name:'ChatGPT',url:'https://chatgpt.com/'},
 {id:'github',name:'GitHub',url:'https://github.com/login'}
]
const platforms=()=>db.accountPlatforms??defaultPlatforms
const platformById=id=>platforms().find(site=>site.id===id)
function platformFor(r){
 if(!r?.url)return
 let host
 try{host=new URL(r.url).host}catch{return}
 const candidates=platforms().filter(site=>new URL(site.url).host===host)
 if(r.platformId)return candidates.find(site=>site.id===r.platformId)
 return candidates.find(site=>site.url===r.url)||candidates[0]
}
const platformLogo=site=>accountLogo({service:site.name,brand:accountLabel(site).brand})
function platformCards(selected){
 const cards=platforms().map(site=>`
  <button type="button" class="platformTile" data-act="pickPlatform" data-id="${esc(site.id)}"
   title="${esc(site.url)}" aria-pressed="${selected===site.id}">${platformLogo(site)}<span class="platformName">${esc(site.name)}</span></button>`
 ).join('')
 return cards+`<button class="platformTile customSite" type="button" data-act="newPlatform" aria-pressed="${!selected}">
  ${icon('plus',26)}<span>自定义网站</span></button>`
}
function platformIdentity(site){
 return `${platformLogo(site)}<div class="siteText">
  <b title="${esc(site.name)}">${esc(site.name)}</b>
  <span dir="ltr" title="${esc(site.url)}">${esc(site.url)}</span>
 </div>`
}
function platformRows(){
 return platforms().map(site=>`
  <li class="siteRow">
   ${platformIdentity(site)}
   <button type="button" class="siteEdit" data-act="editPlatform" data-id="${esc(site.id)}" aria-label="编辑 ${esc(site.name)}">${icon('edit',16)}编辑</button>
   ${button('removePlatform','trash','删除 '+site.name,'',18,`data-id="${esc(site.id)}"`)}
  </li>`).join('')||'<li class="none">还没有网站，点下方「添加网站」创建。</li>'
}
function accountEditor(r){
 const label=r&&accountLabel(r)
 const site=platformFor(r)
 const star='<span class="required" aria-hidden="true">*</span>'
 const required=r?'':'required'
 const content=`
  <div class="platformSection">
   <div class="accountFormLine"><h3>选择平台</h3><button type="button" class="link" data-act="managePlatforms" aria-haspopup="dialog">${icon('settings',15)}管理网站</button></div>
   <div class="platformGrid" role="group" aria-label="选择平台">${platformCards(site?.id)}</div>
  </div>
  <div class="accountInfo">
   <h3 class="accountFormLine">账号信息</h3>
   <div class="accountFields">
    ${input('name','账号名称 '+star,label?.base,'如：Claude Pro（个人）','required')}
    ${input('user','账号 / 邮箱 '+star,r?.user,'输入账号或邮箱','required spellcheck="false"')}
    <div class="control"><label for="pass">密码 ${r?'':star}</label>
     <div class="fieldInput"><input id="pass" autocomplete="new-password" type="password" maxlength="2048" placeholder="输入密码" ${required}>
      ${button('formEye','eye','显示或隐藏密码')}</div>
    </div>
    <div class="control"><label for="url">登录网址 ${r?'':star}</label>
     <div class="fieldInput"><input id="url" autocomplete="off" spellcheck="false" maxlength="2048" placeholder="https://" value="${esc(r?.url)}" ${required}>
      ${button('previewURL','open','在 WorkNook 中预览网址')}</div>
    </div>
   </div>
   ${environmentOption(r)}
   <div class="accountOptions">
   <button type="button" class="extrasToggle" data-act="setupOTP" aria-haspopup="dialog">${otpOption(r?.totp)}</button>
   <button type="button" class="extrasToggle" data-act="extras" aria-expanded="false" aria-controls="accountExtras">
    ${icon('note',19)}用途与备注
    <span class="extrasStatus">${label?.usage||r?.note?'已填写':'选填'}</span>
    <span class="extrasAction">展开</span>${icon('down',18,'chevron')}
   </button>
   </div>
   <div class="accountFields" id="accountExtras" hidden>
    ${input('usage','用途标签',label?.usage,'个人、工作或团队')}
    <label class="control">备注<textarea id="note" maxlength="20000" placeholder="选填">${esc(r?.note)}</textarea></label>
   </div>
  </div>`
 dialog(r?'编辑账号':'添加账号',content,'submit',r?'保存':'创建',r?'<button class="red" type="button" data-act="delete">移除账号</button>':'')
 formItem=r
 const form=$('#dialog')
 form.classList.add('accountEditor')
 form.totp=r?.totp
 form.parentElement.classList.add('accountShade')
 form.dataset.platform=site?.id||''
 $('#dialog h2').insertAdjacentHTML('beforeend',button('close','close','关闭','',23))
 $('#pass').value=r?.pass||''
 $('#url').oninput=()=>{
  const chosen=platformById(form.dataset.platform)
  if(!chosen)return
  let matches=false
  try{matches=new URL(checkedURL($('#url').value.trim())).host===new URL(chosen.url).host}catch{}
  if(!matches)drawPlatforms('')
 }
}
function drawPlatforms(id){
 $('#dialog').dataset.platform=id
 $('.platformGrid').innerHTML=platformCards(id)
}
function pickPlatform(site){
 drawPlatforms(site.id)
 $('#url').value=site.url
 $('.platformTile[aria-pressed=true]').scrollIntoView({block:'nearest'})
 $('#name').focus()
}
function openSiteLayer(){
 conceal()
 $('#dialog').inert=true
 $('#overlay').insertAdjacentHTML('beforeend','<div class="shade siteShade"></div>')
}
function managePlatforms(){
 openSiteLayer()
 $('.siteShade').innerHTML=`
  <section class="dialog" id="platformManager" role="dialog" aria-modal="true" aria-label="管理网站" tabindex="-1">
   <h2>管理网站${button('closeManager','close','关闭网站管理','',21)}</h2>
   <ul class="siteRows">${platformRows()}</ul>
   <div class="foot">
    <button type="button" class="link" data-act="newPlatform">${icon('plus',18)}添加网站</button>
    <div class="spacer"></div>
    <button type="button" class="primary" data-act="closeManager">完成</button>
   </div>
  </section>`
 $('#platformManager').focus()
}
function platformEditor(site,remove=false){
 const manager=$('#platformManager')
 if(manager)manager.hidden=true
 else openSiteLayer()
 const title=remove?'删除网站':site?'编辑网站':'添加自定义网站'
 const content=remove?
  '<p class="hint">删除此网站？已保存的账号和登录网址会保留。</p>':
  input('siteName','网站名称',site?.name,'如：Vercel','required')+
  input('siteURL','登录网址',site?.url,'https://','required spellcheck="false"')
 $('.siteShade').insertAdjacentHTML('beforeend',`<form class="dialog" id="siteDialog" role="dialog" aria-modal="true" aria-label="${title}">
  <h2>${title}</h2>${site?`<div class="siteRow">${platformIdentity(site)}</div>`:''}${content}
  <div class="foot"><div class="spacer"></div><button type="button" data-act="cancelPlatform" class="cancel">取消</button>
   <button type="submit" class="${remove?'danger':'primary'}">${remove?'删除':'保存网站'}</button></div>
 </form>`)
 $('#siteDialog').onsubmit=e=>{e.preventDefault();savePlatform(site,remove).catch(report)}
 $(remove?'[data-act=cancelPlatform]':'#siteName').focus()
}
function closePlatform(){
 clearFormError()
 const manager=$('#platformManager')
 if(manager&&$('#siteDialog')){
  $('#siteDialog').remove()
  manager.hidden=false
  manager.focus()
  return
 }
 $('.siteShade').remove()
 $('#dialog').inert=false
 $(manager?'[data-act=managePlatforms]':'.customSite').focus()
}
async function savePlatform(old,remove){
 const name=remove?old.name:$('#siteName').value.trim()
 if(!name)return notify('请填写网站名称',true)
 const sites=platforms().slice()
 let site
 if(!remove){
  if(sites.some(s=>s.id!==old?.id&&s.name.toLowerCase()===name.toLowerCase()))return notify('网站名称已存在',true)
  let url
  try{url=checkedURL($('#siteURL').value.trim());if(!url)throw Error()}
  catch{return notify('请填写有效的 HTTPS 网址',true)}
  site={id:old?.id||uuid(),name,url}
 }
 if(!old)sites.push(site)
 else{
  const index=sites.findIndex(entry=>entry.id===old.id)
  if(remove)sites.splice(index,1)
  else sites[index]=site
 }
 if(!await commit(()=>{db.accountPlatforms=sites},{keepDialog:true}))return
 closePlatform()
 const selected=$('#dialog').dataset.platform
 if(!$('#platformManager'))return pickPlatform(site)
 const list=$('.siteRows')
 list.innerHTML=platformRows()
 if(!old)list.scrollTop=list.scrollHeight
 if(selected===old?.id&&!remove&&!formItem&&$('#url').value===old.url)$('#url').value=site.url
 drawPlatforms(platformById(selected)?.id||'')
 $('#url').oninput()
}
