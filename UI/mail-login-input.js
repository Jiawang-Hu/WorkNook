// Runs in the isolated world. Report only a user-entered identifier on a
// sign-in action. Passwords, verification codes and prefilled labels stay local.
((recognize, report) => {
  if (!isSecureContext || location.origin!==self.origin) return
  let entry
  const ready=event=>event.isTrusted && document.hasFocus() && !document.hidden
  document.addEventListener('input',event=>{
    if (!ready(event)) return
    const field=event.composedPath()[0]
    if (!(field instanceof HTMLInputElement)||field.type==='password') return
    if (field===entry?.field) entry=null
    const value=field.value.trim()
    if (!/^[^\s\x00-\x1f\x7f]{1,240}$/.test(value)) return
    if (recognize(location.origin,'','',true,false,location.href,window!==top,false,'',false,true)!==field) return
    const form=field.form||field.getRootNode().host?.closest('form')
    const panel=field.closest('[role="dialog"],[role="form"],[class*="login-panel"]')
    entry={field,value,form,panel,url:location.href}
  },true)
  function take(event) {
    if (!ready(event)||!entry?.field.isConnected||entry.url!==location.href||
        entry.field.value.trim()!==entry.value||!entry.field.getClientRects().length) return
    const {field,form,panel}=entry
    const target=event.composedPath()[0]
    if (event.type==='submit') {
      if (!form||target!==form) return
    } else if (event.type==='keydown') {
      if (event.key!=='Enter'||event.isComposing||
          (target!==field&&!(form&&target.form===form&&target.type==='password'))) return
    } else {
      const button=event.composedPath().find(el=>el.matches?.('button,input[type="submit"],input[type="button"],[role="button"]'))
      if (!button||button.disabled) return
      const sameForm=form&&button.form===form
      const action=(button.innerText||button.value||button.getAttribute('aria-label')||'').trim()
      if (!(sameForm&&button.type==='submit') &&
          !((sameForm||panel?.contains(button)||!button.form)&&
          /^(?:sign\s*in|log\s*(?:in|on)|next|continue|verify|登\s*录|登陆|登入|下一步|继续|繼續|登录邮箱|サインイン|次へ)[.!…]?$/i.test(action))) return
    }
    report(entry.value)
    entry=null
  }
  for (const event of ['submit','keydown','click']) document.addEventListener(event,take,true)
})
