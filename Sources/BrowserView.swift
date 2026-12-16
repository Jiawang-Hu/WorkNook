import WebKit

enum PageKind:String { case mail, account, project, preview }

// One signal per edited frame. Never collect field values or draft text.
private final class PageEdits:NSObject,WKScriptMessageHandler {
    var edited = false
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage) {
        edited = true
    }
}

// Only the isolated login script can report focus. No credentials or field
// values travel through this handler, and it has no workspace commands.
private final class LoginFrameFocus:NSObject,WKScriptMessageHandler {
    weak var owner:BrowserView?
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage) {
        guard let owner, let origin = message.body as? String else { return }
        let frame = message.frameInfo
        owner.loginFocus(origin) { [weak page = message.webView] script,done in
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
    private let edits = PageEdits()
    private var submittedForm = false
    private var sleeping:(url:URL,state:Any)?
    var sleepingURL:URL? { sleeping?.url }
    private var observations:[NSKeyValueObservation] = []
    typealias FrameExecutor = (String,@escaping(Any?)->Void)->Void
    var focusedFrame:(origin:String,execute:FrameExecutor)?
    enum FocusChange { case focus, blur, ready }
    var onLoginFocus:((FocusChange)->Void)?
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
    private var requested:URL?
    private var status:BrowserStatus?
    private(set) var failedURL:URL?
    private var hasContent = false
    private var closed = false
    var address:URL? { web?.url }
    // A pending URL is for the address bar only, never for login authorization.
    var displayAddress:URL? { failedURL ?? address ?? requested }
    var pageTitle:String? { web?.title }
    var loading:Bool { web?.isLoading ?? false }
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
    init(id:UUID,kind:PageKind,home:URL) {
        self.home = home
        self.id = id
        self.kind = kind
        super.init(frame:NSRect(x:0,y:0,width:832,height:718))
        wantsLayer = true
        layer?.backgroundColor = NSColor.white.cgColor
    }
    required init?(coder:NSCoder) { fatalError() }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if loading { showOpening() }
    }
    private func showOpening() {
        guard window != nil, !hasContent, status == nil else { return }
        let opening = BrowserStatus(bounds:bounds)
        status = opening
        addSubview(opening)
    }
    private func revealContent() {
        guard !hasContent, failedURL == nil else { return }
        hasContent = true
        status?.removeFromSuperview()
        status = nil
    }
    func showFailure(_ message:String, fallback:URL, retry:@escaping()->Void) {
        let url = requested ?? fallback
        failedURL = url
        hasContent = false
        status?.removeFromSuperview()
        let error = BrowserStatus(bounds:bounds)
        error.showFailure(message,url:url,retry:retry)
        status = error
        addSubview(error)
        if let window, let responder = window.firstResponder as? NSView, responder.isDescendant(of:self) {
            window.makeFirstResponder(nil)
        }
    }
    func clearFailure() {
        guard failedURL != nil else { return }
        failedURL = nil
        status?.removeFromSuperview()
        status = nil
        showOpening()
    }
    func prepareWebKit() {
        guard !closed, web == nil else { return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = kind == .preview ? .nonPersistent() : WKWebsiteDataStore(forIdentifier:id)
        #if TESTING
        if ["public-menus","qq-menu"].contains(ProcessInfo.processInfo.environment["NOOK_PHASE"] ?? "") { config.websiteDataStore = .nonPersistent() }
        #endif
        if kind != .preview {
            let controller = config.userContentController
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
            let controller = config.userContentController
            controller.add(observer,contentWorld:.defaultClient,name:"loginFocus")
            let report = "(s=>webkit.messageHandlers.loginFocus.postMessage(s))"
            if kind == .mail && home.host == "mail.qq.com" {
                let mode = Self.script("qq-mail") + report
                controller.addUserScript(WKUserScript(source:mode,injectionTime:.atDocumentStart,forMainFrameOnly:false,in:.defaultClient))
            }
            let focus = Self.focusScript + report
            controller.addUserScript(WKUserScript(source:focus,injectionTime:.atDocumentStart,forMainFrameOnly:false,in:.defaultClient))
        }
        if kind == .mail {
            config.userContentController.addUserScript(WKUserScript(source:Self.passkeys,injectionTime:.atDocumentStart,forMainFrameOnly:false))
        }
        let page = WKWebView(frame:bounds,configuration:config)
        web = page
        page.navigationDelegate = self
        page.uiDelegate = self
        page.allowsBackForwardNavigationGestures = true
        page.autoresizingMask = [.width,.height]
        addSubview(page,positioned:.below,relativeTo:status)
        func observe<T>(_ key:KeyPath<WKWebView,T>) {
            observations.append(page.observe(key) { [weak self] _,_ in
                MainActor.assumeIsolated { self?.event?("state") }
            })
        }
        observe(\.url); observe(\.title); observe(\.estimatedProgress); observe(\.canGoBack); observe(\.canGoForward)
    }
    func navigate(_ url:URL) {
        guard !closed, secureURL(url.absoluteString) != nil else { return }
        requested = url
        clearFailure()
        showOpening()
        // Allocate the web process only on the first navigation.
        prepareWebKit()
        web?.load(URLRequest(url:url))
    }
    private func loaded() {
        revealContent()
        if let preference { evaluate(preference) { _ in } }
        event?("finish")
    }
    func previousPage() { web?.goBack() }
    func nextPage() { web?.goForward() }
    func refreshPage() { web?.reload() }
    func stopPage() { web?.stopLoading() }
    func focusPage() {
        guard status == nil, let web else { return }
        window?.makeFirstResponder(web)
    }
    var canShow:Bool { window?.isVisible == true && window?.isMiniaturized == false && !isHiddenOrHasHiddenAncestor && !NSApp.isHidden }
    private var releasable:Bool {
        guard let web, !closed, superview == nil, !web.isLoading, !edits.edited, !submittedForm,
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
            guard secureURL(url.absoluteString) != nil, let state = web.interactionState else { return false }
            sleeping = (url,state)
        }
        detachWebKit()
        return true
    }
    func restoreWebKit() -> Bool {
        guard let sleeping, !closed else { return false }
        self.sleeping = nil
        requested = sleeping.url
        showOpening()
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
        observations.removeAll()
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
        onLoginFocus = nil
        event = nil
        allow = nil
        openTab = nil
        sleeping = nil
        status?.removeFromSuperview()
        status = nil
        detachWebKit()
        removeFromSuperview()
    }
    private func evaluate(_ script:String,completion:@escaping(Any?)->Void) {
        if let web {
            web.evaluateJavaScript(script,in:nil,in:.defaultClient) { result in completion(try? result.get()) }
        } else { completion(nil) }
    }
    private func login(_ origins:[String],user:String = "",password:String = "",inspect:Bool,confirmedLogin:Bool = false,completion:@escaping(Any?)->Void) {
        guard canShow, !closed, let url = address, let top = origins.first else { completion(nil); return }
        let child = focusedFrame
        guard child?.origin == origins.dropFirst().first else { completion(nil); return }
        let origin = child?.origin ?? top
        let arguments:[Any] = [origin,user,password,inspect,kind == .account,child == nil ? url.absoluteString : "",child != nil,confirmedLogin]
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
    func inspectLogin(_ origins:[String],result:@escaping(Int,NSRect)->Void) {
        login(origins,inspect:true) { [weak self] value in
            guard let self, let a = value as? [CGFloat], a.count == 6, a[5]>0 else { result(0,.zero); return }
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
                          frame[2] > 0, frame[3] > 0 else { result(Int(a[0]),.zero); return }
                    let scale = self.bounds.width/frame[3]
                    let inner = scale*frame[2]/a[5]
                    result(Int(a[0]),NSRect(x:frame[0]*scale+a[1]*inner,y:frame[1]*scale+a[2]*inner,
                                             width:a[3]*inner,height:a[4]*inner))
                }
                return
            }
            let scale = self.bounds.width/a[5]
            result(Int(a[0]),NSRect(x:a[1]*scale,y:a[2]*scale,width:a[3]*scale,height:a[4]*scale))
        }
    }
    func fill(user:String,password:String,origins:[String],confirmedLogin:Bool = false,result:@escaping(Int)->Void) {
        login(origins,user:user,password:password,inspect:false,confirmedLogin:confirmedLogin) { result($0 as? Int ?? 0) }
    }

    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void) {
        guard action.targetFrame?.isMainFrame != false else { decisionHandler(.allow); return }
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
        decisionHandler(.allow)
    }
    func webView(_ webView:WKWebView,createWebViewWith configuration:WKWebViewConfiguration,for action:WKNavigationAction,windowFeatures:WKWindowFeatures)->WKWebView? {
        if action.targetFrame == nil, let url = action.request.url, secureURL(url.absoluteString) != nil {
            if action.request.httpMethod == "GET", let openTab { openTab(url) }
            else { webView.load(action.request) }
        }
        return nil
    }
    func webView(_ webView:WKWebView,didStartProvisionalNavigation navigation:WKNavigation!) { focusedFrame = nil; pendingQQMode = nil; event?("start") }
    func webView(_ webView:WKWebView,didCommit navigation:WKNavigation!) {
        edits.edited = false
        // Let readable content through while slow subresources are still loading.
        guard let opening = status, failedURL == nil else { return }
        webView.callAsyncJavaScript("""
            await new Promise(resolve => {
                function check() {
                    if (document.readyState !== 'loading' || document.body?.firstChild) resolve()
                    else requestAnimationFrame(check)
                }
                requestAnimationFrame(check)
            })
            """,arguments:[:],in:nil,in:.defaultClient) { [weak self,weak opening] result in
            guard let self, let opening, self.status === opening, case .success = result else { return }
            self.revealContent()
        }
    }
    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) { loaded() }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
        if (error as NSError).code != NSURLErrorCancelled { event?("fail") }
    }
    func webView(_ webView:WKWebView,didFail navigation:WKNavigation!,withError error:Error) {
        if (error as NSError).code != NSURLErrorCancelled { event?("fail") }
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView) {
        hasContent = false
        event?("crash")
    }
}
