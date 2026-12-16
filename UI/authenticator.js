'use strict'

function otpOption(config){
 return `${icon('shield',19)}两步验证<span class="otpState">${config?'已配置':'选填'}</span>
  <span class="extrasAction">${config?'管理':'添加 2FA'}</span>${icon('right',17,'chevron')}`
}
function otpDisplay(preview=false){
 return `<div class="otpLive">
  <button type="button" class="otpDigits" title="点击复制验证码" disabled>••• •••</button>
  <span class="otpRing" role="timer"><span></span></span>
  ${preview?'':'<span class="otpCopyHint" role="status">点击数字复制</span>'}
 </div>`
}
function authenticatorField(r){
 if(!r.totp)return detailField('shield','验证码',
  `<button class="otpAdd" data-act="setupOTP" aria-haspopup="dialog">${icon('plus',16)}添加 2FA</button>`)
 return detailField('shield','验证码',otpDisplay(),
  button('refreshOTP','refresh','刷新验证码（同一周期内不变）','',19)+button('copyOTP','copy','复制验证码','',19))
}

// One clock per attached view. Never read a code from the DOM when copying.
async function startOTP(live,config){
 const row=live.closest('.field,.otpPreview')
 const digits=live.querySelector('.otpDigits'),ring=live.querySelector('.otpRing')
 const copy=row.querySelector('[data-act=copyOTP]'),refresh=row.querySelector('[data-act=refreshOTP]')
 const hint=row.querySelector('.otpCopyHint')
 const prompt=hint.textContent
 let expires=0,code='',timer,feedback,revision=0
 function resetFeedback(){
  clearTimeout(feedback)
  copy.innerHTML=icon('copy',19)
  hint.textContent=prompt
  hint.classList.remove('copied')
 }
 async function update(action){
  clearTimeout(timer)
  timer=null
  if(!live.isConnected)return
  const version=++revision
  const now=Date.now(),span=config.period*1000,end=now-now%span+span
  try{
   if(end!==expires||action){
    const next=await totpCode(config,now)
    if(version!==revision||!live.isConnected)return
    if(Date.now()>=end||Date.now()<end-span)return update(action)
    if(expires&&expires!==end)resetFeedback()
    const middle=next.length/2
    digits.textContent=next.slice(0,middle)+' '+next.slice(middle)
    digits.disabled=copy.disabled=false
    if(action==='refresh')notify(next===code?'验证码仍有效，本周期内保持不变':'验证码已更新')
    expires=end
    code=next
   }
   const seconds=Math.ceil((expires-Date.now())/1000)
   ring.hidden=false
   ring.firstElementChild.textContent=seconds
   ring.title=seconds+' 秒后自动刷新'
   ring.setAttribute('aria-label',ring.title)
   ring.classList.toggle('ending',seconds<=5)
   ring.style.setProperty('--angle',seconds/config.period*360+'deg')
   timer=setTimeout(()=>update(),1005-Date.now()%1000)
   if(action==='copy'){
    await native('copy',code,{secret:true,expires})
    if(!live.isConnected||expires!==end)return
    copy.innerHTML=icon('check',19)
    hint.textContent=seconds<=5?'已复制，即将过期':'已复制'
    hint.classList.add('copied')
    clearTimeout(feedback)
    feedback=setTimeout(resetFeedback,1500)
   }
   return true
  }catch(error){
   if(version!==revision||!live.isConnected)return
   if(timer)report(error)
   else{
    expires=0
    digits.textContent='生成失败'
    digits.disabled=copy.disabled=true
    ring.hidden=true
    notify('无法生成验证码，请检查 2FA 设置。',true)
   }
   return false
  }
 }
 copy.disabled=true
 copy.onclick=digits.onclick=()=>update('copy')
 hint.onclick=()=>digits.click()
 if(refresh)refresh.onclick=()=>update('refresh')
 live.refresh=()=>{if(expires)return update()}
 return update()
}
window.addEventListener?.('focus',()=>$$('.otpLive').forEach(view=>view.refresh?.()))

function otpPreview(title,hint){
 return `<div class="otpPreview"><div><b>${title}</b><p class="otpCopyHint" role="status">${hint}</p></div>${otpDisplay(true)}
  ${button('copyOTP','copy','复制验证码','',19)}</div>`
}

function showCurrentOTP(panel,config,editor,identity){
 panel.innerHTML=`
  ${otpPreview('当前验证码','点击数字复制')}
  <div class="otpKeyHeader">
   <b>设置密钥</b>
   <span class="otpParams">${esc(config.digits)} 位 · 每 ${esc(config.period)} 秒更新 · ${esc(config.algorithm)}</span>
  </div>
  <div class="otpStoredKey">
   <code id="otpSecret" dir="ltr"></code>
   <button type="button" id="otpReveal" class="ib"></button>
   <button type="button" id="otpCopyKey" class="ib" aria-label="复制设置密钥" title="复制设置密钥">${icon('copy')}</button>
  </div>
  <div class="otpQRDisclosure">
   <button type="button" class="extrasToggle" id="otpViewQR" aria-expanded="false" aria-controls="otpQRPanel">
    ${icon('qr',19)}验证器二维码
    <span class="extrasAction">展开</span>${icon('down',18,'chevron')}
   </button>
   <div id="otpQRPanel" hidden>
    <img alt="当前账号的 2FA 设置二维码" draggable="false">
    <div><b>用验证器扫码添加</b><p>二维码包含设置密钥，请勿分享。</p></div>
   </div>
  </div>`
 const secret=$('#otpSecret'),eye=$('#otpReveal'),copy=$('#otpCopyKey')
 const qr=$('#otpViewQR'),box=$('#otpQRPanel'),image=box.querySelector('img')
 let timer,version=0,visible=false
 function reveal(show){
  visible=show
  secret.textContent=show?config.secret:'••••••••••••••••'
  eye.innerHTML=icon(show?'eyeOff':'eye')
  eye.title=show?'隐藏设置密钥':'显示设置密钥'
  eye.setAttribute('aria-label',eye.title)
 }
 function conceal(){
  clearTimeout(timer)
  version++
  reveal(false)
  box.hidden=true
  image.removeAttribute('src')
  qr.setAttribute('aria-expanded','false')
  qr.querySelector('.extrasAction').textContent='展开'
 }
 panel.conceal=conceal
 conceal()
 eye.onclick=()=>{
  const show=!visible
  conceal()
  if(show){
   reveal(true)
   timer=setTimeout(conceal,30000)
  }
 }
 copy.onclick=async()=>{
  try{
   await native('copy',config.secret,{secret:true})
   notify('设置密钥已复制，30 秒后清除')
  }catch(e){report(e)}
 }
 qr.onclick=async()=>{
  const open=qr.getAttribute('aria-expanded')==='false'
  conceal()
  if(!open)return
  const request=version
  qr.setAttribute('aria-expanded','true')
  qr.querySelector('.extrasAction').textContent='收起'
  try{
   const issuer=platformById(editor.dataset.platform)?.name||$('#name').value
   const png=await native('renderAuthenticatorQR',totpURI(config,issuer,identity))
   if(request!==version||!panel.isConnected)return
   image.src='data:image/png;base64,'+png
   box.hidden=false
   timer=setTimeout(conceal,30000)
  }catch(e){
   if(request===version){conceal();report(e)}
  }
 }
 startOTP(panel.querySelector('.otpLive'),config)
}

function setupOTP(opener){
 const editor=opener.closest('.accountEditor'),account=current()
 const existing=editor?.totp
 const identity=editor?$('#user').value.trim()||$('#name').value.trim():account.user||account.name
 const title=existing?'更换 2FA':'添加 2FA'
 const submitText=editor?(existing?'确认更换':'确认添加'):'保存'
 conceal()
 const parent=editor||$('#root')
 parent.inert=true
 $('#overlay').insertAdjacentHTML('beforeend',`<div class="shade">
  <form class="dialog" id="otpDialog" role="dialog" aria-modal="true" aria-labelledby="otpTitle">
   <div class="otpHeader">
    <span class="otpMark">${icon('shield',25)}</span>
    <div><h2 id="otpTitle">${title}</h2><p dir="auto">${esc(identity||'为当前账号设置一次性验证码')}</p></div>
    <button type="button" class="ib" id="otpClose" aria-label="关闭">${icon('close',21)}</button>
   </div>
   ${existing?'<div id="otpCurrent"></div>':''}
   <div id="otpSetup">
    <div class="otpMethods" role="group" aria-label="添加方式">
     <button type="button" aria-pressed="true">${icon('key',17)}输入密钥</button>
     <button type="button" aria-pressed="false">${icon('qr',17)}导入二维码</button>
    </div>
    <div class="otpSource">
    <div id="otpManual" class="control">
     <label for="otpKey">设置密钥</label>
     <div class="fieldInput">
      <input id="otpKey" type="password" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="粘贴密钥或 otpauth:// 链接" aria-describedby="otpHelp otpError">
      <button id="otpEye" type="button" class="ib" aria-label="显示或隐藏密钥">${icon('eye')}</button>
     </div>
     <p id="otpHelp">在网站的两步验证设置中选择「无法扫码？」获取密钥。</p>
    </div>
    <div id="otpDrop" hidden>
     ${icon('qr',30)}<b>将二维码图片拖到这里</b>
     <div>
      <button type="button" class="link" id="otpChoose">选择图片</button>
      <button type="button" class="link" id="otpPaste">粘贴截图 <kbd>⌘V</kbd></button>
     </div>
    </div>
    <p id="otpError" role="alert" hidden></p>
    </div>
    <div id="otpResult"></div>
   </div>
   <p class="hint" id="otpWarning" hidden>保存账号后，WorkNook 将不再为这个账号生成验证码。网站上的两步验证仍然启用，请确认你有其他登录方式。</p>
   <div class="foot">
    ${existing?'<button type="button" class="red" id="otpRemove">移除 2FA</button>':
      `<span class="otpPrivacy">${icon('lock',15)}${editor?'随账号在本机加密保存':'仅在本机加密保存'}</span>`}
    <div class="spacer"></div>
    ${existing?'<button type="button" class="outline" id="otpReplace">更换 2FA</button>':''}
    <button type="button" class="cancel">取消</button>
    <button type="submit" class="primary" disabled>${submitText}</button>
   </div>
  </form></div>`)
 const form=$('#otpDialog'),input=$('#otpKey'),drop=$('#otpDrop'),error=$('#otpError')
 const result=$('#otpResult'),save=form.querySelector('[type=submit]'),cancel=form.querySelector('.cancel')
 const [manual,qr]=$$('.otpMethods button')
 const currentPanel=$('#otpCurrent')
 let candidate,delay,revision=0,mode='setup'
 function reset(){
  clearTimeout(delay)
  revision++
  candidate=null
  save.disabled=true
  result.replaceChildren()
  error.hidden=true
  input.removeAttribute('aria-invalid')
 }
 function fail(message){
  error.textContent=message
  error.hidden=false
  if(drop.hidden)input.setAttribute('aria-invalid','true')
 }
 async function preview(raw,fromQR){
  const version=revision
  let config
  try{config=parseTOTP(raw,fromQR)}
  catch(e){fail(e.message);return}
  result.innerHTML=otpPreview('验证码预览','点击数字复制，填入网站')
  if(await startOTP(result.querySelector('.otpLive'),config)&&version===revision){
   candidate=config
   save.disabled=false
  }
 }
 input.oninput=()=>{
  reset()
  if(input.value.trim())delay=setTimeout(()=>preview(input.value,false),300)
 }
 $('#otpEye').onclick=()=>{
  input.type=input.type==='password'?'text':'password'
  $('#otpEye').innerHTML=icon(input.type==='text'?'eyeOff':'eye')
 }
 function method(image){
  reset()
  manual.setAttribute('aria-pressed',String(!image))
  qr.setAttribute('aria-pressed',String(image))
  drop.hidden=!image
  $('#otpManual').hidden=image
  if(image){
   input.type='password'
   $('#otpEye').innerHTML=icon('eye')
   $('#otpChoose').focus()
  }else{
   input.focus()
   input.oninput()
  }
 }
 manual.onclick=()=>{if(!drop.hidden)method(false)}
 qr.onclick=()=>{if(drop.hidden)method(true)}
 async function scan(source,file){
  reset()
  const version=revision
  if(source!=='choose')result.textContent='正在识别二维码…'
  try{
   let value=''
   if(file){
    if(file.size>20*1024*1024)throw Error('图片过大，请截取二维码区域后重试。')
    value=await new Promise((resolve,reject)=>{
     const reader=new FileReader()
     reader.onerror=()=>reject(Error('无法读取图片，请重试。'))
     reader.onload=()=>resolve(reader.result.split(',')[1])
     reader.readAsDataURL(file)
    })
   }
   if(version!==revision)return
   const payload=await native('authenticatorQR',value,{source})
   if(version!==revision)return
   result.replaceChildren()
   if(payload!=null)await preview(payload,true)
  }catch(e){
   if(version!==revision)return
   result.replaceChildren()
   fail(e.message||'未能识别二维码，请换一张图片。')
  }
 }
 $('#otpChoose').onclick=()=>scan('choose')
 $('#otpPaste').onclick=()=>scan('paste')
 form.onkeydown=e=>{
  if(!drop.hidden&&mode==='setup'&&e.metaKey&&e.key.toLowerCase()==='v'){
   e.preventDefault()
   scan('paste')
  }
 }
 drop.ondragover=e=>{e.preventDefault();drop.classList.add('dragging')}
 drop.ondragleave=()=>drop.classList.remove('dragging')
 drop.ondrop=e=>{
  e.preventDefault()
  drop.classList.remove('dragging')
  if(e.dataTransfer.files.length===1)scan('drop',e.dataTransfer.files[0])
  else{reset();fail('请拖入一张二维码图片。')}
 }
 function close(){
  if(busy)return
  currentPanel?.conceal()
  reset()
  form.parentElement.remove()
  parent.inert=false
  opener.focus({preventScroll:true})
 }
 function changeMode(next){
  reset()
  currentPanel.conceal()
  mode=next
  const manage=mode==='manage',remove=mode==='remove'
  $('#otpTitle').textContent=manage?'管理 2FA':remove?'移除 2FA？':title
  currentPanel.hidden=$('#otpRemove').hidden=$('#otpReplace').hidden=!manage
  $('#otpSetup').hidden=mode!=='setup'
  $('#otpWarning').hidden=!remove
  cancel.hidden=manage
  save.className=remove?'danger':'primary'
  save.textContent=manage?'完成':remove?'确认移除':submitText
  save.disabled=mode==='setup'
  input.value=''
  input.type='password'
  $('#otpEye').innerHTML=icon('eye')
  if(mode==='setup')method(false)
  else if(remove)cancel.focus()
  else save.focus()
 }
 if(existing){
  showCurrentOTP(currentPanel,existing,editor,identity)
  $('#otpRemove').onclick=()=>changeMode('remove')
  $('#otpReplace').onclick=()=>changeMode('setup')
  changeMode('manage')
 }else input.focus()
 $('#otpClose').onclick=close
 cancel.onclick=()=>existing&&mode!=='manage'?changeMode('manage'):close()
 form.onsubmit=async e=>{
  e.preventDefault()
  if(mode==='manage')return close()
  const removing=mode==='remove'
  if(busy||save.disabled||!candidate&&!removing)return
  if(editor){
   editor.totp=removing?undefined:candidate
   opener.innerHTML=otpOption(editor.totp)
   close()
  }else{
   const target=current()
   if(target?.id!==account.id)return
   form.inert=true
   if(await commit(()=>{target.totp=candidate;target.updated=Date.now()})){
    show(true)
    notify('已添加 2FA')
   }else{
    form.inert=false
    save.focus()
   }
  }
 }
}
