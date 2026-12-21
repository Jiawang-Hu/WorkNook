// Runs in the isolated world. Report only a user-entered identifier on a
// sign-in action. Passwords, verification codes and prefilled labels stay local.
((recognize, report) => {
  if (!isSecureContext || location.origin!==self.origin) return
  let entry
  // Google can replace the identifier form from a window capture handler
  // before the Next click reaches document. Observe the original event first.
  const google=location.origin==='https://accounts.google.com' && window===top
  const events=google?window:document
  const ready=event=>event.isTrusted && document.hasFocus() && !document.hidden
  function edited(event){
    if (!ready(event)) return
    const field=event.composedPath()[0]
    if (!(field instanceof HTMLInputElement)||field.type==='password') return
    const value=field.value.trim()
    if (event.type==='change'&&field===entry?.field&&value===entry.value) return
    if (field===entry?.field) entry=null
    if (!/^[^\s\x00-\x1f\x7f]{1,240}$/.test(value)) return
    if (recognize(location.origin,'','',true,false,location.href,window!==top,false,'',false,true)!==field) return
    const form=field.form||field.getRootNode().host?.closest('form')
    const panel=field.closest('[role="dialog"],[role="form"],[class*="login-panel"]')
    entry={field,value,form,panel,url:location.href}
  }
  // Native autofill can deliver a change event instead of an input event.
  for (const event of ['input','change']) events.addEventListener(event,edited,true)
  function take(event) {
    if (!ready(event)||!entry?.field.isConnected||entry.url!==location.href||
        entry.field.value.trim()!==entry.value||!entry.field.getClientRects().length) return
    const {field,form,panel}=entry
    const target=event.composedPath()[0]
    if (event.type==='submit') {
      if (!form||target!==form) return
    } else if (event.type==='keydown') {
      if (event.key!=='Enter'||event.isComposing||
          (target!==field&&!(target.type==='password'&&
            (form&&target.form===form||panel?.contains(target))))) return
    } else {
      const button=event.composedPath().find(el=>el.matches?.('button,input[type="submit"],input[type="button"],[role="button"]'))
      if (!button||button.disabled||button.getAttribute('aria-disabled')==='true') return
      const sameForm=form&&button.form===form
      const identifierNext=google&&field.id==='identifierId'&&field.name==='identifier'&&
        (sameForm||!button.form)&&button.closest('#identifierNext')
      const action=(button.innerText||button.value||button.getAttribute('aria-label')||'').trim()
      if (!identifierNext && !(sameForm&&button.type==='submit') &&
          !((sameForm||panel?.contains(button)||!button.form)&&
          /^(?:sign[\s-]*in|log\s*(?:in|on)|next|continue|verify|(?:立即|安全|账号|帐号|密码|邮箱)?\s*登\s*[录陆入]|下\s*一\s*步|继续|繼續|登录邮箱|サインイン|次へ)[.!…]?$/i.test(action))) return
    }
    report(entry.value)
    entry=null
  }
  for (const event of ['submit','keydown','click']) events.addEventListener(event,take,true)
})
