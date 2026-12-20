'use strict'
const signin = {
  'mail.google.com':['accounts.google.com'],
  'outlook.live.com':['login.live.com','login.microsoftonline.com'],
  'outlook.office.com':['login.microsoftonline.com'],
  'mail.qq.com':['mail.qq.com','wx.mail.qq.com'],
  'www.icloud.com':['www.icloud.com']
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
    if (h.hostname === 'mail.qq.com' && p.pathname !== '/' && !p.pathname.startsWith('/login')) return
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
    safe=(!u.hash && folder.test(u.pathname)) || (u.pathname===h.pathname && folder.test(u.hash.replace(/^#\/?/,'/')))
  }
  if (safe) return u.href
}
function mailIdentity(home,raw,title) {
  let h,u
  try { h=web(home); u=web(raw) } catch { return }
  if (h.protocol!=='https:' || u.protocol!=='https:' || h.port || u.port || title.length>2048) return
  const qq=h.host==='mail.qq.com'
  if (h.host!==u.host && !(qq && u.host==='wx.mail.qq.com')) return
  const parts=title.split(' - ').map(s=>s.trim()), name=parts.at(-2), service=parts.at(-1)
  if (parts.length<(qq?2:3) || !name || name.length>240) return
  const email=/^[^\s@]+@[\w-]+(\.[\w-]+)+$/.test(name)
  if (qq && /^QQ ?邮箱$/.test(service) && email && /@qq\.com$/i.test(name)) return name
  if (h.host==='mail.google.com' && /^\/mail\/u\/\d+\/?$/.test(u.pathname) && service==='Gmail' && email) return name
  if (['outlook.live.com','outlook.office.com'].includes(h.host) && /^\/mail(\/|$)/.test(u.pathname) && service==='Outlook') {
    if (email || (parts.length===3 && /^(Mail|邮件|郵件|Inbox|收件箱|收件匣)$/.test(parts[0]) && /^[\p{L}\p{N} .’'·_-]{1,64}$/u.test(name))) return name
  }
}
module.exports={web,loginOrigin,locationFor,mailIdentity}
