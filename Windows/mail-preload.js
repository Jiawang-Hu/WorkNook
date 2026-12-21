// Bundled after the shared login form recognizer. Sandboxed and isolated from
// the page. This preload never exports an API to the remote document.
const {ipcRenderer,webFrame}=require('electron')
const embedded=window!==top
let active, prepared, lastOffered
function focusedField() {
  let field=document.activeElement
  while (field?.shadowRoot?.activeElement) field=field.shadowRoot.activeElement
  return field
}
function dismiss() {
  if (active) ipcRenderer.send('mail-field',{close:true})
  active=null
}
function inspect(signal) {
  if (signal==='blur') return dismiss()
  if (signal==='ready' && active) return
  if (signal==='qqMode') return ipcRenderer.send('mail-field',{qq:true})
  if (!document.hasFocus() || document.hidden) return
  const info=recognize(location.origin,'','',true,false,location.href,embedded)
  if (!info) return
  const [kind,x,y,width,height]=info.bounds || info
  if (kind!==1 && kind!==2) return
  active={id:crypto.randomUUID(),address:location.href,field:focusedField()}
  lastOffered=active
  ipcRenderer.send('mail-field',{id:active.id,kind,x,y,width,height,mailUser:info.mailUser})
}
function moved() {
  if (active) dismiss()
  // An outer document can scroll a focused iframe without scrolling its contents.
  else if (document.hasFocus()) {
    let field=document.activeElement
    while (field?.shadowRoot?.activeElement) field=field.shadowRoot.activeElement
    if (['iframe','frame'].includes(field?.localName)) ipcRenderer.send('mail-field',{moved:true})
  }
}
ipcRenderer.on('mail-mode',()=>globalThis.nookShowQQPassword?.())
ipcRenderer.on('mail-prepare',(_,id)=>{
  if (lastOffered?.id===id && lastOffered.address===location.href && lastOffered.field.isConnected) prepared=lastOffered
})
ipcRenderer.on('mail-fill',(_,data)=>{
  const target=data.prepared?prepared:active
  if (data.prepared) prepared=null
  let mask=0
  if (target && target.id===data.id && target.address===location.href && target.field.isConnected && self.origin===data.origin) {
    if (data.prepared && !target.field.value) target.field.focus({preventScroll:true})
    if (target.field===focusedField() && document.hasFocus()) mask=recognize(data.origin,data.user,data.password,false,false,target.address,embedded)
  }
  ipcRenderer.send('mail-field',{result:mask,id:data.id})
  dismiss()
})
if (location.protocol==='https:' && location.origin===self.origin) {
  if (location.hostname==='graph.qq.com') qqLogin(inspect)
  watchLogin(inspect)
  captureMailInput(recognize,loginInput=>ipcRenderer.sendSync('mail-login-input',loginInput))
  document.addEventListener('scroll',moved,true)
  window.addEventListener('resize',moved)
  document.addEventListener('keydown',event=>{ if (event.isTrusted) dismiss() },true)
  document.addEventListener('pointerdown',e=>{
    if (e.isTrusted && e.target===document.activeElement) setTimeout(()=>inspect(''),0)
  },true)
  webFrame.executeJavaScript(passkeys).catch(()=>{})
  if (location.origin==='https://outlook.live.com' && location.pathname.startsWith('/mail/') && !embedded) {
    webFrame.insertCSS(outlookCSS)
    hideAdNotice()
  }
  if (!embedded) ipcRenderer.send('mail-field',{remember:true})
}
ipcRenderer.on('mail-remember',()=>rememberLogin())
