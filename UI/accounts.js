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
 let host='',hostname=''
 if(r.url){
  try{const url=new URL(r.url);host=url.host;hostname=url.hostname.replace(/^www\./,'')}catch{}
 }
 const brand=Object.keys(accountSites).find(site=>
  accountSites[site].some(domain=>hostname===domain||hostname.endsWith('.'+domain)))
 return {service:r.platformName?.trim()||brand||hostname||'未设置网站',brand,host}
}
function accountName(r){
 return r.user?.trim()||r.name?.trim()||'未填写账号'
}
const loginKey=value=>value?.trim().toLowerCase()||''
// Normalize only the mailbox lookup. Keep the website's login and password
// exactly as saved, including on older accounts.
function loginAddress(value){
 if(typeof value!=='string'||!/[@＠]/.test(value))return ''
 return value.replace(/[\u200B\u200E\u200F\u2060\uFEFF]/g,'').trim()
  .replace(/\s*[@＠]\s*/g,'@').replace(/[．。]/g,'.')
}
function accountMailboxes(){
 const byId=new Map(),byAddress=new Map(),duplicates=new Set()
 for(const r of db?.items||[]){
  if(r.type!=='mail'||r.sample)continue
  const {address,alias,service}=mailLabel(r)
  if(!address)continue
  const mail={id:r.id,address,alias,service,url:r.url}
  byId.set(r.id,mail)
  const key=loginKey(address)
  const first=byAddress.get(key)
  if(first)duplicates.add(key)
  // Prefer the provider's own inbox, then keep the first in list order.
  const home=first&&mailLoginURL(key)
  if(!first||(home&&mail.url===home&&first.url!==home))byAddress.set(key,mail)
 }
 // A saved choice can distinguish two copies of the same address, but
 // never overrides the login, even for accounts saved by older versions.
 function resolve(r){
  const key=loginKey(loginAddress(r.user)),preferred=byId.get(r.mailId)
  if(preferred&&loginKey(preferred.address)===key)return preferred
  return byAddress.get(key)
 }
 return {byId,byAddress,duplicates,resolve}
}
// Plan the batch before saving. Only the address crosses from a website
// account to a mailbox, never the website URL, password or other metadata.
function missingAccountMailboxes(accounts){
 const existing=accountMailboxes().byAddress
 const missing=new Map()
 for(const r of accounts){
  if(r.type!=='account'||r.sample||typeof r.user!=='string')continue
  // Don't recreate a removed mailbox on launch. Saving the login again
  // re-evaluates it, and a newly available address always resolves above.
  if(r.mailId==='')continue
  const user=loginAddress(r.user)
  const key=loginKey(user)
  if(!key||existing.has(key)||!validMailAddress(user))continue
  if(!missing.has(key)){
   const mail=mailboxRecord(mailLoginURL(user),user)
   missing.set(key,{mail,accounts:[]})
  }
  missing.get(key).accounts.push(r)
 }
 return [...missing.values()]
}
function addAccountMailboxes(additions){
 for(const {mail,accounts} of additions){
  db.items.push(mail)
  for(const r of accounts)r.mailId=mail.id
 }
}
function linkedAccounts(mail){
 const {resolve}=accountMailboxes()
 return db.items.filter(r=>r.type==='account'&&!r.sample&&resolve(r)?.id===mail.id)
}
// A new browser profile can replace the mailbox ID without changing its
// address. Never transfer website accounts to a different signed-in user.
function updateMailboxLinks(previous,next){
 const id=next&&loginKey(mailAddress(previous))===loginKey(mailAddress(next))?next.id:''
 if(id===previous.id)return
 // Remember removal even for a legacy link inferred from the address.
 for(const r of linkedAccounts(previous))r.mailId=id
}
function accountGroups(rows,query){
 const groups=new Map()
 const mailboxes=query&&accountMailboxes()
 for(const r of rows){
  const label=accountLabel(r)
  const title=accountName(r)
  const mail=query&&mailboxes.resolve(r)
  const match=mail&&[mail.alias,mail.address].find(text=>text.toLowerCase().includes(query))
  if(query&&!match&&![title,label.service,label.host].some(text=>text.toLowerCase().includes(query)))continue
  const key=label.service.toLowerCase()
  if(!groups.has(key))groups.set(key,{...label,entries:[]})
  groups.get(key).entries.push({r,title,host:label.host,match})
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
  const children=entries.map(({r,title,host,match})=>{
   const subtitle=query&&host!==title.toLowerCase()&&host.toLowerCase().includes(query)?host:
    match&&!title.toLowerCase().includes(query)?match:''
   const hint=subtitle?title+' · '+subtitle:title
   return `
   <div class="actionRow">
    <button class="item ${selected===r.id?'selected':''}" data-act="select" data-id="${esc(r.id)}" aria-pressed="${r.id===selected}" title="${esc(hint)}">
     <span class="truncate">${esc(title)}${subtitle?`<small>${esc(subtitle)}</small>`:''}</span>
    </button>
    ${rowMore(r.id,title)}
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
function mailAccountsField(r){
 const accounts=linkedAccounts(r)
 if(!accounts.length)return ''
 const address=loginKey(mailAddress(r))
 const links=accounts.map(account=>{
  const label=accountLabel(account),name=accountName(account)
  const title=label.service+(loginKey(name)===address?'':' · '+name)
  return `<button class="relatedEntry" data-act="mailAccount" data-id="${esc(account.id)}" title="${esc(label.service+' · '+name)}">
   ${accountLogo(label)}<span>${esc(title)}</span>${icon('right',15)}</button>`
 }).join('')
 return detailField('account','关联账号',`<div class="mailAccounts">${links}</div>`)
}
function accountDetail(r){
 const label=accountLabel(r)
 const siteName=esc(label.service)
 const openTitle='在默认浏览器中打开登录页'
 const disabled=r.url?'':'disabled'
 const copy=(key,title)=>button('copy','copy','复制'+title,'',19,`data-key="${key}"`)
 const mail=accountMailboxes().resolve(r)
 const user=esc(r.user)
 const login=mail?`<div class="accountLogin"><span${user?'':' class="dim"'}>${user||'未填写'}</span>
  <button type="button" class="accountMailShortcut" data-act="openAccountMail" data-id="${esc(mail.id)}" title="已关联邮箱 · ${esc(mail.service)}">
   ${logo({type:'mail',url:mail.url},16)}<span>打开邮箱</span>${icon(mail.url?'open':'right',13)}
  </button></div>`:user
 const site=r.url?`<button class="link" data-act="open" title="${openTitle}">${esc(r.url.replace(/^(https?:\/\/[^/]+)\/$/,'$1'))}</button>`:''
 return `<div class="detail sheet accountDetail">
  <div class="heading">
   ${accountLogo(label)}
   <h1 title="${siteName}">${siteName}</h1>
   <div class="tools">${button('delete','trash','移除账号')}</div>
  </div>
  ${detailField('user','账号',login,r.user?copy('user','账号'):'')}
  ${detailPassword(r.pass,copy('pass','密码'))}
  ${detailField('link','登录网址',site,r.url?copy('url','登录网址'):'')}
  <div class="actions">
   <button class="outline" data-act="edit">${icon('edit',16)}编辑账号</button>
   <button class="primary" data-act="loginAccount" ${disabled} title="${r.url?openTitle:'请先编辑账号并填写登录网址'}">在浏览器中打开${icon('open',19)}</button>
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
function mailPickerRows(mailboxes){
 const counts=new Map()
 return [...mailboxes.byId.values()].map(mail=>{
  const key=loginKey(mail.address)
  const parts=[mail.alias,mail.service]
  if(mailboxes.duplicates.has(key)){
   counts.set(key,(counts.get(key)||0)+1)
   parts.push(counts.get(key))
  }
  const detail=parts.filter(Boolean).join(' · ')
  return {mail,detail,search:loginKey(mail.address+' '+detail)}
 })
}
function mailPickerOption({mail,detail}){
 return {key:mail.id,title:mail.address+' · '+detail,content:`${logo({type:'mail',url:mail.url},24)}
  <span>${esc(mail.address)}<small>${esc(detail)}</small></span>`}
}
function mountAccountMail(r){
 const input=$('#user'),mailboxes=accountMailboxes()
 const rows=mailPickerRows(mailboxes)
 let login=loginKey(loginAddress(input.value))
 let selected=r&&mailboxes.resolve(r)
 function sync(){
  const next=loginKey(loginAddress(input.value))
  if(next===login)return
  login=next
  selected=mailboxes.byAddress.get(login)
 }
 mountSearchPicker($('.accountPicker'),{
  selected:()=>selected?rows.find(row=>row.mail===selected):undefined,
  search(query){
   const term=loginAddress(query)||query
   if(!term)return rows
   const at=term.indexOf('@')
   if(at<0)return rows.filter(row=>row.search.includes(term))
   const local=term.slice(0,at),domain=term.slice(at+1)
   return rows.filter(row=>{
    if(row.search.includes(term))return true
    const [name,host]=loginKey(row.mail.address).split('@')
    return name.includes(local)&&host.startsWith(domain)
   })
  },
  option:mailPickerOption,
  empty:rows.length?'':'暂无可选邮箱，可以直接输入账号',
  onInput:sync,
  onChoose(row){
   selected=row.mail
   input.value=selected.address
   login=loginKey(input.value)
  }
 })
 input.readMailId=()=>{
  sync()
  return accountMailboxes().resolve({user:input.value,mailId:selected?.id})?.id
 }
}
function accountEditor(r){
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
    <div class="control"><label for="user">账号 / 邮箱 ${star}</label>
     <div class="fieldInput accountPicker">
      <input id="user" name="user" value="${esc(r?.user)}" placeholder="输入账号或搜索邮箱" required maxlength="240"
       autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="accountMailMenu">
      <button type="button" class="pickerButton" aria-haspopup="listbox" aria-expanded="false" aria-controls="accountMailMenu">选择邮箱${icon('down',16)}</button>
      <div class="pickerMenu" id="accountMailMenu" role="listbox" aria-label="已有邮箱" hidden></div>
     </div>
    </div>
    <div class="control"><label for="pass">密码 ${r?'':star}</label>
     <div class="fieldInput"><input id="pass" autocomplete="new-password" type="password" maxlength="2048" placeholder="输入密码" ${required}>
      ${button('formEye','eye','显示或隐藏密码')}</div>
    </div>
    <div class="control accountURL"><label for="url">登录网址 ${r?'':star}</label>
     <div class="fieldInput"><input id="url" autocomplete="off" spellcheck="false" placeholder="example.com" value="${esc(r?.url)}" ${required}>
      ${button('openDraftURL','open','在默认浏览器中打开网址')}</div>
    </div>
   </div>
  </div>`
 dialog(r?'编辑账号':'添加账号',content,'submit',r?'保存':'创建',r?'<button class="red" type="button" data-act="delete">移除账号</button>':'')
 formItem=r
 const form=$('#dialog')
 form.classList.add('accountEditor')
 form.parentElement.classList.add('accountShade')
 form.dataset.platform=site?.id||''
 $('#dialog h2').insertAdjacentHTML('beforeend',button('close','close','关闭','',23))
 $('#pass').value=r?.pass||''
 mountAccountMail(r)
 $('#url').oninput=()=>{
  const chosen=platformById(form.dataset.platform)
  if(!chosen)return
  let matches=false
  try{matches=new URL(checkedURL($('#url').value)).host===new URL(chosen.url).host}catch{}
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
 $('#user').focus()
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
  input('siteURL','登录网址',site?.url,'example.com','required spellcheck="false"',null)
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
  try{url=checkedURL($('#siteURL').value);if(!url)throw Error()}
  catch{return notify('请填写有效的网址',true)}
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
