'use strict'
function mailAddress(r){
 return mailLabel(r).address
}
function passwordField(label,placeholder){
 return `<div class="control mailPassword"><label for="pass">${label}</label><div class="password">
 <input id="pass" autocomplete="new-password" type="password" placeholder="${placeholder}" maxlength="2048">${button('formEye','eye','显示或隐藏密码')}</div></div>`
}
function mailDetail(r){
 const {title,service,account:user}=mailLabel(r)
 const copy=(key,label)=>`<button class="mailAction" data-act="copy" data-key="${key}">${icon('copy',16)}<span>复制${label}</span></button>`
 return `<div class="detail sheet mailDetail">
  <div class="heading">${logo(r,44)}<h1>${esc(title)}</h1>
   <div class="tools">${button('delete','trash','移除邮箱')}</div>
  </div>
  ${detailField('mail','邮箱',esc(user||service),user?copy('user','账号'):'')}
  ${detailPassword(r.pass,copy('pass','密码'))}
  ${detailField('globe','网页登录',r.url?esc(r.url):'<span class="dim">未设置登录网址</span>')}
  ${mailAccountsField(r)}
  <div class="actions">
   <button class="outline" data-act="edit">${icon('edit',16)}编辑邮箱</button>
   ${r.url?`<button class="primary" data-act="open">打开邮箱${icon('arrow',17)}</button>`:
    `<button class="primary" data-act="setMailURL">设置登录网址${icon('arrow',17)}</button>`}
  </div>
 </div>`
}
function qqMailNumber(r){
 return r.type==='mail'&&r.url===providers['QQ 邮箱']&&/^[1-9]\d+@qq\.com$/i.test(mailAddress(r))
}
// The native suggestion menu receives only the label and availability.
function loginSummary(){
 const r=current()
 if(!webID||r?.type!=='mail'||r.id!==webID)return null
 return {id:r.id,user:mailLabel(r).login,saved:!!r.pass}
}
async function fillLogin(r,origin){
 if(r.type!=='mail'||!origin||webID!==r.id||current()!==r)return
 const user=mailLabel(r).login
 if(!user)return
 if(origin==='https://graph.qq.com'&&!qqMailNumber(r)){
  notify('这个登录框需要数字 QQ 号，请在邮箱详情中核对账号',true)
  return 0
 }
 const mask=await native('fillLogin',r.id,{user,password:r.pass||'',origin,tab:lastTab(r.id)?.id})
 if(mask===0&&webID===r.id)notify('当前登录框无法填充',true)
 return mask
}
