'use strict'
function mailAddress(r){
 const account=mailLabel(r).account
 return /^[^@\s]+@[^@\s]+$/.test(account)?account:''
}
function passwordField(label,placeholder){
 return `<div class="control mailPassword"><label for="pass">${label}</label><div class="password">
 <input id="pass" autocomplete="new-password" type="password" placeholder="${placeholder}" maxlength="2048">${button('formEye','eye','显示或隐藏密码')}</div></div>`
}
function mailDetail(r){
 const {title,service}=mailLabel(r),user=mailAddress(r)
 const copy=(key,label)=>`<button class="mailAction" data-act="copy" data-key="${key}">${icon('copy',16)}<span>复制${label}</span></button>`
 return `<div class="detail sheet mailDetail">
  <div class="heading">${logo(r,44)}<h1>${esc(title)}</h1>
   <div class="tools">${button('delete','trash','移除邮箱')}</div>
  </div>
  ${detailField('mail','邮箱',esc(user||service),user?copy('user','账号'):'')}
  ${detailField('lock','密码',r.pass?'••••••••••••':'',r.pass?copy('pass','密码'):'')}
  ${detailField('globe','网页登录',esc(r.url))}
  <div class="actions">
   <button class="outline" data-act="edit">${icon('edit',16)}编辑邮箱</button>
   <button class="primary" data-act="open">打开邮箱${icon('arrow',17)}</button>
  </div>
 </div>`
}
function qqMailNumber(r){
 return r.type==='mail'&&r.url===providers['QQ 邮箱']&&/^[1-9]\d+@qq\.com$/i.test(mailAddress(r))
}
function loginUser(r){
 if(r.type==='mail')return mailAddress(r)
 return r.type==='account'&&accountSuggestions(r)?r.user:''
}
// The native suggestion menu receives only the label and availability.
function loginSummary(){
 const r=current()
 if(!webID||!r||r.id!==webID||r.sample)return null
 const user=loginUser(r)
 if(r.type!=='mail'&&!user)return null
 return {id:r.id,user,saved:!!r.pass}
}
async function fillLogin(r,origin){
 const user=loginUser(r)
 if(!user||!origin||webID!==r.id||current()!==r||r.sample)return
 if(r.type==='mail'&&origin==='https://graph.qq.com'&&!qqMailNumber(r)){
  notify('这个登录框需要数字 QQ 号，请在邮箱详情中核对账号',true)
  return 0
 }
 const mask=await native('fillLogin',r.id,r.type==='account'?{origin,tab:lastTab(r.id).id}:{user,password:r.pass||'',origin,tab:lastTab(r.id)?.id})
 if(!mask&&webID===r.id)notify('请在空白的登录框中选择账号',true)
 return mask
}
