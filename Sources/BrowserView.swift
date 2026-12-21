import WebKit

enum PageKind:String {
    case mail, account, project, preview

    var supportsEmbeddedTabs:Bool { self == .mail || self == .project }
}

// One signal per edited frame. Never collect field values or draft text.
private final class PageEdits:NSObject,WKScriptMessageHandler {
    var edited = false
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage) {
        edited = true
    }
}

// Only the isolated login scripts can report focus or a submitted identifier.
private final class LoginFrameFocus:NSObject,WKScriptMessageHandler {
    weak var owner:BrowserView?
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage) {
        guard let owner, let value = message.body as? String else { return }
        let frame = message.frameInfo
        if message.name == "mailLoginInput" {
            owner.mailLoginInput(value,frame:frame)
            return
        }
        owner.loginFocus(value) { [weak page = message.webView] script,done in
            guard let page else { done(nil); return }
            page.evaluateJavaScript(script,in:frame,in:.defaultClient) { result in done(try? result.get()) }
        }
    }
}

@MainActor
final class BrowserView:NSView, BrowserSurface, WKNavigationDelegate, WKUIDelegate {
    let id:UUID
    let kind:PageKind
    private let home:URL
    var preferQQPassword = false {
        didSet { if !preferQQPassword { pendingQQMode = nil } }
    }
    private var pendingQQMode:FrameExecutor?
    func showPendingQQLogin() {
        guard let execute = pendingQQMode, preferQQPassword, !closed, canShow,
              window?.isKeyWindow == true, window?.attachedSheet == nil,
              LoginDestination.origin(home:home,page:address) != nil else { return }
        preferQQPassword = false
        focusPage()
        execute("globalThis.nookShowQQPassword?.()") { _ in }
    }
    var event:((String)->Void)?
    var openTab:((URL)->Void)?
    var allow:((URL,Bool)->Bool)?
    private var web:WKWebView?
    private var preparedOutlookAdRules = false
    private let edits = PageEdits()
    private var submittedForm = false
    private var sleeping:(url:URL,state:Any)?
    var sleepingURL:URL? { sleeping?.url }
    private var observations:[NSKeyValueObservation] = []
    typealias FrameExecutor = (String,@escaping(Any?)->Void)->Void
    var focusedFrame:(origin:String,execute:FrameExecutor)?
    enum FocusChange { case focus, blur, ready }
    var onLoginFocus:((FocusChange)->Void)?
    var onMailLoginInput:((String)->Void)?
    fileprivate func mailLoginInput(_ value:String, frame:WKFrameInfo) {
        guard kind == .mail, !closed, canShow, window?.isKeyWindow == true, window?.attachedSheet == nil,
              let page = committedMailURL, let frameURL = frame.request.url,
              let parent = LoginDestination.origin(home:home,page:page),
              let recipient = LoginDestination.accountOrigin(home:frameURL,page:frameURL),
              LoginDestination.frameOrigins(for:parent).contains(recipient),
              !frame.isMainFrame || recipient == parent else { return }
        onMailLoginInput?(value)
    }
    func loginFocus(_ signal:String, execute:@escaping FrameExecutor) {
        guard !closed else { return }
        if signal == "qqMode" {
            guard preferQQPassword, kind == .mail, home.host == "mail.qq.com", canShow,
                  LoginDestination.origin(home:home,page:address) != nil else { return }
            pendingQQMode = execute
            showPendingQQLogin()
            return
        }
        if signal == "ready" { onLoginFocus?(.ready); return }
        if signal != "blur" {
            // Same-origin frames are inspected through the top document to
            // include their position and verify the entire focus chain.
            let previous = focusedFrame?.origin
            focusedFrame = signal.isEmpty ? nil : (signal,execute)
            if previous != focusedFrame?.origin { event?("state") }
        }
        onLoginFocus?(signal == "blur" ? .blur : .focus)
    }
    private let store:WKWebsiteDataStore
    var entryHint:BrowserPreconnect?
    var standby:WKWebView?
    private var pending:UUID?
    private func cancelPending() {
        pending = nil
        entryHint = nil
    }
    #if TESTING
    var responseTimeout:TimeInterval = 60
    var useProxyStart = true
    #else
    private let responseTimeout:TimeInterval = 60
    private var useProxyStart:Bool { NetworkChanges.shared.usesProxy }
    #endif
    // Only an app-initiated entry GET can own this timer. A WKNavigation
    // identifies one attempt even if the next tab request has the same URL.
    private struct Opening {
        let started = ProcessInfo.processInfo.systemUptime
        let navigation:WKNavigation
        let url:URL
        let retried:Bool
        let timer:Timer
        let reconnect:Reconnect?
    }
    private var opening:Opening? {
        willSet { opening?.timer.invalidate() }
    }
    // Transfer this budget between the error screen and its next GET. A
    // failed automatic attempt must not start another pair of initial loads.
    private final class Reconnect {
        var delays:[TimeInterval]
        init(timedOut:Bool) {
            // A complete response timeout has already spent a full attempt.
            // Only one unattended retry in this case, even across callbacks.
            delays = timedOut ? [4] : [4,10,25]
        }
        var lastAttempt:TimeInterval = -.infinity
    }
    private var waiting:Reconnect?
    private var reconnectTimer:Timer? {
        willSet { reconnectTimer?.invalidate() }
    }
    var canRetryEntry:Bool { waiting != nil || opening?.reconnect != nil }
    private var firstNavigation:(navigation:WKNavigation,start:TimeInterval)?
    var onFirstCommit:((TimeInterval)->Void)?
    private var requested:URL?
    private var failureView:BrowserFailureView?
    private(set) var failedURL:URL?
    private var hasContent = false
    private var closed = false
    var address:URL? { web?.url }
    // A pending URL is for the address bar only, never for login authorization.
    var displayAddress:URL? { failedURL ?? address ?? requested }
    var pageTitle:String? { web?.title }
    var loading:Bool { pending != nil || web?.isLoading == true }
    // During a redirect WebKit can expose the next URL with the old title.
    // Use an early title only after this document commits and publishes its own.
    private var committedMailURL:URL?
    private var receivedMailTitle = false
    var mailDocumentReady:Bool {
        guard pending == nil, let committedMailURL, let address else { return false }
        return committedMailURL.scheme == address.scheme && committedMailURL.host == address.host &&
            committedMailURL.port == address.port
    }
    var mailDocumentPublished:Bool { mailDocumentReady && (receivedMailTitle || !loading) }
    var progress:Double { web?.estimatedProgress ?? 1 }
    var backAvailable:Bool { web?.canGoBack ?? false }
    var forwardAvailable:Bool { web?.canGoForward ?? false }
    var preference:String? {
        didSet {
            if preference == nil && oldValue != nil {
                evaluate("globalThis.stopNookPreference?.()") { _ in }
            }
        }
    }
    static let focusScript = script("login-focus")
    static let fields = script("login-fields")
    static let passkeys = script("passkey-suggestions")
    private static func script(_ name:String)->String {
        try! String(contentsOf:Bundle.main.url(forResource:name,withExtension:"js")!,encoding:.utf8)
    }
    init(id:UUID,kind:PageKind,home:URL,store:WKWebsiteDataStore) {
        self.store = store
        self.home = home
        self.id = id
        self.kind = kind
        super.init(frame:NSRect(x:0,y:0,width:832,height:718))
        wantsLayer = true
        layer?.backgroundColor = NSColor.white.cgColor
    }
    required init?(coder:NSCoder) { fatalError() }
    func showFailure(_ message:String, fallback:URL, retry:@escaping()->Void) {
        let url = requested ?? fallback
        failedURL = url
        hasContent = false
        failureView?.removeFromSuperview()
        let error = BrowserFailureView(bounds:bounds,message:message,url:url,retry:retry)
        if waiting != nil {
            error.onReturnFromAbove = { [weak self] in
                guard let self, self.waiting != nil else { return }
                self.returnedToPage()
            }
        }
        failureView = error
        addSubview(error)
        if let window, let responder = window.firstResponder as? NSView, responder.isDescendant(of:self) {
            window.makeFirstResponder(nil)
        }
        if let waiting {
            if NetworkChanges.shared.offline {
                error.showStatus("网络已断开，恢复后自动重试")
            } else if let delay = waiting.delays.first {
                error.showStatus("将自动重试，也可切换节点后返回此页")
                scheduleReconnect(after:delay)
            } else {
                error.showStatus("切换节点后返回此页可自动重试")
            }
        }
    }
    func clearFailure() {
        cancelReconnect()
        guard failedURL != nil else { return }
        failedURL = nil
        failureView?.removeFromSuperview()
        failureView = nil
    }
    private func cancelReconnect() {
        reconnectTimer = nil
        waiting = nil
    }

    func returnedToPage() {
        // Switching tabs or refocusing a window says nothing about the route.
        guard waiting != nil else { return }
        connectionChanged()
    }

    func connectionChanged() {
        guard waiting != nil || opening != nil else { return }
        reconnectTimer = nil
        if NetworkChanges.shared.offline {
            failureView?.showStatus("网络已断开，恢复后自动重试")
            return
        }
        // Coalesce route, proxy and activation notifications from one switch.
        scheduleReconnect(after:0.65)
    }

    private func scheduleReconnect(after delay:TimeInterval) {
        guard canShow else { return }
        let navigation = opening?.navigation
        let last = waiting?.lastAttempt ?? opening?.started ?? -.infinity
        let interval = max(delay,last + 3 - ProcessInfo.processInfo.systemUptime)
        reconnectTimer = Timer.scheduledTimer(withTimeInterval:interval,repeats:false) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self, self.reconnectTimer === timer else { return }
                self.reconnectTimer = nil
                if self.opening?.navigation === navigation { self.reconnectIfNeeded() }
            }
        }
    }

    private func reconnectIfNeeded() {
        guard canShow, !NetworkChanges.shared.offline, !closed, !edits.edited,
              !submittedForm, focusedFrame == nil, let web else { return }
        if let attempt = opening {
            // Still waiting for headers on the old route.
            guard web.isLoading, requested == attempt.url else { return }
            opening = nil
            web.stopLoading()
            event?("retry")
            startEntry(attempt.url,in:web,entry:true,retried:true,reconnect:attempt.reconnect)
        } else if let retry = waiting, !loading, let url = failedURL, url == requested {
            waiting = nil
            if !retry.delays.isEmpty { retry.delays.removeFirst() }
            failureView?.showStatus("正在重新连接…")
            startEntry(url,in:web,entry:true,retried:true,reconnect:retry)
        }
    }
    private func prepareWebKit() {
        guard !closed, web == nil else { return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        #if TESTING
        if ["public-menus","qq-menu"].contains(ProcessInfo.processInfo.environment["NOOK_PHASE"] ?? "") { config.websiteDataStore = .nonPersistent() }
        #endif
        let page:WKWebView
        if let standby, standby.configuration.websiteDataStore === config.websiteDataStore,
           standby.url == nil, !standby.isLoading {
            page = standby
            page.frame = bounds
        } else {
            page = WKWebView(frame:bounds,configuration:config)
        }
        self.standby = nil
        let controller = page.configuration.userContentController
        if kind != .preview {
            controller.add(edits,contentWorld:.defaultClient,name:"pageEdited")
            controller.addUserScript(WKUserScript(source:"""
                (()=>{
                    const events=['beforeinput','input','change','drop','compositionstart','submit']
                    function edited(){
                        for(const event of events)removeEventListener(event,edited,true)
                        webkit.messageHandlers.pageEdited.postMessage(true)
                        addEventListener('pageshow',event=>{
                            if(event.persisted)webkit.messageHandlers.pageEdited.postMessage(true)
                        })
                    }
                    for(const event of events)addEventListener(event,edited,true)
                })()
                """,injectionTime:.atDocumentStart,forMainFrameOnly:false,in:.defaultClient))
        }
        if kind == .mail || kind == .account {
            let observer = LoginFrameFocus()
            observer.owner = self
            controller.add(observer,contentWorld:.defaultClient,name:"loginFocus")
            let report = "(s=>webkit.messageHandlers.loginFocus.postMessage(s))"
            if kind == .mail && home.host == "mail.qq.com" {
                let mode = Self.script("qq-mail") + report
                controller.addUserScript(WKUserScript(source:mode,injectionTime:.atDocumentStart,forMainFrameOnly:false,in:.defaultClient))
            }
            let focus = Self.focusScript + report
            controller.addUserScript(WKUserScript(source:focus,injectionTime:.atDocumentStart,forMainFrameOnly:false,in:.defaultClient))
            if kind == .mail && MailIdentity.supportsSignIn(home) {
                controller.add(observer,contentWorld:.defaultClient,name:"mailLoginInput")
                let capture = Self.script("mail-login-input")
                let script = "(\(capture))(\(Self.fields),s=>webkit.messageHandlers.mailLoginInput.postMessage(s))"
                controller.addUserScript(WKUserScript(source:script,injectionTime:.atDocumentStart,forMainFrameOnly:false,in:.defaultClient))
            }
        }
        if kind == .mail {
            controller.addUserScript(WKUserScript(source:Self.passkeys,injectionTime:.atDocumentStart,forMainFrameOnly:false))
        }
        preparedOutlookAdRules = false
        web = page
        page.navigationDelegate = self
        page.uiDelegate = self
        page.allowsBackForwardNavigationGestures = true
        page.autoresizingMask = [.width,.height]
        addSubview(page,positioned:.below,relativeTo:failureView)
        func observe<T>(_ key:KeyPath<WKWebView,T>,visibleOnly:Bool = false) {
            let isTitle = key == \WKWebView.title
            observations.append(page.observe(key) { [weak self] _,_ in
                MainActor.assumeIsolated {
                    guard let self, !visibleOnly || self.superview != nil else { return }
                    if isTitle, self.committedMailURL != nil { self.receivedMailTitle = true }
                    self.event?("state")
                }
            })
        }
        observe(\.url); observe(\.title)
        observe(\.estimatedProgress,visibleOnly:true)
        observe(\.canGoBack,visibleOnly:true); observe(\.canGoForward,visibleOnly:true)
    }
    func navigate(_ url:URL, entry:Bool = false) {
        guard !closed, webURL(url.absoluteString) != nil else { return }
        if pending != nil, requested == url { return }
        opening = nil
        requested = url
        clearFailure()
        if pending != nil { cancelPending() }
        firstNavigation = nil
        prepareWebKit()
        guard let web else { return }
        if web.url == nil && !web.isLoading {
            startEntry(url,in:web,entry:entry)
        } else {
            load(url,in:web,entry:entry)
        }
    }

    private func startEntry(_ url:URL,in web:WKWebView,entry:Bool,retried:Bool = false,reconnect:Reconnect? = nil) {
        // Coalesce open / immediate edit / close within one event turn. The
        // token also invalidates an outstanding parser callback on navigation.
        let token = UUID()
        pending = token
        let start = ProcessInfo.processInfo.systemUptime
        let load = { [weak self,weak web] in
            guard let self, let web, self.pending == token, self.web === web else { return }
            self.cancelPending()
            self.load(url,in:web,entry:entry,retried:retried,reconnect:reconnect,started:start)
        }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.pending == token else { return }
            // WKWebView.load can start a 10s speculative connection before
            // its main GET. On a slow proxy, submit a longer-lived link hint
            // first in the same session so WebKit can reuse its handshake.
            guard entry, !NetworkChanges.shared.offline,
                  let origin = BrowserPreconnect.origin(for:url) else { load(); return }
            if let hint = self.entryHint, hint.matches(origin:origin,store:self.store) {
                hint.whenSubmitted(load)
                return
            }
            guard self.useProxyStart, self.canRecover(url),
                  BrowserPreconnect.origin(for:self.home) == origin else { load(); return }
            let hint = BrowserPreconnect(origin:origin,store:self.store)
            self.entryHint = hint
            hint.whenSubmitted(load)
        }
    }

    private func canRecover(_ url:URL) -> Bool {
        kind != .preview && !edits.edited && !submittedForm &&
            ((url.query == nil && url.fragment == nil) ||
                (kind == .mail && (url == OutlookEntry.signIn || MailLocation.safe(url,for:home) != nil)))
    }

    private func load(_ url:URL,in web:WKWebView,entry:Bool,retried:Bool = false,reconnect:Reconnect? = nil,started:TimeInterval? = nil) {
        let start = firstNavigation?.start ?? started ?? ProcessInfo.processInfo.systemUptime
        guard let navigation = web.load(URLRequest(url:url)) else { return }
        if !hasContent && (url == home || (entry && kind == .mail &&
            BrowserPreconnect.origin(for:home) == BrowserPreconnect.origin(for:url))) {
            firstNavigation = (navigation,start)
        }
        guard entry, canRecover(url) else { return }

        // A silent TLS handshake can still be progressing. Give the original
        // GET a full minute, then show controls and use bounded backoff.
        let timer = Timer.scheduledTimer(withTimeInterval:responseTimeout,repeats:false) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self, let attempt = self.opening, attempt.timer === timer,
                      let web = self.web, web.isLoading else { return }
                self.recover(attempt,in:web,reason:.timedOut)
            }
        }
        reconnect?.lastAttempt = ProcessInfo.processInfo.systemUptime
        opening = Opening(navigation:navigation,url:url,retried:retried,timer:timer,reconnect:reconnect)
    }

    @discardableResult
    private func recover(_ attempt:Opening,in web:WKWebView,reason:URLError.Code) -> Bool {
        opening = nil
        guard !closed, !edits.edited, !submittedForm, focusedFrame == nil,
              requested == attempt.url else { return false }
        web.stopLoading()
        event?("retry")
        // Only a lost connection before headers merits an immediate retry.
        // DNS failures, refused connections and offline routes get backoff.
        if reason != .networkConnectionLost || attempt.retried || NetworkChanges.shared.offline {
            firstNavigation = nil
            let retry = attempt.reconnect ?? Reconnect(timedOut:reason == .timedOut)
            if reason == .timedOut && attempt.reconnect != nil { retry.delays.removeAll() }
            waiting = retry
            event?("fail")
        } else {
            startEntry(attempt.url,in:web,entry:true,retried:true)
        }
        return true
    }

    private func loaded() {
        if let preference { evaluate(preference) { _ in } }
        event?("finish")
    }
    func previousPage() { cancelReconnect(); cancelPending(); opening = nil; web?.goBack() }
    func nextPage() { cancelReconnect(); cancelPending(); opening = nil; web?.goForward() }
    func refreshPage() { cancelReconnect(); cancelPending(); opening = nil; web?.reload() }
    func stopPage() { cancelReconnect(); cancelPending(); opening = nil; web?.stopLoading() }
    func focusPage() {
        guard failureView == nil, let web else { return }
        window?.makeFirstResponder(web)
    }
    var canShow:Bool { window?.isVisible == true && window?.isMiniaturized == false && !isHiddenOrHasHiddenAncestor && !NSApp.isHidden }
    private var releasable:Bool {
        guard let web, !closed, superview == nil, !loading, !edits.edited, !submittedForm,
              web.cameraCaptureState == .none, web.microphoneCaptureState == .none else { return false }
        return web.url == nil || hasContent
    }
    func canReleaseWebKit() async -> Bool {
        guard releasable, let web else { return false }
        return await web.requestMediaPlaybackState() != .playing
    }
    func releaseIfSafe() -> Bool {
        // The user may have returned while WebKit checked playback.
        guard releasable, let web else { return false }
        if let url = web.url {
            guard webURL(url.absoluteString) != nil, let state = web.interactionState else { return false }
            sleeping = (url,state)
        }
        detachWebKit()
        return true
    }
    func restoreWebKit() -> Bool {
        guard let sleeping, !closed else { return false }
        self.sleeping = nil
        requested = sleeping.url
        prepareWebKit()
        web?.interactionState = sleeping.state
        if let item = web?.backForwardList.currentItem {
            web?.go(to:item)
        } else {
            navigate(sleeping.url)
        }
        return true
    }
    private func detachWebKit() {
        cancelReconnect()
        opening = nil
        cancelPending()
        firstNavigation = nil
        observations.removeAll()
        committedMailURL = nil
        focusedFrame = nil
        pendingQQMode = nil
        hasContent = false
        web?.navigationDelegate = nil
        web?.uiDelegate = nil
        web?.stopLoading()
        web?.removeFromSuperview()
        web = nil
    }
    func closePage() {
        closed = true
        standby = nil
        onLoginFocus = nil
        event = nil
        allow = nil
        openTab = nil
        sleeping = nil
        failureView?.removeFromSuperview()
        failureView = nil
        detachWebKit()
        removeFromSuperview()
    }
    private func evaluate(_ script:String,completion:@escaping(Any?)->Void) {
        if let web {
            web.evaluateJavaScript(script,in:nil,in:.defaultClient) { result in completion(try? result.get()) }
        } else { completion(nil) }
    }
    private func login(_ origins:[String],user:String = "",password:String = "",inspect:Bool,confirmedLogin:Bool = false,
                       reviewID:String = "",confirmedMismatch:Bool = false,completion:@escaping(Any?)->Void) {
        guard canShow, !closed, let url = address, let top = origins.first else { completion(nil); return }
        let child = focusedFrame
        guard child?.origin == origins.dropFirst().first else { completion(nil); return }
        let origin = child?.origin ?? top
        let arguments:[Any] = [origin,user,password,inspect,kind == .account,child == nil ? url.absoluteString : "",
                               child != nil,confirmedLogin,reviewID,confirmedMismatch]
        guard let data = try? JSONSerialization.data(withJSONObject:arguments) else { completion(nil); return }
        var script = Self.fields + "(..." + String(decoding:data,as:UTF8.self) + ")"
        #if TESTING
        // WebKit reports a transparent test window as a hidden document.
        if profileRun != nil, origin == testOrigin, !foregroundTest {
            script = script.replacingOccurrences(of:"document.visibilityState === 'hidden'",with:"false")
        }
        #endif
        if let child { child.execute(script,completion) }
        else { evaluate(script,completion:completion) }
    }
    func inspectLogin(_ origins:[String],result:@escaping(Int,NSRect,String?)->Void) {
        login(origins,inspect:true) { [weak self] value in
            let info = value as? [String:Any]
            let mailUser = info?["mailUser"] as? String
            guard let self, let a = (info?["bounds"] ?? value) as? [CGFloat], a.count == 6, a[5]>0 else { result(0,.zero,nil); return }
            if self.focusedFrame != nil {
                // An embedded login can use a separate sign-in frame.
                // Ask only for its location in the parent, never its contents.
                self.evaluate("""
                    (()=>{
                      let el=document.activeElement
                      while(el?.shadowRoot)el=el.shadowRoot.activeElement
                      if(el?.localName!=='iframe'||!el.getClientRects().length||
                         el.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false)return null
                      const r=el.getBoundingClientRect()
                      return [r.left+el.clientLeft,r.top+el.clientTop,el.clientWidth,innerWidth]
                    })()
                    """) { [weak self] value in
                    guard let self, let frame = value as? [CGFloat], frame.count == 4,
                          frame[2] > 0, frame[3] > 0 else { result(Int(a[0]),.zero,nil); return }
                    let scale = self.bounds.width/frame[3]
                    let inner = scale*frame[2]/a[5]
                    result(Int(a[0]),NSRect(x:frame[0]*scale+a[1]*inner,y:frame[1]*scale+a[2]*inner,
                                             width:a[3]*inner,height:a[4]*inner),mailUser)
                }
                return
            }
            let scale = self.bounds.width/a[5]
            result(Int(a[0]),NSRect(x:a[1]*scale,y:a[2]*scale,width:a[3]*scale,height:a[4]*scale),mailUser)
        }
    }
    func fill(user:String,password:String,origins:[String],confirmedLogin:Bool,reviewID:String,
              confirmedMismatch:Bool = false,result:@escaping(Int)->Void) {
        login(origins,user:user,password:password,inspect:false,confirmedLogin:confirmedLogin,
              reviewID:reviewID,confirmedMismatch:confirmedMismatch) { result($0 as? Int ?? 0) }
    }

    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void) {
        guard action.targetFrame?.isMainFrame != false else { decisionHandler(.allow); return }
        if let opening, action.request.url != opening.url || action.request.httpMethod != "GET" ||
            action.navigationType != .other || action.targetFrame == nil {
            self.opening = nil
        }
        guard let url = action.request.url, allow?(url,action.navigationType == .other && action.request.httpMethod == "GET") == true else {
            decisionHandler(.cancel); return
        }
        if action.navigationType == .linkActivated, action.request.httpMethod == "GET",
           action.modifierFlags.contains(.command), let openTab {
            decisionHandler(.cancel)
            openTab(url)
            return
        }
        if action.targetFrame != nil, action.request.httpMethod == "GET",
           action.navigationType == .linkActivated || action.navigationType == .backForward || action.navigationType == .reload {
            requested = url
        }
        if action.request.httpMethod != "GET" { submittedForm = true }
        guard !preparedOutlookAdRules, url.host == OutlookAdRules.host || home.host == OutlookAdRules.host else {
            decisionHandler(.allow); return
        }
        // Attach before Outlook starts loading resources for this document.
        Task { @MainActor in
            let rules = await OutlookAdRules.compiled.value
            guard web === webView else { decisionHandler(.cancel); return }
            if !preparedOutlookAdRules, let rules {
                let controller = webView.configuration.userContentController
                controller.add(rules)
                controller.addUserScript(OutlookAdRules.noticeScript)
            }
            preparedOutlookAdRules = true
            decisionHandler(.allow)
        }
    }
    func webView(_ webView:WKWebView,createWebViewWith configuration:WKWebViewConfiguration,for action:WKNavigationAction,windowFeatures:WKWindowFeatures)->WKWebView? {
        if action.targetFrame == nil, let url = action.request.url, webURL(url.absoluteString) != nil {
            if action.request.httpMethod == "GET", let openTab { openTab(url) }
            else { webView.load(action.request) }
        }
        return nil
    }
    // A response, redirect or authentication prompt ends the no-response
    // window. A slow body or a pending MFA challenge is never replayed.
    func webView(_ webView:WKWebView,decidePolicyFor response:WKNavigationResponse,decisionHandler:@escaping(WKNavigationResponsePolicy)->Void) {
        if response.isForMainFrame { opening = nil }
        decisionHandler(response.canShowMIMEType ? .allow : .cancel)
    }
    func webView(_ webView:WKWebView,didReceiveServerRedirectForProvisionalNavigation navigation:WKNavigation!) {
        if opening?.navigation === navigation { opening = nil }
    }
    func webView(_ webView:WKWebView,didReceive challenge:URLAuthenticationChallenge,completionHandler:@escaping(URLSession.AuthChallengeDisposition,URLCredential?)->Void) {
        if challenge.protectionSpace.authenticationMethod != NSURLAuthenticationMethodServerTrust { opening = nil }
        completionHandler(.performDefaultHandling,nil)
    }
    func webView(_ webView:WKWebView,didStartProvisionalNavigation navigation:WKNavigation!) {
        committedMailURL = nil
        if opening?.navigation !== navigation { opening = nil }
        cancelReconnect()
        focusedFrame = nil
        pendingQQMode = nil
        event?("start")
    }
    func webView(_ webView:WKWebView,didCommit navigation:WKNavigation!) {
        opening = nil
        if failedURL != nil { event?("reconnected") }
        if let sample = firstNavigation, sample.navigation === navigation {
            onFirstCommit?(ProcessInfo.processInfo.systemUptime - sample.start)
        }
        firstNavigation = nil
        edits.edited = false
        hasContent = true
        if kind == .mail {
            committedMailURL = webView.url
            receivedMailTitle = false
            event?("state")
        }
    }
    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) { loaded() }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
        if let attempt = opening {
            guard attempt.navigation === navigation else { return }
            opening = nil
            if let network = error as? URLError,
               [.networkConnectionLost,.timedOut,.cannotConnectToHost,.cannotFindHost,
                .notConnectedToInternet,.dnsLookupFailed].contains(network.code),
               recover(attempt,in:webView,reason:network.code) { return }
        }
        if (error as NSError).code != NSURLErrorCancelled { event?("fail") }
    }
    func webView(_ webView:WKWebView,didFail navigation:WKNavigation!,withError error:Error) {
        if (error as NSError).code != NSURLErrorCancelled { event?("fail") }
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView) {
        committedMailURL = nil
        cancelPending()
        cancelReconnect()
        opening = nil
        hasContent = false
        event?("crash")
    }
}
