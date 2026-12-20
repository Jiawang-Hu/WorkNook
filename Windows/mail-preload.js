// Bundled after the shared login form recognizer. Sandboxed and isolated from
// the page. This preload never exports an API to the remote document.
const {ipcRenderer,webFrame}=require('electron')
const embedded=window!==top
let active, last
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
  active={id:crypto.randomUUID(),address:location.href,field:document.activeElement}
  ipcRenderer.send('mail-field',{id:active.id,kind,x,y:y+height,width,mailUser:info.mailUser})
}
ipcRenderer.on('mail-mode',()=>globalThis.nookShowQQPassword?.())
ipcRenderer.on('mail-fill',(_,data)=>{
  if (!active || active.id!==data.id || active.address!==location.href ||
      active.field!==document.activeElement || self.origin!==data.origin || !document.hasFocus()) return
  const mask=recognize(data.origin,data.user,data.password,false,false,active.address,embedded)
  if (!mask) ipcRenderer.send('mail-field',{failed:true})
  dismiss()
})
if (location.protocol==='https:' && location.origin===self.origin) {
  if (location.hostname==='graph.qq.com') qqLogin(inspect)
  watchLogin(inspect)
  document.addEventListener('scroll',dismiss,true)
  document.addEventListener('keydown',event=>{ if (event.isTrusted) dismiss() },true)
  document.addEventListener('pointerdown',e=>{
    if (e.isTrusted && e.target===document.activeElement) setTimeout(()=>inspect(''),0)
  },true)
  if (builtinMail) webFrame.executeJavaScript(passkeys).catch(()=>{})
  if (location.origin==='https://outlook.live.com' && location.pathname.startsWith('/mail/') && !embedded) {
    webFrame.insertCSS(outlookCSS)
    hideAdNotice()
  }
  if (!embedded) ipcRenderer.send('mail-field',{remember:true})
}
ipcRenderer.on('mail-remember',()=>rememberLogin())
