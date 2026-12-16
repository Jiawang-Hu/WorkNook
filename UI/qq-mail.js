// Isolated world, QQ Mail profiles only. The same QQ Connect host serves
// unrelated apps. Check the direct parent, app and callback again on fill.
(report => {
  function mailLogin(){
    if(window===top || parent!==top || !isSecureContext || self.origin!=='https://graph.qq.com' ||
       location.origin!==self.origin || location.pathname!=='/connect/')return false
    try {
      const mail=['https://mail.qq.com','https://wx.mail.qq.com']
      const params=new URLSearchParams(location.search)
      const callbacks=params.getAll('redirect_uri')
      if(params.getAll('appid').length!==1 || params.get('appid')!=='102013353' || callbacks.length!==1)return false
      const callback=new URL(callbacks[0])
      return mail.includes(new URL(document.referrer).origin) && mail.includes(callback.origin) &&
        !callback.username && !callback.password && callback.pathname==='/list/readtemplate'
    }catch{return false}
  }
  if(!mailLogin())return
  globalThis.nookQQMailLogin=mailLogin

  // Only switch modes. Never click a login button, avatar or agreement.
  const visible=el=>el?.getClientRects().length && !el.disabled &&
    !el.closest('[hidden],[inert],[aria-hidden=true]') &&
    el.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false
  const mode=()=>Array.from(document.querySelectorAll('button.login-mode-switcher__item[type=button]'))
    .find(el=>el.textContent.trim()==='账密登录' && !el.form && visible(el))
  let requested=false, switching=false, stopped=false, timeout
  const observer=new MutationObserver(check)
  function stop(){
    stopped=true
    observer.disconnect()
    document.removeEventListener('visibilitychange',watch)
    for(const type of ['pointerdown','keydown','input'])document.removeEventListener(type,interact,true)
    clearTimeout(timeout)
  }
  function interact(event){
    if(event.isTrusted)stop()
  }
  function check(){
    if(stopped || document.hidden || !mailLogin())return
    const field=document.querySelector('input[name=qq][type=text]')
    if(switching){
      if(!visible(field) || !visible(document.querySelector('input[name=password][type=password]')))return
      stop()
      if(!field.value && !field.readOnly && !document.querySelector('input:focus'))field.focus({preventScroll:true})
    }else if(!requested && (mode() || visible(field))){
      requested=true
      report('qqMode')
    }
  }
  globalThis.nookShowQQPassword=()=>{
    if(stopped || switching || document.hidden || !mailLogin())return false
    switching=true
    if(!visible(document.querySelector('input[name=qq][type=text]')))mode()?.click()
    check()
    return true
  }
  // A preloaded mailbox can stay offscreen for minutes before first use.
  function watch(){
    observer.disconnect()
    clearTimeout(timeout)
    if(stopped)return
    if(document.hidden){
      if(!switching)requested=false
      return
    }
    timeout=setTimeout(stop,20000)
    observer.observe(document,{subtree:true,childList:true,attributeFilter:['class','hidden','disabled']})
    check()
  }
  document.addEventListener('visibilitychange',watch)
  for(const type of ['pointerdown','keydown','input'])document.addEventListener(type,interact,true)
  window.addEventListener('pagehide',stop,{once:true})
  watch()
})
