import Foundation

// This script only sets a preference offered by a sign-in page.
// No native message handler, credentials or form submissions are involved.
@MainActor
enum RememberLogin {
    static func script(for home:URL) -> String? {
        let origins:[String]
        switch home.host?.lowercased() {
        case "mail.qq.com","wx.mail.qq.com":
            origins = ["https://mail.qq.com","https://wx.mail.qq.com"]
        case "mail.google.com":
            origins = ["https://accounts.google.com"]
        case "outlook.live.com","outlook.office.com":
            origins = ["https://login.live.com","https://login.microsoftonline.com"]
        case "www.icloud.com","icloud.com":
            origins = ["https://www.icloud.com","https://icloud.com"]
        default:
            guard var origin = URLComponents(url:home,resolvingAgainstBaseURL:false) else { return nil }
            origin.path = ""
            origin.query = nil
            origin.fragment = nil
            guard let value = origin.string else { return nil }
            origins = [value]
        }
        guard let data = try? JSONEncoder().encode(origins) else { return nil }
        return #"""
        (() => {
          if (!\#(String(decoding:data,as:UTF8.self)).includes(location.origin)) return
          if (globalThis.stopNookPreference) return
          const qq = location.hostname === 'mail.qq.com' || location.hostname === 'wx.mail.qq.com'
          const labels = new Set(['下次自动登录','自动登录','保持登录','保持登录状态','保持登入','保持登入狀態',
                                  'stay signed in','keep me signed in','keep me logged in','stay logged in'])
          const normalize = text => (text || '').toLowerCase().replace(/\s+/g,' ').trim()
          const timer = setInterval(check,350)
          function stop() {
            clearInterval(timer)
            document.removeEventListener('click',onClick,true)
          }
          globalThis.stopNookPreference = stop
          function onClick(event) {
            if (event.isTrusted && event.target.closest?.('label,input[type="checkbox"],[role="checkbox"]')) stop()
          }
          function check() {
            const selector = qq ? '.xmail-cmp-login-footer .cmp-footer-checkbox[role="checkbox"]'
                                : 'input[type="checkbox"],[role="checkbox"]'
            for (const box of document.querySelectorAll(selector)) {
              if (!box.getClientRects().length || box.matches(':disabled,[aria-disabled="true"]') ||
                  box.closest('[inert],[hidden],[aria-hidden="true"],[contenteditable]')) continue
              const native = box.matches('input[type="checkbox"]')
              const label = box.getAttribute('aria-label') ||
                            (native ? box.labels?.[0]?.textContent : box.textContent)
              if (!labels.has(normalize(label))) continue
              const checked = native ? String(box.checked) : box.getAttribute('aria-checked')
              if (checked !== 'false' && checked !== 'true') continue
              stop()
              if (checked === 'false') box.click()
              return
            }
          }
          document.addEventListener('click',onClick,true)
          window.addEventListener('pagehide',stop,{once:true})
          setTimeout(stop,30000)
          check()
        })()
        """#
    }
}
