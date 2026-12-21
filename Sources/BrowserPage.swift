import WebKit

func webURL(_ raw:String) -> URL? {
    guard let url = URL(string:raw), let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https", url.host?.isEmpty == false,
          url.user == nil, url.password == nil else { return nil }
    if let port = url.port, !(0...65535).contains(port) { return nil }
    return url
}

// Keep the record's normal inbox URL. The account picker is only for an
// initial sign-in, an explicit retry or a logged-out landing page.
struct OutlookEntry {
    static let inbox = URL(string:"https://outlook.live.com/mail/")!
    static let signIn = URL(string:"https://outlook.live.com/mail/?prompt=select_account")!
    private var lookingForInbox = false

    mutating func start(newMailbox:Bool) -> URL {
        lookingForInbox = !newMailbox
        return newMailbox ? Self.signIn : Self.inbox
    }

    mutating func replaceLandingPage(_ url:URL, automatic:Bool) -> Bool {
        guard lookingForInbox else { return false }
        if automatic && url.host == Self.inbox.host { return false }
        lookingForInbox = false
        // Only redirect a top-level automatic GET, never a clicked link,
        // a form submission, or a navigation inside the Microsoft sign-in flow.
        return automatic && url.host == "www.microsoft.com" &&
            url.path.lowercased().split(separator:"/").contains("outlook")
    }
}

// Tabs and credential permissions are always scoped to one record.
@MainActor
final class BrowserProfile {
    let id:UUID
    let kind:PageKind
    let store:WKWebsiteDataStore
    private var pages:[String:BrowserPage] = [:]
    private var initialHint:BrowserPreconnect?
    private var standby:WKWebView?
    private(set) var browser:BrowserPage?
    var isEmpty:Bool { pages.isEmpty }
    var backgroundPages:[BrowserPage] { pages.values.filter { $0.view.superview == nil } }
    var savedLocation:URL? {
        guard let browser, browser.remember else { return nil }
        if let location = browser.savedLocation { return location }
        // An empty or unrelated extra tab should not erase the inbox position.
        let inbox = id.uuidString.lowercased()
        return pages[inbox]?.savedLocation
    }
    func contains(_ page:BrowserPage)->Bool { pages[page.tab] === page }

    init(id:UUID,kind:PageKind = .mail,store:WKWebsiteDataStore? = nil,hint:BrowserPreconnect? = nil,standby:WKWebView? = nil) {
        self.standby = standby
        initialHint = hint
        self.store = kind == .preview ? .nonPersistent() : (store ?? WKWebsiteDataStore(forIdentifier:id))
        self.id = id
        self.kind = kind
    }
    func open(_ url:URL, remember:Bool, tab:String = "") -> BrowserPage {
        if let browser, browser.home != url { close() }
        let page = pages[tab] ?? BrowserPage(id:id,url:url,kind:kind,tab:tab,store:store)
        if browser !== page { browser?.mailSignIn?.cancel() }
        if let standby {
            page.view.standby = standby
            self.standby = nil
        }
        if let initialHint {
            page.view.entryHint = initialHint
            self.initialHint = nil
        }
        page.setRemember(remember)
        pages[tab] = page
        browser = page
        return page
    }
    func closeTab(_ tab:String) {
        guard let closed = pages.removeValue(forKey:tab) else { return }
        if browser === closed { browser = pages.values.first }
        closed.view.closePage()
    }
    func close() {
        for tab in Array(pages.keys) { closeTab(tab) }
    }
}

@MainActor
final class BrowserPage {
    let id: UUID
    let tab:String
    let view: BrowserView
    let kind:PageKind
    let home: URL
    let mailSignIn:MailSignIn?
    // A speculative page that has never been shown is the first candidate.
    var hiddenSince:TimeInterval = -.infinity
    private var outlook = OutlookEntry()
    private var outlookTimer:Timer?
    private var slow = false
    // Approval is scoped to this live tab, never persisted
    // or inherited by other tabs, profiles, redirects or nested documents.
    private var approvedTarget:LoginTarget?
    var loginTarget:LoginTarget? {
        guard failure.isEmpty, kind == .account || kind == .mail,
              let target = LoginTarget(url:view.address,frame:view.focusedFrame?.origin) else { return nil }
        if kind == .mail {
            guard let origin = LoginDestination.origin(home:home,page:view.address),
                  LoginDestination.frameOrigins(for:origin).contains(target.recipient) else { return nil }
        }
        return target
    }
    var loginOrigin:String? {
        guard let target = loginTarget else { return nil }
        if kind == .mail || target == approvedTarget { return target.recipient }
        guard target.frame == nil else { return nil }
        return LoginDestination.accountOrigin(home:home,page:view.address)
    }
    func approveLogin(_ target:LoginTarget) {
        guard kind == .account, loginTarget == target else { return }
        approvedTarget = target
        update()
    }
    var canRetryOutlook:Bool {
        guard kind == .mail, home == OutlookEntry.inbox else { return false }
        if !failure.isEmpty { return true }
        guard let host = view.address?.host else { return false }
        if host == "www.microsoft.com" { return view.address?.path.lowercased().contains("/outlook") == true }
        if host == "login.live.com" || host == "login.microsoftonline.com" { return slow && view.loading }
        let splash = view.pageTitle == "Outlook" && (view.address == home || view.address == OutlookEntry.signIn)
        return slow && host == home.host && (view.loading || splash)
    }
    func retryOutlook() {
        guard canRetryOutlook else { return }
        view.stopPage()
        view.navigate(outlook.start(newMailbox:true),entry:true)
    }
    fileprivate private(set) var remember = false
    func setRemember(_ enabled:Bool) {
        guard enabled != remember else { return }
        remember = enabled
        view.preference = enabled ? RememberLogin.script(for:home) : nil
    }
    var changed: ((BrowserPage,String) -> Void)?
    fileprivate init(id:UUID,url:URL,kind:PageKind,tab:String,store:WKWebsiteDataStore) {
        self.tab = tab
        self.kind = kind
        self.id = id
        home = url
        mailSignIn = kind == .mail && MailIdentity.supportsSignIn(url) ? MailSignIn() : nil
        view = BrowserView(id:id,kind:kind,home:url,store:store)
        view.allow = { [weak self] url,automatic in
            guard let self, webURL(url.absoluteString) != nil else { return false }
            if self.kind == .mail, self.home == OutlookEntry.inbox, self.outlook.replaceLandingPage(url,automatic:automatic) {
                DispatchQueue.main.async { [weak self] in self?.view.navigate(OutlookEntry.signIn,entry:true) }
                return false
            }
            return true
        }
        view.event = { [weak self] event in
            guard let self else { return }
            switch event {
            case "start": self.started()
            case "retry": self.restoring = false // Do not stack a second fallback.
            case "reconnected": self.update("")
            case "finish": self.finished()
            case "fail": self.mailSignIn?.cancel(); self.failed()
            case "crash": self.mailSignIn?.cancel(); self.processEnded()
            default: self.update()
            }
        }
    }
    // Restore only validated mailbox locations, otherwise use the stable entry point.
    private var needsHome = true
    private(set) var blank = false
    private var lastPage:URL?
    private var restoring = false
    var savedLocation:URL? {
        guard remember else { return nil }
        return MailLocation.safe(view.address ?? view.sleepingURL,for:home) ?? lastPage
    }
    private var idle:Bool {
        kind != .preview && !blank && failure.isEmpty && view.superview == nil &&
            ProcessInfo.processInfo.systemUptime - hiddenSince >= 30 * 60
    }
    func canSleep() async -> Bool {
        guard idle else { return false }
        return await view.canReleaseWebKit()
    }
    func sleepIfIdle() -> Bool {
        guard idle, view.releaseIfSafe() else { return false }
        outlookTimer?.invalidate()
        approvedTarget = nil
        return true
    }
    private var recovering = false
    func resume(newMailbox:Bool = false, location:URL? = nil, destination:URL? = nil, blank:Bool = false) {
        if view.restoreWebKit() { update(); return }
        guard needsHome else { update(); return }
        needsHome = false
        self.blank = blank
        if blank { update(); return }
        lastPage = remember && !newMailbox ? MailLocation.safe(lastPage ?? location,for:home) : nil
        restoring = lastPage != nil
        if let destination {
            restoring = false
            lastPage = nil
            view.navigate(destination)
        } else if let lastPage {
            if kind == .mail, home == OutlookEntry.inbox { _ = outlook.start(newMailbox:false) }
            view.navigate(lastPage,entry:true)
        } else if kind == .mail, home == OutlookEntry.inbox {
            view.navigate(outlook.start(newMailbox:newMailbox),entry:true)
        } else {
            let inbox = kind == .mail && home.absoluteString == "https://mail.google.com/" ? home.appendingPathComponent("mail",isDirectory:true) : home
            view.navigate(inbox,entry:true)
        }
        update()
    }
    func navigate(_ url:URL) {
        mailSignIn?.cancel()
        blank = false
        restoring = false
        view.navigate(url,entry:url == home || url.path.isEmpty || url.path == "/")
    }
    func refresh() {
        // An initial GET can still be preparing, before WebKit publishes a URL.
        // Refresh must not replace a new tab's destination with its profile home.
        guard !blank else { return }
        mailSignIn?.cancel()
        if let url = view.failedURL {
            needsHome = false
            view.navigate(url,entry:view.canRetryEntry)
        } else if view.loading && view.address == nil {
            return
        } else if needsHome || view.address == nil {
            needsHome = true
            resume()
        } else {
            view.refreshPage()
        }
    }
    private var failure = ""
    func update(_ message:String? = nil) {
        if let message {
            failure = message
            if message.isEmpty { view.clearFailure() }
            else { view.showFailure(message,fallback:home) { [weak self] in self?.refresh() } }
        }
        changed?(self,failure)
    }
    private func started() {
        // Keep the failure controls usable until the new document commits.
        if view.failedURL != nil && view.canRetryEntry { update(); return }
        if kind == .mail, home == OutlookEntry.inbox {
            slow = false
            outlookTimer?.invalidate()
            // Sign-in can stop responding after the document finishes loading.
            // Offer a fresh GET without interrupting MFA or replaying a POST.
            outlookTimer = Timer.scheduledTimer(withTimeInterval:10,repeats:false) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.slow = true
                    self?.update()
                }
            }
        }
        update("")
    }
    private func finished() {
        recovering = false
        restoring = false
        lastPage = nil
        update("")
    }
    private func failed() {
        if restoring {
            restoring = false
            lastPage = nil
            needsHome = true
            resume()
            return
        }
        update("无法打开站点")
    }
    private func processEnded() {
        guard !blank else { return }
        lastPage = savedLocation
        needsHome = true
        guard view.superview != nil, !view.isHidden else { return }
        guard !recovering else { update("网页已暂停"); return }
        recovering = true
        resume()
    }
}
