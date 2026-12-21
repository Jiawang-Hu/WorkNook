((origin, user, password, inspect, account, address, embedded=false, confirmedLogin=false, reviewID='', confirmedMismatch=false, capture=false) => {
  if (embedded && (window===top || !document.hasFocus() || self.origin!==origin))return 0
  const qqConnect=embedded && !account && origin==='https://graph.qq.com'
  if(qqConnect && !globalThis.nookQQMailLogin?.())return 0
  // WebKit may report a bare authority where location.href has a trailing /.
  // Canonicalize only the URL syntax. Path, query and fragment must match.
  if (address) {
    try { address=new URL(address).href } catch { return 0 }
  }
  if (location.origin !== origin || (address && location.href !== address) || (account && !embedded && window !== top) || !isSecureContext || document.visibilityState === 'hidden') return 0
  // Follow the actual focus through open components and same-origin frames.
  // Only an explicitly authorized frame is evaluated in its own context.
  let root=document, left=0, topOffset=0
  while(true){
    const node=root.activeElement
    if(node?.shadowRoot)root=node.shadowRoot
    else if(node?.localName==='iframe'){
      const child=node.contentDocument
      if(!child || child.location.origin!==origin || !node.getClientRects().length ||
         node.closest('[hidden],[aria-hidden=true],[inert]') ||
         node.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false)return 0
      const rect=node.getBoundingClientRect()
      left+=rect.left+node.clientLeft
      topOffset+=rect.top+node.clientTop
      root=child
    }else break
  }
  const active=root.activeElement
  const doc=active?.ownerDocument, win=doc?.defaultView
  if (!win || !(active instanceof win.HTMLInputElement))return 0
  // Component libraries may wrap each input in a separate shadow host.
  // Keep structural inference local to a single form or visible login panel.
  const parent=el=>el.parentElement||el.getRootNode().host
  const formOf=el=>{
    if(el.form)return el.form
    for(let host=el.getRootNode().host;host;host=host.getRootNode().host){
      const form=host.closest('form')
      if(form)return form
    }
    return null
  }
  const form=formOf(active)
  if(active.hasAttribute('form')&&!active.form)return 0
  // Scope unowned controls to the nearest sign-in group. Keep looking past
  // generic layout sections so a background search or signup cannot win.
  const loginGroup=/(?:sign.?in|log.?in|auth)(?:[-_ ](?:phone|email|mobile|user|password))?[-_ ]?(?:form|panel|box|modal|card|container|dialog|popup|wrapper|wrap|view|area|window)/i
  let panel, loginPanel=false
  for(let el=parent(active);el;el=parent(el)){
    // In BEM, block__account and block__fields belong to the same
    // outer panel. The inner group may only contain a "Forgot password"
    // action. Use the block for both the fields and the login action.
    const groupNames=(el.className+' '+el.id).split(/\s+/).filter(name=>!name.includes('__'))
    if(groupNames.some(name=>loginGroup.test(name))){
      panel=el
      loginPanel=true
      break
    }
    if(el.matches('dialog,[role="dialog"],[role="form"],[aria-modal="true"]')||
       el.localName==='fieldset'&&el.querySelector('input[type=password]')){
      panel=el
      break
    }
    if(!panel&&el.matches('main,section,article'))panel=el
  }
  // A page-wide form can own both the login fieldset and a footer
  // newsletter. Narrow candidate selection, never the action/owner checks.
  // A password wrapper alone must not hide a preselected account outside it.
  const localGroup=form && panel && panel!==form && win.Node.prototype.contains.call(form,panel) &&
    (loginPanel||panel.matches('fieldset,dialog,[role="dialog"],[role="form"],[aria-modal="true"]')) &&
    panel.querySelector('input[type=password]') &&
    panel.querySelector('input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=number]')
  const context=localGroup?panel:form||panel||root
  // A control named "action" or "elements" masks the form property in JS.
  // Read the browser's actual destination, including external submit buttons.
  const formValue=key=>Object.getOwnPropertyDescriptor(win.HTMLFormElement.prototype,key).get.call(form)
  function safeAction(url) {
    // Some JS-driven forms use an explicit no-op instead of a submission URL.
    if(/^javascript:\s*void\s*\(\s*0\s*\)\s*;?$/i.test(url))return true
    const dest=new URL(url,doc.baseURI)
    return dest.protocol===doc.location.protocol&&dest.origin===origin&&!dest.username&&!dest.password
  }
  const allowed=()=>{
    if(doc.location.origin!==origin || (qqConnect && !globalThis.nookQQMailLogin?.()))return false
    if(!form)return true
    try{
      return form.isConnected && safeAction(formValue('action')) &&
        !Array.from(formValue('elements')).some(el=>el.hasAttribute('formaction') && !safeAction(el.formAction))
    }catch{return false}
  }
  if(!allowed())return 0
  const visible=el=>{
    if(!el.getClientRects().length||el.closest('[inert],[hidden],[aria-hidden=true]')||
       el.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false)return false
    const style=win.getComputedStyle(el)
    if(style.visibility!=='visible'||style.opacity==='0')return false
    if(!el.checkVisibility){
      for(let p=parent(el);p;p=parent(p))if(win.getComputedStyle(p).opacity==='0')return false
    }
    for(let host=el.getRootNode().host;host;host=host.getRootNode().host)
      if(host.closest('[inert],[hidden],[aria-hidden=true]'))return false
    return true
  }
  if(!visible(active)||(!capture&&active.value)||active.disabled||active.readOnly)return 0
  const scopes=[context]
  if(root.host){
    // Only descend into component trees for a focused component.
    if(!form&&!panel)scopes.push(root.host.parentElement||root)
    for(const scope of scopes){
      for(const el of scope.querySelectorAll('*')){
        if(el.shadowRoot&&!scopes.includes(el.shadowRoot))scopes.push(el.shadowRoot)
      }
    }
  }
  const collect=selector=>Array.from(new Set(scopes.flatMap(scope=>Array.from(scope.querySelectorAll(selector)))))
  const textOf=nodes=>nodes.filter(visible).map(el=>el.innerText||el.value||el.getAttribute('aria-label')||el.title||'').join(' ')
  const labelText=el=>{
    const ref=el.getAttribute('aria-labelledby')||''
    return ref.split(/\s+/).filter(Boolean).map(id=>el.getRootNode().getElementById(id)?.textContent).join(' ')
  }
  const hintCache=new Map()
  const hints=el=>{
    if(inspect&&hintCache.has(el))return hintCache.get(el)
    const host=el.getRootNode().host
    const prev=el.previousElementSibling
    const hint=[el.getAttribute('autocomplete'),el.id,el.name,el.placeholder,el.getAttribute('aria-label'),el.title,
      el.getAttribute('data-testid'),el.getAttribute('data-field'),el.getAttribute('data-qa'),el.getAttribute('data-cy'),
      labelText(el),el.labels?.[0]?.innerText,el.inputMode,host?.getAttribute('label'),host?.getAttribute('aria-label'),
      prev?.matches('label:not([for]),span')&&!prev.querySelector('input')&&prev.textContent.length<65?prev.textContent:''].join(' ')
      // A phone field may explicitly say to omit the calling prefix.
      .replace(/(?:without|excluding|do not include) (?:the )?(?:country|area|dial(?:ing)?) code|(?:无需|不含|不带|不包括|不加)(?:国家|国际)?区号/ig,' ')
    if(inspect)hintCache.set(el,hint)
    return hint
  }
  const unsafe=/one.?time.?(?:code|pass)|new.?pass|captcha|otp|mfa|2fa|verif|confirm.?pass|recover|(?:security|sms|auth|email|backup|login).?code|backup|challenge|(?:^|[\s_-])(?:pin|cvv|cvc|code)(?:$|[\s_-])|cc-|验证码|校验码|动态码|安全码|新密码|确认密码|驗證碼|認証コード|인증번호/i
  const unrelatedField=/query|keyword|searchbox|destination|country.?code|区号|请选择|proof|alternate|备用邮箱|search|搜索|newsletter|subscribe|coupon|promo.?code|address-line|postal-code|given-name|family-name|organization|first.?name|last.?name|full.?name|invite|recipient|referral|公司名称|姓名|邀请码/i
  const prefix=el=>/(?:area|dial(?:ing)?|country|calling)[ _-]?code|国家\/地区|区号|國碼|國家代碼/i.test(hints(el))
  const nonLogin=el=>prefix(el)||unrelatedField.test(hints(el))||el.closest('[role="search"],[role="searchbox"]')||
    /(?:^|\s)(?:search|query|filter)(?:[-_](?:input|field|box))?(?:$|\s)/i.test(el.className)||/^(?:q|wd|query|search|keyword|term|srchtxt)$/i.test(el.name)
  const headingSelector='h1,h2,h3,[role="heading"],legend,#loginHeader'
  const localHeadings=textOf(collect(headingSelector))
  const headings=localHeadings||textOf(Array.from((panel||root).querySelectorAll(headingSelector)))
  const actions=textOf(collect('button,input[type="submit"],input[type="button"],[role="button"]'))
  // A Next button is often a sibling of the entire form. Only use this
  // extra context for intent, never to select additional fill destinations.
  const outer=panel||form?.parentElement
  const nearby=outer&&outer!==context&&outer!==doc.body?
    textOf(Array.from(outer.querySelectorAll('button,[role="button"],[type="submit"]')).slice(0,24)):''
  const semantic=[form?.id,form?.className,panel?.id,panel?.className,active.getAttribute('enterkeyhint')].join(' ')
  const loginText=/sign[ _-]?in|log[ _-]?(?:in|on)|登\s*录|登陆|登入|ログイン|サインイン|로그인|connexion|se connecter|iniciar sesi[oó]n|anmelden|accedi|entrar|войти|zaloguj|inloggen|masuk|đăng nhập|giriş yap|เข้าสู่ระบบ|تسجيل الدخول/i
  const nextText=/continue|next|继续|繼續|下\s*一\s*步|下一[頁页]|続行|次へ|계속|다음|weiter|continuar|continuer|suivant|avanti|далее|próximo|siguiente|volgende|lanjutkan|proceed|使用邮箱继续|发送登录链接/i
  const unrelated=/newsletter|subscribe|mailing list|contact us|订阅|联系我们|重置密码|找回密码|忘记密码|forgot password|reset password|change password|修改密码|招待|邀请成员/i
  const signup=/sign[ _-]?up|register|create (?:an? |your )?account|创建账[户号]|注册|註冊|新規登録/i
  if(/验证你的|验证您的|验证电子邮件|安全代码|输入代码|恢复邮箱|设置密码|创建密码|验证身份|verify your|confirm your|enter (a |the )?code|recovery email/i.test(headings) ||
     unrelated.test(headings) || (signup.test(headings)&&!loginText.test(headings)))return 0
  const groupText=(localGroup?panel:form||panel)?.innerText?.slice(0,600)||''
  const loginLine=groupText.split(/\n/).some(line=>/^(?:(?:账号|帐号|账户|密码|手机|邮箱|立即|安全|快速|一键)\s*)?(?:登\s*[录入陆]|log\s*in|sign\s*in)$/i.test(line.trim()))
  const login=loginPanel||loginLine||/welcome back|欢迎回来|歡迎回來|おかえりなさい/i.test(localHeadings)||loginText.test([headings,actions,semantic,doc.title,doc.location.pathname].join(' '))
  const next=nextText.test(actions)||login&&(nextText.test(nearby)||active.enterKeyHint==='next'||
    groupText.split(/\n/).some(line=>/^(?:continue|next|下一步|继续|繼續|次へ)$/i.test(line.trim())))
  const loginAction=loginText.test(actions)||loginPanel&&loginText.test(nearby)
  const loginRoute=/(?:^|\/)(?:sign[-_]?in|log[-_]?(?:in|on))(?:\/|\.|$)/i.test(doc.location.pathname)
  const credentialAction=loginAction||loginLine||loginRoute&&panel&&loginText.test(panel.innerText?.slice(0,400)||'')
  if(unrelated.test(form?.id||'') || unrelated.test(actions)&&!loginText.test(actions) ||
     signup.test(actions)&&!loginText.test(actions)&&!next)return 0
  const inputs=new Set(collect('input'))
  if(form&&!localGroup)for(const el of formValue('elements'))if(el instanceof win.HTMLInputElement)inputs.add(el)
  const all=Array.from(inputs).filter(el=>formOf(el)===form)
  const passwordHints=all.filter(el=>el.type==='password')
  const controls=all.filter(el=>el.type!=='hidden'&&visible(el)&&el.offsetWidth>=10&&el.offsetHeight>=8)
  // Some libraries put new-password on *every* input to disable browser
  // suggestions. Only discard that token for a clearly labelled identifier
  // in an existing-login UI. The masked control still requires confirmation.
  function fieldHint(el){
    const hint=hints(el)
    if(!account||el.type==='password'||el.autocomplete!=='new-password'||!credentialAction||
       signup.test([headings,actions,semantic,doc.title].join(' ')))return hint
    const rest=hint.replace(/new-password/i,'')
    return /phone|e.?mail|username|account|手机|邮箱|账号|用户名/i.test(rest)?rest:hint
  }
  // Reveal controls may overlay a second, plain-text input on the password.
  const reveal=el=>/password|密码|密碼|passwort|パスワード|(?:^|[\s_-])pwd(?:text|$|[\s_-])/i.test(fieldHint(el))
  // A search-style input is only an identifier with an explicit username
  // token and sign-in context. A real search role/name still disqualifies it.
  const identifierControl=el=>['text','email','tel','number'].includes(el.type)||
    el.type==='search'&&login&&/(?:^|\s)username(?:$|\s)/i.test(el.autocomplete)
  const identifiers=controls.filter(el=>identifierControl(el)&&!nonLogin(el)&&!reveal(el)&&!unsafe.test(fieldHint(el)))
  const passwords=controls.filter(el=>el.type==='password')
  if(!controls.includes(active)||passwords.length>1||nonLogin(active))return 0
  // A single masked field in a dedicated sign-in UI can carry a conflicting
  // new-password hint. Only a separate native confirmation may override it.
  // Never infer an override from the domain or from the hint alone.
  const passwordBox=passwords[0]
  const conflict=account&&passwords.length===1&&identifiers.length===1&&
    passwordBox.autocomplete==='new-password'&&credentialAction&&
    (loginRoute||loginPanel||loginText.test(semantic))&&
    !/reset|recovery|register|sign[-_]?up|change[-_]?password|new[-_]?password/i.test(doc.location.pathname)&&
    !signup.test([headings,actions,semantic,doc.title].join(' '))&&
    !/new.?pass|confirm|repeat|create|新密码|确认|注册|重置|设置密码|修改密码|再输入/i.test(
      hints(passwordBox).replace(/new-password/i,''))&&
    /phone|e.?mail|username|account|手机|电子邮件|邮箱|账号|用户名/i.test(hints(identifiers[0]))
  if(confirmedLogin&&!conflict)return 0
  if(conflict&&!inspect&&!confirmedLogin)return 0
  function blocked(el){
    const hint=fieldHint(el)
    return unsafe.test(conflict&&el===passwordBox?hint.replace(/new-password/i,''):hint)
  }
  // On SMS sign-in pages the phone number and the code are separate.
  // Only the clearly identified contact field can receive the username.
  const codeStep=identifiers.length===1&&controls.some(el=>el!==active&&/one.?time.?code|sms.?code|短信验证码|验证码|驗證碼/i.test(hints(el)))
  const contactStep=!passwords.length&&(login||codeStep)&&/phone|mobile|tel|email|手机|邮箱|邮件/i.test([active.type,hints(active)].join(' '))
  for(const el of controls){
    if(!['text','email','tel','password','number'].includes(el.type)||!blocked(el))continue
    if(el===active)return 0
    if(el.type!=='password'&&prefix(el))continue
    if(contactStep&&/one.?time.?code|otp|验证码|sms.?code|动态码/i.test(hints(el)))continue
    if(login&&el.type!=='password'&&/captcha|图形验证码|图片验证码/i.test(hints(el)))continue
    return 0
  }
  if(controls.some(el=>el.hasAttribute('form')&&!el.form))return 0
  if(form&&Array.from(root.querySelectorAll('input[type=password][form]')).some(el=>!el.form))return 0
  // Some email-first pages provide an invisible password hint to the browser.
  // Never write into the hint. A lone hidden password without step evidence
  // is ambiguous and must not turn a failed password check into a user fill.
  const stepHint=login&&(
    active.autocomplete.includes('username')&&passwordHints.every(el=>el.getAttribute('aria-hidden')==='true') ||
    !form?.querySelector('button[type=submit],input[type=submit]')&&!loginAction&&
      /phone|e.?mail|手机|邮件|邮箱|账号|用户名/i.test(hints(active)))
  if(!passwords.length&&passwordHints.length&&!next&&!stepHint)return 0
  const pair=identifiers.length===1&&passwords.length===1&&
    (passwords[0].autocomplete==='current-password'||form&&
     (identifiers[0].compareDocumentPosition(passwords[0])&win.Node.DOCUMENT_POSITION_FOLLOWING)!==0)
  const identifierHint=/e[ _-]?mail|user[ _-]?(?:name|id)|login[ _-]?(?:field|id|fmt)|identifier|account[ _-]?(?:name|id)|phone|mobile|(?:^|\s)(?:tel|user|uid|account|login|uname|u|i0116)(?:$|\s)|邮箱|邮件地址|电子邮件|账号|帐号|用户名|手机号|QQ号|用戶名|帳號|電郵|メール|ユーザー名|이메일|correo|benutzername|courriel|имя пользователя/i
  function kind(el) {
    if(el.disabled||el.readOnly||el.matches(':disabled')||!visible(el)||el.offsetWidth<10||el.offsetHeight<8)return 0
    const hint=hints(el)
    if(blocked(el)||nonLogin(el))return 0
    if(el.type==='password')return 2
    if(!identifierControl(el)||reveal(el))return 0
    if(el.type==='number'&&!/phone|mobile|tel|手机号/i.test(hint))return 0
    if(el.type==='email'||el.type==='tel'||identifierHint.test(hint))return 1
    const scoped=form||loginPanel||panel?.matches('dialog,[role="form"],[role="dialog"]')
    if(identifiers.length===1 && (pair || login&&passwords.length===1 ||
       scoped&&(loginText.test(actions)||loginLine||login&&next)))return 1
    return 0
  }
  const type=kind(active)
  if(!type)return 0
  const users=controls.filter(el=>kind(el)===1)
  if(users.length>1)return 0
  const field=users[0],secret=passwordBox
  if(secret&&(kind(secret)!==2||(!capture&&secret.value)))return 0
  if(qqConnect && (field?.type!=='text' || field.name!=='qq' || secret?.name!=='password' ||
     secret.autocomplete!=='current-password'))return 0
  // The password step can carry the chosen username as hidden or read-only.
  const ownerInputs=localGroup?Array.from(formValue('elements')).filter(el=>el instanceof win.HTMLInputElement):all
  if(secret&&localGroup&&!field&&ownerInputs.some(el=>!all.includes(el)&&identifierControl(el)&&
    visible(el)&&!el.disabled&&!el.readOnly&&!nonLogin(el)))return 0
  const fixedUsers=secret ? ownerInputs.filter(el=>el!==field&&el.type!=='password'&&el.value&&
    (el.disabled||el.readOnly||!visible(el)||el.type==='hidden')&&
    (/(?:^|\s)username(?:$|\s)/i.test(el.autocomplete)||/^(username|email|login|identifier)$/i.test(el.name))) : []
  if(secret&&!field&&identifiers.some(el=>!fixedUsers.includes(el)))return 0
  if(!secret){
    const identifier=/username|identifier|user[_-]?id|用户名|账号|帐号/i.test(hints(field))
    // Also support passwordless links and forms using a text-only control
    // instead of a semantic button, bounded to this form/dialog.
    const passwordless=!!(form||panel)&&/magic link|send (?:me )?(?:a )?(?:sign.in|login) link|发送登录链接|获取短信验证码|邮箱登录|使用邮件继续|send sign.in code/i.test(groupText)
    if(!identifier&&!login&&!next&&!contactStep&&!passwordless&&!/auth|signin|login/i.test(form&&formValue('action')||''))return 0
  }
  if(capture)return type===1&&field===active&&
    (pair||login||next||contactStep||loginRoute||qqConnect)?active:null
  // QQ's embedded QQ-number form and the full email form share a mailbox.
  const legacyQQ = ['xui.ptlogin2.qq.com','ssl.ptlogin2.qq.com'].includes(location.hostname)
    && field?.type === 'text' && (field.id === 'u' || field.name === 'u')
  const qqNumber = (qqConnect || legacyQQ) && /^[1-9]\d+@qq\.com$/i.test(user)
  if(!inspect && qqConnect && !qqNumber)return 0
  const loginName = qqNumber ? user.split('@')[0] : user
  const matchesUser = value => [loginName.toLowerCase(),user.toLowerCase()].includes(value.toLowerCase())
  // The chosen address can appear outside the password form.
  const profile = secret && !field && (doc.location.origin === 'https://accounts.google.com' ?
    doc.getElementById('profileIdentifier') : !account && ['https://login.live.com','https://login.microsoftonline.com'].includes(origin) &&
    (doc.getElementById('displayName')||doc.getElementById('userDisplayName')))
  const profileEmail = profile && visible(profile) && (profile.getAttribute('data-email') || profile.innerText).trim()
  const selectedUsers = () => [field?.value,...fixedUsers.map(el=>el.value),
    /^[^\s@]+@[^\s@]+$/.test(profileEmail||'') ? profileEmail : ''].filter(Boolean)
  const usersBefore = selectedUsers()
  const mismatch = usersBefore.some(value=>!matchesUser(value))
  if(inspect){
    const rect=active.getBoundingClientRect()
    const bounds=[conflict?3:type,left+rect.left,topOffset+rect.top,rect.width,rect.height,innerWidth]
    // A selected address can suppress an unrelated saved password suggestion.
    if(!account&&type===2&&usersBefore.length){
      const addresses=usersBefore.map(value=>(qqConnect||legacyQQ)&&/^[1-9]\d+$/.test(value)?value+'@qq.com':value)
      const first=addresses[0]
      if(first.length<=240&&/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(first)&&
         addresses.every(value=>value.toLowerCase()===first.toLowerCase()))return {bounds,mailUser:first}
    }
    return bounds
  }
  function fill(el, value, expected) {
    if (!el || !value || !el.isConnected || el.value || kind(el)!==expected) return false
    if (formOf(el) !== form || !allowed() || location.origin !== origin ||
        (address && location.href !== address) || el.ownerDocument!==doc) return false
    if (expected===2 && el.autocomplete==='new-password' && !confirmedLogin) return false
    if (el.type==='number' && !/^\d+$/.test(value)) return false
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set.call(el,value)
    if (!el.value) return false
    el.dispatchEvent(new win.Event('input',{bubbles:true,composed:true}))
    el.dispatchEvent(new win.Event('change',{bubbles:true}))
    return true
  }
  if(confirmedMismatch){
    const review=globalThis.nookLoginMismatch
    if(!review||review.id!==reviewID)return 0
    delete globalThis.nookLoginMismatch
    if(!mismatch||review.active!==active||review.secret!==secret||review.form!==form||
       review.address!==doc.location.href||review.users.length!==usersBefore.length||
       review.users.some((value,index)=>value!==usersBefore[index]))return 0
    return fill(secret,password,2)?2:0
  }
  if(mismatch){
    if(!password||active!==secret||!reviewID)return 0
    // Keep the approval tied to the live field and account in the isolated world.
    globalThis.nookLoginMismatch={id:reviewID,active,secret,form,address:doc.location.href,users:usersBefore}
    return -1
  }
  let mask = fill(field,loginName,1) ? 1 : 0
  if ((!field || (field.isConnected && formOf(field)===form && matchesUser(field.value))) &&
      selectedUsers().every(matchesUser) && fill(secret,password,2)) mask |= 2
  return mask
})
