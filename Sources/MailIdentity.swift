import Foundation

// Only use the account slot in a known webmail title. Never forward the
// full title (which may include a subject or search terms) to the workspace.
enum MailIdentity {
    static func account(home:URL, url:URL?, title:String?) -> String? {
        guard let url, home.scheme == "https", url.scheme == home.scheme,
              (url.host == home.host || (home.host == "mail.qq.com" && url.host == "wx.mail.qq.com")),
              home.port == nil, url.port == nil, url.user == nil, url.password == nil,
              let title, title.utf8.count < 2048 else { return nil }
        let parts = title.components(separatedBy:" - ").map { $0.trimmingCharacters(in:.whitespaces) }
        guard parts.count >= 3 || (home.host == "mail.qq.com" && parts.count == 2) else { return nil }
        let value = parts[parts.count-2]
        guard !value.isEmpty, value.count <= 240 else { return nil }
        let email = value.range(of:#"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$"#,options:.regularExpression) != nil
        switch home.host {
        case "mail.google.com":
            guard url.path.range(of:#"^/mail/u/[0-9]+/?$"#,options:.regularExpression) != nil,
                  parts.last == "Gmail", email else { return nil }
        case "outlook.live.com","outlook.office.com":
            guard url.path == "/mail" || url.path.hasPrefix("/mail/"), parts.last == "Outlook" else { return nil }
            // Outlook often uses the account holder's display name instead of an address.
            if !email {
                guard parts.count == 3, ["Mail","邮件","郵件","Inbox","收件箱","收件匣"].contains(parts[0]),
                      value.range(of:#"^[\p{L}\p{M}\p{N} .’'·_-]{1,64}$"#,options:.regularExpression) != nil else { return nil }
            }
        case "mail.qq.com":
            guard parts.last == "QQ邮箱" || parts.last == "QQ 邮箱",
                  email, value.lowercased().hasSuffix("@qq.com") else { return nil }
        default: return nil
        }
        return value
    }
}
