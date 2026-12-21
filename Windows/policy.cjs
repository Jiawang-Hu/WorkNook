'use strict'
const signin = {
  'mail.google.com':['accounts.google.com'],
  'outlook.live.com':['login.live.com','login.microsoftonline.com'],
  'outlook.office.com':['login.microsoftonline.com'],
  'mail.qq.com':['mail.qq.com','wx.mail.qq.com'],
  'www.icloud.com':['www.icloud.com','www.icloud.com.cn']
}
const officeMailHosts=new Set(['outlook.office.com','outlook.office365.com','outlook.cloud.microsoft'])
function outlookPlaceholder(value) {
  return typeof value==='string' && /^outlook_[a-z0-9]{8,}(?:@outlook\.com)?$/i.test(value.trim())
}
function web(raw) {
  let url
  try { url = new URL(raw) } catch {}
  if (!url || !['http:','https:'].includes(url.protocol) || !url.hostname || url.username || url.password)
    throw Error('请检查网址，仅支持 HTTP 和 HTTPS')
  return url
}
function loginOrigin(home, page, frame = page) {
  try {
    const h = web(home), p = web(page), f = web(frame)
    if ([h,p,f].some(u=>u.protocol !== 'https:')) return
    const hosts = Object.hasOwn(signin,h.hostname) && signin[h.hostname]
    if (!hosts) return h.origin === p.origin && p.origin === f.origin ? f.origin : undefined
    if (h.port || p.port || f.port || !hosts.includes(p.hostname)) return
    if (h.hostname === 'mail.qq.com' && p.pathname !== '/' && !p.pathname.startsWith('/login') && p.pathname!=='/cgi-bin/loginpage') return
    if (h.hostname === 'www.icloud.com' && !/^\/(mail\/?)?$/.test(p.pathname)) return
    if (p.origin === f.origin) return p.origin
    if (h.hostname === 'mail.qq.com' && ['graph.qq.com','xui.ptlogin2.qq.com','ssl.ptlogin2.qq.com'].includes(f.hostname)) return f.origin
    if (h.hostname === 'www.icloud.com' && ['idmsa.apple.com','account.apple.com'].includes(f.hostname)) return f.origin
  } catch {}
}
function locationFor(home,raw) {
  let h,u
  try { h=web(home); u=web(raw) } catch { return }
  if (u.origin!==h.origin || raw.includes('?') || Buffer.byteLength(raw)>=640) return
  let safe
  if (h.hostname==='mail.google.com')
    safe=/^\/mail\/u\/\d+\/?$/.test(u.pathname) && /^#(inbox|sent|starred|important|snoozed|all|spam|trash|drafts|scheduled)(\/[\w-]{8,160})?$/.test(u.hash)
  else if (['outlook.live.com','outlook.office.com'].includes(h.hostname))
    safe=!u.hash && /^\/mail\/(\d+\/)?(inbox|sentitems|archive|deleteditems|junkemail|drafts)(\/id\/[\w+=-]{8,480})?\/?$/.test(u.pathname)
    else {
    const folder=/^\/(mail\/)?(inbox|sent|sentitems|archive|trash|drafts|starred|spam|junk)\/?$/
    safe=(!u.hash && folder.test(u.pathname)) || ([h.pathname,h.pathname+'/'].includes(u.pathname) && folder.test(u.hash.replace(/^#\/?/,'/')))
  }
  if (safe) return u.href
}
function matchesMailboxHost(home,host) {
  return home===host || (home==='mail.qq.com' && host==='wx.mail.qq.com') ||
    (home==='outlook.office.com' && officeMailHosts.has(host)) || (home==='www.icloud.com' && host==='www.icloud.com.cn')
}
function mailboxProvider(home,raw) {
  let h,u
  try { h=web(home); u=web(raw) } catch { return }
  if (h.protocol!=='https:' || u.protocol!=='https:') return
  if (!Object.hasOwn(signin,h.hostname)) return h.origin===u.origin?'custom':undefined
  if (h.port || u.port || !matchesMailboxHost(h.host,u.host)) return
  if (h.host==='www.icloud.com' && /^\/mail\/?$/.test(u.pathname)) return 'icloud'
  if (h.host==='mail.qq.com' && (u.pathname==='/cgi-bin/frame_html' ||
      (u.host==='wx.mail.qq.com' && /^\/home(?:\/index)?\/?$/.test(u.pathname)))) return 'qq'
  if (h.host==='mail.google.com' && (/^\/mail\/u\/\d+\/?$/.test(u.pathname) ||
      /^\/mail\/?$/.test(u.pathname))) return 'gmail'
  if (['outlook.live.com','outlook.office.com'].includes(h.host) && /^\/mail(?:\/|$)/.test(u.pathname)) return 'outlook'
}
function mailboxLoginComplete(home,raw) {
  const provider=mailboxProvider(home,raw)
  return (provider==='gmail' && /^\/mail\/u\/\d+\/?$/.test(web(raw).pathname)) || provider==='qq' ||
    (provider==='outlook' && !web(raw).searchParams.has('prompt'))
}
module.exports={web,loginOrigin,locationFor,mailboxLoginComplete,outlookPlaceholder,officeMailHosts,mailboxProvider}
