import Foundation

// A field suggestion is only a hint. Recheck the actual visible browser
// and its destination on every user-initiated fill.
enum LoginDestination {
    private static func allowsCredentials(_ url:URL) -> Bool {
        guard webURL(url.absoluteString) != nil else { return false }
        #if TESTING
        if profileRun != nil, url.absoluteString.hasPrefix(testOrigin + "/") { return true }
        #endif
        return url.scheme?.lowercased() == "https"
    }

    static func accountOrigin(home:URL,page:URL?)->String? {
        guard let page, allowsCredentials(home), allowsCredentials(page),
              home.scheme == page.scheme, let host = home.host?.lowercased(), host == page.host?.lowercased(),
              (home.port ?? 443) == (page.port ?? 443) else { return nil }
        let port = home.port.flatMap { $0 == 443 ? nil : ":"+String($0) } ?? ""
        return (home.scheme ?? "https")+"://"+host+port
    }
    private static let providers:Set<String> = ["mail.google.com","outlook.live.com","outlook.office.com","mail.qq.com","www.icloud.com"]
    static func origin(home:URL, page:URL?) -> String? {
        guard let page, page.user == nil, page.password == nil else { return nil }
        #if TESTING
        if profileRun != nil, home.absoluteString == testOrigin+"/",
           home.scheme == "http" { return page.absoluteString.hasPrefix(testOrigin+"/signin") ? testOrigin : nil }
        #endif
        // Custom mail providers have no trusted cross-site redirects.
        if !providers.contains(home.host?.lowercased() ?? "") {
            return accountOrigin(home:home,page:page)
        }
        guard home.scheme == "https", home.port == nil, page.scheme == "https",
              page.port == nil || page.port == 443, let host = page.host?.lowercased() else { return nil }
        switch (home.host?.lowercased(),host) {
        case ("mail.google.com","accounts.google.com"),
             ("outlook.live.com","login.live.com"),
             ("outlook.live.com","login.microsoftonline.com"),
             ("outlook.office.com","login.microsoftonline.com"):
            return "https://" + host
        case ("mail.qq.com","mail.qq.com"), ("mail.qq.com","wx.mail.qq.com"):
            guard page.path.isEmpty || page.path == "/" || page.path.hasPrefix("/login") else { return nil }
            return "https://" + host
        case ("www.icloud.com","www.icloud.com"):
            guard page.path == "/mail" || page.path == "/" else { return nil }
            return "https://" + host
        default: return nil
        }
    }

    static func frameOrigins(for origin:String) -> [String] {
        switch origin {
        case "https://mail.qq.com","https://wx.mail.qq.com":
            return [origin,"https://graph.qq.com","https://xui.ptlogin2.qq.com","https://ssl.ptlogin2.qq.com"]
        case "https://www.icloud.com":
            return [origin,"https://idmsa.apple.com","https://account.apple.com"]
        default: return [origin]
        }
    }
}

// Identify the parent and the document that would actually receive the fill.
// A match in one frame must never authorize a different host or its parent.
struct LoginTarget: Equatable {
    let page:String
    let frame:String?
    var recipient:String { frame ?? page }
    var origins:[String] { frame.map { [page,$0] } ?? [page] }

    init?(url:URL?,frame:String?) {
        guard let url, let page = LoginDestination.accountOrigin(home:url,page:url) else { return nil }
        if let frame {
            guard let child = webURL(frame+"/"), child.scheme == "https",
                  LoginDestination.accountOrigin(home:child,page:child) == frame else { return nil }
        }
        self.page = page
        self.frame = frame
    }
}
