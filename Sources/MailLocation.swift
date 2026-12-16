import Foundation

// Only reopen known, read-only mailbox destinations. In particular, don't
// persist redirects, URL parameters, search terms or links opened from emails.
enum MailLocation {
    static func safe(_ url:URL?, for home:URL) -> URL? {
        guard let url, url.scheme == home.scheme, url.host == home.host,
              url.port == home.port, url.user == nil, url.password == nil,
              url.query == nil, url.absoluteString.utf8.count < 640,
              let origin = URLComponents(url:url,resolvingAgainstBaseURL:false) else { return nil }
        let path = origin.percentEncodedPath
        let fragment = origin.percentEncodedFragment ?? ""
        func matches(_ string:String, _ rule:String) -> Bool {
            string.range(of:"^" + rule + "$",options:.regularExpression) != nil
        }
        switch home.host {
        case "mail.google.com":
            guard matches(path,"/mail/u/[0-9]+/?"),
                  matches(fragment,"(inbox|sent|starred|important|snoozed|all|spam|trash|drafts|scheduled)(/[A-Za-z0-9_-]{8,160})?") else { return nil }
        case "outlook.live.com","outlook.office.com":
            guard fragment.isEmpty,
                  matches(path,"/mail/([0-9]+/)?(inbox|sentitems|archive|deleteditems|junkemail|drafts)(/id/[A-Za-z0-9_+=-]{8,480})?/?") else { return nil }
        default:
            let folder = "(inbox|sent|sentitems|archive|trash|drafts|starred|spam|junk)"
            let pathFolder = matches(path,"/(mail/)?"+folder+"/?") && fragment.isEmpty
            let hashFolder = path == home.path || path == home.path + "/"
            guard pathFolder || (hashFolder && matches(fragment,"/?(mail/)?"+folder+"/?")) else { return nil }
        }
        return url
    }
}
