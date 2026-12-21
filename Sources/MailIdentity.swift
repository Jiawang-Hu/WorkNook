import Foundation

enum MailIdentity {
    static func supportsSignIn(_ home:URL) -> Bool {
        #if TESTING
        if mailSyncTest, home.absoluteString == testOrigin + "/" { return true }
        #endif
        return ["https://mail.google.com/","https://outlook.live.com/mail/",
                "https://outlook.office.com/mail/","https://mail.qq.com/"].contains(home.absoluteString)
    }

    static func loginComplete(home:URL, url:URL?) -> Bool {
        guard let url else { return false }
        #if TESTING
        if mailSyncTest, home.absoluteString == testOrigin + "/" {
            return [testOrigin + "/inbox",testOrigin + "/inbox?slow"].contains(url.absoluteString)
        }
        #endif
        guard supportsSignIn(home), url.scheme == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443 else { return false }
        switch (home.host,url.host) {
        case ("mail.google.com","mail.google.com"):
            return url.path.range(of:#"^/mail/u/[0-9]+/?$"#,options:.regularExpression) != nil
        case ("outlook.live.com","outlook.live.com"),
             ("outlook.office.com","outlook.office.com"),
             ("outlook.office.com","outlook.office365.com"),
             ("outlook.office.com","outlook.cloud.microsoft"):
            return (url.path == "/mail" || url.path.hasPrefix("/mail/")) &&
                !(URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems?.contains { $0.name == "prompt" } ?? false)
        case ("mail.qq.com","mail.qq.com"):
            return url.path == "/cgi-bin/frame_html"
        case ("mail.qq.com","wx.mail.qq.com"):
            return ["/cgi-bin/frame_html","/home","/home/index"].contains(url.path)
        default: return false
        }
    }
}

@MainActor
final class MailSignIn {
    private var input:(value:String, expires:TimeInterval)?

    func begin(_ value:String) {
        guard !value.isEmpty, value.utf16.count <= 240,
              value.rangeOfCharacter(from:CharacterSet.whitespacesAndNewlines.union(.controlCharacters)) == nil else { return }
        input = (value,ProcessInfo.processInfo.systemUptime + 900)
    }

    func cancel() { input = nil }

    func finish() -> String? {
        defer { cancel() }
        guard let input, input.expires > ProcessInfo.processInfo.systemUptime else { return nil }
        return input.value
    }
}
