import AppKit
import WebKit


@MainActor
final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    var window:WorkspaceWindow!
    var ui:Desktop!
    var importingProjects = Set<UUID>()
    #if TESTING
    lazy var materialClipboard = NSPasteboard.withUniqueName()
    var testMaterialSelection:[URL]?
    var testOpenPanel: ((NSOpenPanel) -> [URL]?)?
    var testSavePanel: ((NSSavePanel) -> URL?)?
    var testMaterialOp:(String,[URL])?
    var testMaterialMenu:((NSMenu)->Void)?
    var testOpenExternal:((URL)->Bool)?
    #else
    let materialClipboard = NSPasteboard.general
    #endif
    private(set) var vault = Vault()
    private let openQueue = DispatchQueue(label:"local.nook.open",qos:.userInitiated)
    private var opening: UUID?
    var profiles:[UUID:BrowserProfile] = [:]
    let siteConnections = SiteConnections()
    private let staticExit = StaticExitBridge()
    let memos = MemoController()
    private(set) var environments = BrowserEnvironments()

    private func profileFor(_ id:UUID,kind:PageKind,url:URL) -> BrowserProfile {
        if let profile = profiles[id] { return profile }
        if kind == .preview { return BrowserProfile(id:id,kind:kind) }
        let store = environments.store(for:id,kind:kind,home:url)
        let session = siteConnections.acquire(id:id,storeID:store)
        return BrowserProfile(id:id,kind:kind,store:session.store,hint:session.hint,standby:session.standby)
    }

    private func saveLibrary(_ value:String) throws {
        var next = environments
        let content = try next.reconcile(value,warm:siteConnections.pool.warm)
        // No changes to live pages, assignments or storage until the encrypted
        // library (including all new assignments) has been atomically saved.
        try vault.saveLibrary(content,importing:importingProjects)
        let previous = environments
        environments = next
        siteConnections.reconcile(next)
        for (id,entry) in previous.entries where next.entries[id] == nil {
            if current?.id == id { hideBrowser() }
            profiles.removeValue(forKey:id)?.close()
            next.erase(entry)
        }
    }
    var current:BrowserPage?
    var suggestions:LoginSuggestions?
    var suggestionGeneration = 0
    var waitingForField = false
    private var locations:[UUID:URL] = [:]
    private var recentMail:[String] {
        get { UserDefaults.standard.stringArray(forKey:"recentMail") ?? [] }
        set { UserDefaults.standard.set(newValue,forKey:"recentMail") }
    }
    private var lastAccount:String? {
        get { UserDefaults.standard.string(forKey:"lastAccount") }
        set { UserDefaults.standard.set(newValue,forKey:"lastAccount") }
    }
    // Only primary tabs survive a restart. False means the user chose details.
    private var openSites:[String:Bool] {
        get { UserDefaults.standard.dictionary(forKey:"openSites") as? [String:Bool] ?? [:] }
        set { UserDefaults.standard.set(newValue,forKey:"openSites") }
    }
    private func forgetSite(_ id:String) {
        openSites[id] = nil
    }
    private let memoryPressure = DispatchSource.makeMemoryPressureSource(eventMask:[.normal,.warning,.critical],queue:.main)
    private var pressure:DispatchSource.MemoryPressureEvent = .normal
    private var reclaiming = false

    func handleMemoryPressure(_ level:DispatchSource.MemoryPressureEvent) {
        let previous = pressure
        pressure = level
        if level != .normal { siteConnections.suspend(discardStandby:level == .critical) }
        else if previous != .normal { siteConnections.resume() }
        // At most one small batch per transition into critical pressure.
        guard level == .critical, previous != .critical, !reclaiming, !quitting else { return }
        reclaiming = true
        Task { @MainActor in
            defer { reclaiming = false }
            let candidates = profiles.values.flatMap(\.backgroundPages).sorted { $0.hiddenSince < $1.hiddenSince }
            var released = 0
            for page in candidates {
                guard pressure == .critical, !quitting, released < 2 else { break }
                guard await page.canSleep() else { continue }
                if pressure == .critical, !quitting, page.sleepIfIdle() { released += 1 }
            }
        }
    }
    // Do not let the UI create any browser (including preloads)
    // until AppKit and the foreground application agree on keyboard ownership.
    private var pendingLibrary: (content:String, reply:(Any?,String?)->Void)?
    private func deliverLibrary(_ content:String, reply:@escaping(Any?,String?)->Void) {
        #if TESTING
        if !foregroundTest { reply(content,nil); return }
        #endif
        cancelPendingLibrary()
        pendingLibrary = (content,reply)
        scheduleActivationCheck()
    }
    private func cancelPendingLibrary() {
        let pending = pendingLibrary
        pendingLibrary = nil
        pending?.reply(nil,"已取消加载资料")
    }
    private func openVault(reply:@escaping(Any?,String?)->Void) {
        // The first read can wait for a system authorization dialog. Keep
        // AppKit processing activation and key-window events while it is up.
        let request = UUID()
        opening = request
        let makeReader = vault.makeReader()
        openQueue.async {
            let reader = makeReader()
            let result = Result { try reader.read() ?? "" }
            DispatchQueue.main.async {
                guard self.opening == request, !self.quitting else {
                    reader.forget()
                    reply(nil,"已取消加载资料")
                    return
                }
                self.scheduleActivationCheck()
                switch result {
                case .success(let content):
                    Task { @MainActor in
                        defer { if self.opening == request { self.opening = nil } }
                        do {
                            var plan = BrowserEnvironments()
                            let prepared = try await plan.restore(content)
                            guard self.opening == request, !self.quitting else {
                                reader.forget()
                                reply(nil,"已取消加载资料")
                                return
                            }
                            if prepared != content { try reader.save(prepared) }
                            self.vault = reader
                            self.environments = plan
                            self.siteConnections.reconcile(plan)
                            self.locations = reader.readLocations()
                            self.deliverLibrary(prepared,reply:reply)
                        } catch { reader.forget(); reply(nil,error.localizedDescription) }
                    }
                case .failure(let error):
                    self.opening = nil
                    reply(nil,error.localizedDescription)
                }
            }
        }
    }
    private func saveMailLocations() {
        for (id,profile) in profiles where profile.kind == .mail {
            locations[id] = profile.savedLocation
        }
        do { try vault.saveLocations(locations) }
        catch { NSLog("Nook could not save mailbox positions") }
    }
    private var secretCopy:Int?
    private let updates = UpdateReminder()
    let start = Bundle.main.url(forResource:"index",withExtension:"html")!
    func applicationDidFinishLaunching(_ notification:Notification) {
        NetworkChanges.shared.start { [weak self] in
            self?.siteConnections.networkChanged()
            self?.current?.view.connectionChanged()
        }
        NSWorkspace.shared.notificationCenter.addObserver(self,selector:#selector(workspaceWoke),
            name:NSWorkspace.didWakeNotification,object:nil)
        siteConnections.pool.profiles = { [weak self] in self?.profiles ?? [:] }
        memoryPressure.setEventHandler { [weak self] in
            guard let self else { return }
            self.handleMemoryPressure(self.memoryPressure.data)
        }
        memoryPressure.activate()
        for key in ["locked","lockOnLaunch","idle"] {
            UserDefaults.standard.removeObject(forKey:key)
        }
        #if TESTING
        if !foregroundTest && !qqFocusTest { NSApp.setActivationPolicy(.accessory) }
        #else
        if NSApp.activationPolicy() != .regular { NSApp.setActivationPolicy(.regular) }
        #endif
        menu()
        let w = WorkspaceWindow(contentRect:NSRect(x:0,y:0,width:1290,height:836),styleMask:[.titled,.resizable,.closable,.miniaturizable,.fullSizeContentView],backing:.buffered,defer:false)
        window = w
        updates.window = w
        updates.canRestart = { [weak self] in self?.importingProjects.isEmpty == true }
        w.title = "WorkNook"
        w.appearance = NSAppearance(named:.aqua)
        w.titleVisibility = .hidden
        w.titlebarAppearsTransparent = true
        w.titlebarSeparatorStyle = .none
        w.isReleasedWhenClosed = false
        w.minSize = NSSize(width:940,height:620)
        w.backgroundColor = NSColor(srgbRed:0.91,green:0.94,blue:1,alpha:1)
        w.delegate = self
        w.center()
        #if TESTING
        if profileRun == nil { try! vault.verify() }
        #else
        w.setFrameAutosaveName("NookWorkspace")
        #endif
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(memos,forURLScheme:"nook-memo")
        config.userContentController.addScriptMessageHandler(self,contentWorld:.page,name:"desktop")
        let content = w.contentView!
        ui = Desktop(frame:content.bounds,configuration:config)
        staticExit.latencyReady = { [weak self] in self?.send("exitLatencyReady") }
        ui.autoresizingMask = [.width,.height]
        ui.underPageBackgroundColor = w.backgroundColor
        ui.navigationDelegate = self
        ui.uiDelegate = self
        ui.registerForDraggedTypes(ui.registeredDraggedTypes + MaterialDrop.types)
        ui.onMaterialDrag = { [weak self] state in
            guard let self else { return }
            self.send("materialDrag",["id":self.ui.materialProject,"state":state])
        }
        ui.onMaterialTreeDrag = { [weak self] data in self?.send("materialTreeDrag",data) }
        ui.onMaterialTreeDrop = { [weak self] project,source,drop,zone,after in
            Task { await self?.dropMaterialTree(project,source:source,drop:drop,zone:zone,after:after) }
        }
        #if TESTING
        if foregroundTest {
            observeWorkspaceActivation()
        } else {
            attachWorkspace()
            w.ignoresMouseEvents = true
            if qqFocusTest {
                w.alphaValue = 0.03
                w.makeKeyAndOrderFront(nil)
                NSApp.activate(ignoringOtherApps:true)
            } else if ProcessInfo.processInfo.environment["NOOK_PHASE"] == "public-menus" {
                w.alphaValue = 0.02
                w.level = .floating
                w.collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary]
                w.orderFrontRegardless()
            } else {
                w.alphaValue = 0
                w.orderBack(nil)
            }
        }
        #else
        observeWorkspaceActivation()
        #endif
        alignLights()
        ui.loadFileURL(start,allowingReadAccessTo:start.deletingLastPathComponent())
        Task { @MainActor in
            await staticExit.recoverSettings(window: w)
            #if !TESTING
            guard !quitting else { return }
            if ExitNetworkService.shouldUpgradeAfterLaunch {
                updates.start { [weak self] window in
                    guard let self else { return }
                    let status = try await self.staticExit.perform("installNetworkService", data: [:], window: window,
                                                                  automaticServiceUpgrade: true)
                    if (status as? [String: Bool])?["serviceInstalled"] == true {
                        self.send("exitNetworkServiceUpdated")
                    }
                }
            } else {
                updates.start()
            }
            #endif
        }
        NSEvent.addLocalMonitorForEvents(matching:[.leftMouseDown,.leftMouseDragged,.leftMouseUp,.rightMouseDown,.keyDown,.flagsChanged,.scrollWheel]) { [weak self] e in
            guard let self, e.window === self.window else { return e }
            if self.ui.materialDragSource.consumesRecoveryEvent(e) { return nil }
            if e.type == .keyDown || (e.type == .flagsChanged && !e.modifierFlags.intersection([.command,.control,.option,.shift]).isEmpty) {
                self.ui.materialDragSource.cancelWorkspaceGesture(in:self.ui)
            }
            if e.type == .leftMouseDown || e.type == .leftMouseDragged || e.type == .leftMouseUp {
                if self.ui.materialDragSource.track(e,in:self) { return nil }
                if e.type == .leftMouseDragged { return e }
            }
            if e.type == .rightMouseDown, self.current == nil, self.window.attachedSheet == nil,
               !self.ui.materialTree, self.ui.materialBatch.isEmpty, let target = self.ui.materialTarget {
                let point = self.ui.materialPoint(e)
                if target.contains(point) {
                    self.send("materialMenu",["id":self.ui.materialProject,"x":point.x,"y":point.y])
                    return nil
                }
            }
            if e.type == .leftMouseDown && !e.modifierFlags.contains(.command) {
                self.finishInputRequest(false)
                self.window.handleWorkspaceClick(at:e.locationInWindow)
                if self.pendingLibrary != nil || self.ui.superview == nil { self.scheduleActivationCheck() }
            } else if e.type == .keyDown && self.current == nil {
                self.finishInputRequest(false)
                // The edit menu can consume ⌘C/⌘V before WebKit dispatches a
                // keydown, even for a list that has no text selection.
                if self.ui.materialKeys, self.window.attachedSheet == nil,
                   e.modifierFlags.intersection([.command,.control,.option,.shift]) == .command,
                   let key = e.charactersIgnoringModifiers?.lowercased(),
                   key == "v" || key == "c" || (key == "a" && !self.ui.materialTree) {
                    self.send("materialShortcut",["id":self.ui.materialProject,"key":key])
                    return nil
                }
                // Match the Ctrl editing shortcuts used by the Windows workspace.
                if self.memoModuleActive, self.window.attachedSheet == nil,
                   e.modifierFlags.intersection([.command,.control,.option,.shift]) == .control,
                   let key = e.charactersIgnoringModifiers?.lowercased(),
                   let action = ["a":"selectAll:", "c":"copy:", "v":"paste:", "x":"cut:"][key] {
                    self.window.focusWorkspace()
                    if NSApp.sendAction(Selector(action),to:nil,from:nil) { return nil }
                }
                // Recover a lost responder before AppKit dispatches the original key.
                self.window.focusWorkspace()
            }
            if let box = self.current {
                let point = box.view.convert(e.locationInWindow,from:nil)
                let inPage = box.view.bounds.contains(point)
                let responder = self.window.firstResponder as? NSView
                let focused = responder?.isDescendant(of:box.view) == true
                // Keep a pending QQ login across app switching. Do not steal
                // focus from the workspace search or address editor.
                if (e.type == .leftMouseDown && !inPage) ||
                    (e.type == .keyDown && !focused && !e.modifierFlags.contains(.command) && e.keyCode != 48) {
                    box.view.preferQQPassword = false
                }
                if e.type == .leftMouseDown || e.type == .leftMouseUp,
                   let menu = self.suggestions, menu.bounds.contains(menu.convert(e.locationInWindow,from:nil)) {
                    // Keep the page's first responder while choosing a suggestion.
                    if e.type == .leftMouseDown { menu.mouseDown(with:e) }
                    else { menu.mouseUp(with:e) }
                    return nil
                }
                if e.type == .keyDown, focused, let menu = self.suggestions,
                   e.modifierFlags.intersection([.command,.control,.option,.shift]).isEmpty {
                    if e.keyCode == 53 { self.dismissSuggestions(); return nil }
                    if menu.handleKey(e.keyCode) { return nil }
                }
                // Focus can arrive between mouseDown and mouseUp. Keep its
                // retries alive for labels, animated dialogs and padded inputs.
                if e.type == .leftMouseUp && inPage && (self.waitingForField || self.suggestions != nil) {
                    return e
                }
                self.dismissSuggestions()
                if e.type == .leftMouseDown && inPage && !focused { box.view.focusPage() }
                if (e.type == .leftMouseUp && inPage) || (e.type == .keyDown && e.keyCode == 48 && focused) {
                    let generation = self.suggestionGeneration
                    let click = e.type == .leftMouseUp ? point : nil
                    DispatchQueue.main.asyncAfter(deadline:.now()+0.016) { [weak self,weak box] in
                        guard let self, let box, self.current === box, self.suggestionGeneration == generation else { return }
                        self.inspectField(click:click)
                    }
                }
            }
            // The browser and library now have independent toolbars. Only the
            // uninterrupted strip above both is safe to treat as a title bar.
            if e.type == .leftMouseDown, self.window.frame.height-e.locationInWindow.y < (9) {
                if e.clickCount == 2 { self.window.zoom(nil) } else { self.window.performDrag(with:e) }
                return nil
            }
            return e
        }
    }
    private func observeWorkspaceActivation() {
        NSWorkspace.shared.notificationCenter.addObserver(self,selector:#selector(frontmostAppChanged(_:)),
            name:NSWorkspace.didActivateApplicationNotification,object:nil)
    }
    // Attaching WKWebView while a system prompt owns the keyboard can
    // leave its document unfocused even after NSWindow becomes key.
    private func attachWorkspace() {
        guard ui.superview == nil else { return }
        let content = window.contentView!
        ui.frame = content.bounds
        content.addSubview(ui)
        window.workspace = ui
        window.initialFirstResponder = ui
    }
    func alignLights() {
        guard !window.styleMask.contains(.fullScreen), let bar = window.standardWindowButton(.closeButton)?.superview, let parent = bar.superview else { return }
        var f = parent.frame
        f.origin.y += f.height - 68
        f.size.height = 68
        parent.frame = f
        bar.frame.size.height = 68
        for (index,kind) in [NSWindow.ButtonType.closeButton,.miniaturizeButton,.zoomButton].enumerated() {
            if let btn = window.standardWindowButton(kind) {
                let edge = min(16,max(9,round(window.frame.width * 0.0095)))
                btn.setFrameOrigin(NSPoint(x:edge+16+CGFloat(index*21),y:round((68-btn.frame.height)/2)))
            }
        }
    }
    func windowDidResize(_ notification:Notification) { dismissSuggestions(); alignLights() }
    func windowDidBecomeKey(_ notification:Notification) {
        ui?.materialDragSource.checkButtonRelease()
        siteConnections.prepareStores()
        siteConnections.returned()
        if current == nil { window.focusWorkspace() }
        if let box = current, window.attachedSheet == nil {
            box.view.returnedToPage()
            box.view.showPendingQQLogin()
            if waitingForField { loginFocused(box) }
        }
        if ui?.superview == nil || pendingInput != nil || pendingLibrary != nil { scheduleActivationCheck() }
        updates.showPending()
    }
    func windowDidEndSheet(_ notification:Notification) {
        DispatchQueue.main.async { [weak self] in self?.updates.showPending() }
    }
    func windowDidResignKey(_ notification:Notification) {
        if let ui { ui.materialDragSource.cancelWorkspaceGesture(in:ui) }
        // WebKit keeps activeElement when switching to another application.
        // Recheck only a pending/open menu, never one dismissed by the user.
        let resume = (waitingForField || suggestions != nil) && window.attachedSheet == nil
        dismissSuggestions()
        waitingForField = resume
        scheduleActivationCheck()
    }
    func applicationDidBecomeActive(_ notification:Notification) {
        current?.view.returnedToPage()
        scheduleActivationCheck()
        updates.showPending()
    }
    @objc private func workspaceWoke() {
        guard !quitting else { return }
        siteConnections.afterSleep()
        // A wake notification alone never cancels an in-flight navigation.
        current?.view.returnedToPage()
    }
    @objc private func frontmostAppChanged(_ notification:Notification) {
        guard let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
              app.processIdentifier == ProcessInfo.processInfo.processIdentifier else { return }
        scheduleActivationCheck()
    }
    private var pendingInput: (id:UUID, reply:(Any?,String?)->Void)?
    private func finishInputRequest(_ ready:Bool) {
        guard let request = pendingInput else { return }
        pendingInput = nil
        request.reply(ready,nil)
    }
    private func requestInput(reply:@escaping(Any?,String?)->Void) {
        finishInputRequest(false)
        guard current == nil else { reply(false,nil); return }
        if window.restoreWorkspaceInput(documentLostFocus:true) {
            reply(true,nil)
            return
        }
        // Keep the field request until the activation notifications arrive.
        // The timeout only releases the WebKit reply if activation is denied.
        let id = UUID()
        pendingInput = (id,reply)
        scheduleActivationCheck()
        DispatchQueue.main.asyncAfter(deadline:.now()+1) { [weak self] in
            guard self?.pendingInput?.id == id else { return }
            self?.finishInputRequest(false)
        }
    }
    private var activationCheckPending = false
    private func scheduleActivationCheck() {
        guard !quitting, !activationCheckPending else { return }
        activationCheckPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.activationCheckPending = false
            guard !self.quitting, let window = self.window else { return }
            guard let ui = self.ui else { return }
            if ui.superview == nil {
                guard window.restoreWindowActivation(), NSApp.isActive, NSApp.keyWindow === window else { return }
                self.attachWorkspace()
                window.focusWorkspace()
            }
            if let pending = self.pendingLibrary {
                guard window.restoreWorkspaceInput(documentLostFocus:true),
                      window.isKeyWindow, NSApp.keyWindow === window, NSApp.isActive else { return }
                self.pendingLibrary = nil
                pending.reply(pending.content,nil)
                return
            }
            if self.pendingInput != nil {
                if self.current != nil { self.finishInputRequest(false) }
                else if window.restoreWorkspaceInput(documentLostFocus:true) { self.finishInputRequest(true) }
                return
            }
            // An authorization prompt can close while the first mailbox is
            // already visible. Restore the window without moving page focus.
            if window.restoreWindowActivation(), self.current == nil { window.focusWorkspace() }
        }
    }
    func windowDidExitFullScreen(_ notification:Notification) { alignLights() }
    // Closing the window should preserve the live pages, including sessions
    // scoped to the current browser lifetime. Explicit Quit still terminates.
    func applicationWillTerminate(_ notification:Notification) {
        staticExit.stop()
        updates.stop()
        NetworkChanges.shared.stop()
        BrowserData.cleanup()
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { false }
    private var memoModuleActive = false
    var canDragMemoAttachment:Bool {
        memoModuleActive && memos.loaded && !quitting && current == nil && window.attachedSheet == nil
    }
    func windowShouldClose(_ sender:NSWindow)->Bool {
        guard memoModuleActive, memos.loaded else { return true }
        finishMemoEditing { [weak sender] allowed in
            if allowed { sender?.close() }
        }
        return false
    }
    func windowWillClose(_ notification:Notification) {
        dismissSuggestions()
        finishInputRequest(false)
        clearCopy()
        send("conceal")
    }
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows visible:Bool)->Bool {
        scheduleActivationCheck()
        if visible && window.isKeyWindow { return true }
        if window.isMiniaturized { window.deminiaturize(nil) }
        #if TESTING
        window.orderBack(nil)
        #else
        window.makeKeyAndOrderFront(nil)
        #endif
        alignLights()
        return false
    }
    private var quitting = false
    private var finishingMemo = false
    private func finishMemoEditing(_ complete:@escaping (Bool)->Void) {
        guard !finishingMemo else { return }
        finishingMemo = true
        ui.callAsyncJavaScript("return await memoWorkspace?.finish() ?? true",arguments:[:],in:nil,in:.page) { [weak self] result in
            guard let self else { return }
            self.finishingMemo = false
            complete((try? result.get() as? Bool) == true)
        }
    }
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
        guard !quitting else { return .terminateNow }
        if memos.loaded {
            // Keep the normal event loop running. A nested AppKit termination
            // loop cannot service the WebKit reply and async index writer.
            finishMemoEditing { [weak self] saved in
                guard let self else { return }
                if saved {
                    self.prepareToQuit()
                    sender.terminate(nil)
                }
                else {
                    if !self.window.isVisible { self.window.makeKeyAndOrderFront(nil) }
                    if !self.memoModuleActive { self.send("note") }
                }
            }
            return .terminateCancel
        }
        prepareToQuit()
        return .terminateNow
    }
    private func prepareToQuit() {
        quitting = true
        memos.cleanOpenedAttachments()
        siteConnections.suspend()
        cancelPendingLibrary()
        finishInputRequest(false)
        opening = nil
        saveMailLocations()
        // Retain recently closed stores through application shutdown. Releasing
        // the last reference here can lose a just-completed sign-out on disk.
        siteConnections.persist()
        clearCopy()
        hideBrowser()
        for profile in profiles.values { profile.close() }
    }
    private func clearCopy() {
        if let secretCopy, NSPasteboard.general.changeCount == secretCopy {
            NSPasteboard.general.clearContents()
        }
        secretCopy = nil
    }
    func applicationDidResignActive(_ notification:Notification) { send("conceal") }
    func menu() {
        let main = NSMenu()
        let appMenu = NSMenu()
        main.addItem(withTitle:"",action:nil,keyEquivalent:"").submenu = appMenu
        appMenu.addItem(withTitle:"检查更新…",action:#selector(checkForUpdates),keyEquivalent:"").target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle:"隐藏 WorkNook",action:#selector(NSApplication.hide(_:)),keyEquivalent:"h")
        appMenu.addItem(withTitle:"退出 WorkNook",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let edit = NSMenu(title:"编辑")
        main.addItem(withTitle:"",action:nil,keyEquivalent:"").submenu = edit
        for (name,key,command) in [("撤销","z","memoUndo"),("重做","Z","memoRedo")] {
            let item = edit.addItem(withTitle:name,action:#selector(shortcut(_:)),keyEquivalent:key)
            item.target = self
            item.representedObject = command
        }
        for (name,action,key) in [("剪切","cut:","x"),("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.addItem(withTitle:name,action:Selector(action),keyEquivalent:key)
        }
        let workspace = NSMenu(title:"工作空间")
        main.addItem(withTitle:"",action:nil,keyEquivalent:"").submenu = workspace
        for (name,key,command) in [("搜索","k","search"),("上一项","[","previous"),("下一项","]","next"),("新建","n","new"),("编辑条目","e","edit"),("驾驶舱","0","dashboard"),("邮箱管理","1","mail"),("账号管理","2","account"),("项目管理","3","project"),("待办事项","4","todo"),("备忘录","6","note"),("静态出口","5","staticExit"),("设置",",","settings"),("编辑网页地址","l","editAddress"),("新建网页标签","t","newTab"),("关闭标签或窗口","w","close")] {
            let item = workspace.addItem(withTitle:name,action:#selector(shortcut(_:)),keyEquivalent:key)
            item.target = self
            item.representedObject = command
        }
        NSApp.mainMenu = main
    }
    @objc private func checkForUpdates() {
        guard !quitting else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        if !window.isVisible { window.makeKeyAndOrderFront(nil) }
        Task { await updates.checkManually() }
    }
    @objc func shortcut(_ item:NSMenuItem) {
        if let cmd = item.representedObject as? String {
            if cmd == "memoUndo" || cmd == "memoRedo" {
                if memoModuleActive && current == nil && window.attachedSheet == nil { send(cmd) }
                else { NSApp.sendAction(Selector(cmd == "memoUndo" ? "undo:" : "redo:"),to:nil,from:nil) }
            } else if cmd == "close" {
                if let current, current.kind != .preview { send("closeActiveTab") }
                else { window.performClose(nil) }
            }
            else {
                if cmd == "editAddress", current == nil || current?.kind == .preview { return }
                if cmd == "search" || cmd == "editAddress" { window.focusWorkspace() }
                send(cmd)
            }
        }
    }
    func send(_ command:String,_ data:[String:Any] = [:]) {
        ui?.callAsyncJavaScript("window.receive?.(cmd, data)",arguments:["cmd":command,"data":data],in:nil,in:.page,completionHandler:nil)
    }
    func hideBrowser() {
        dismissSuggestions()
        if let page = current {
            let view = page.view
            current = nil
            window.hidePage(view)
            page.hiddenSince = ProcessInfo.processInfo.systemUptime
            if page.kind == .preview {
                profiles.removeValue(forKey:page.id)?.close()
            }
        } else {
            window.focusWorkspace()
        }
    }
    private func observePage(_ box:BrowserPage, id:String) {
        if box.kind != .preview, box.tab == id.lowercased() {
            box.view.onFirstCommit = { [weak self, weak box] seconds in
                guard let self, let box, let entry = self.environments.entries[box.id] else { return }
                self.siteConnections.recordDelay(seconds,entry:entry)
            }
        }
        if box.kind == .account || box.kind == .mail {
            box.view.onLoginFocus = { [weak self, weak box] change in
                guard let self, let box, self.current === box else { return }
                switch change {
                case .ready:
                    if self.waitingForField && self.suggestions == nil { self.inspectField(automatic:true) }
                case .focus: self.loginFocused(box)
                case .blur: self.dismissSuggestions()
                }
            }
        }
        var lastAccount:String?
        var lastURL:URL?
        var lastTitle:String?
        var lastHost:String?
        if box.kind != .preview {
            box.view.openTab = { [weak self, weak box] url in
                guard let self, let box, self.current === box else { return }
                self.send("openLinkTab",["id":id,"tab":box.tab,"url":url.absoluteString])
            }
        }
        box.changed = { [weak self] box, error in
            guard let self, let profile = self.profiles[box.id], profile.contains(box) else { return }
            let display = box.blank ? nil : box.view.displayAddress
            let host = display?.host ?? ""
            if box.kind != .preview {
                let title = String((box.view.pageTitle ?? "").prefix(160))
                if title != lastTitle || host != lastHost {
                    lastHost = host
                    lastTitle = title
                    self.send("tabTitle",["id":id,"tab":box.tab,"title":title,"host":host,"blank":box.blank])
                }
            }
            let origin = box.loginOrigin
            if origin != nil {
                lastAccount = nil
                if box === self.current, box.view.mailDocumentReady { box.mailSignIn?.begin() }
            } else if !box.view.loading, let host = box.view.address?.host,
                      host != box.home.host && !(box.home.host == "mail.qq.com" && host == "wx.mail.qq.com") {
                box.mailSignIn?.cancel()
            }
            if box.kind == .mail, origin == nil, error.isEmpty,
               let title = box.view.mailIdentityTitle,
               let account = MailIdentity.account(home:box.home,url:box.view.address,title:title),
               account != lastAccount {
                lastAccount = account
                var identity:[String:Any] = ["id":id,"account":account]
                if profile.browser === box, box.mailSignIn?.finish(account:account) == true {
                    identity["tab"] = box.tab
                    identity["signedIn"] = true
                }
                self.send("mailIdentity",identity)
            }
            guard box === self.current else { return }
            if !error.isEmpty { self.dismissSuggestions() }
            if lastURL != box.view.address {
                // A client-side redirect can keep the input focused. Its old
                // popup is invalid, but the page won't dispatch focus again.
                let recheck = self.waitingForField || self.suggestions != nil
                lastURL = box.view.address
                self.dismissSuggestions()
                if recheck, box.loginTarget != nil { self.loginFocused(box) }
            }
            self.send("address",["id":id,"tab":box.tab,
                                 "url":box.kind == .preview ? "" : display?.absoluteString ?? "",
                                 "host":host,"blank":box.blank,
                                 "progress":box.view.progress,"error":error,"back":box.view.backAvailable,
                                 "forward":box.view.forwardAvailable,"https":box.view.address?.scheme == "https",
                                 "retryOutlook":box.canRetryOutlook,"loginOrigin":origin ?? ""])
        }
    }
    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void) {
        decisionHandler(action.request.url == start && action.targetFrame?.isMainFrame == true ? .allow:.cancel)
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard webView === ui, frame.isMainFrame, frame.request.url == start,
              !quitting, window.attachedSheet == nil else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.allowsMultipleSelection = !parameters.allowsDirectories && parameters.allowsMultipleSelection
        panel.prompt = "导入"
        #if TESTING
        if let testOpenPanel { completionHandler(testOpenPanel(panel)); return }
        #endif
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView) {
        cancelPendingLibrary()
        opening = nil
        hideBrowser()
        siteConnections.clear()
        // After a workspace-process crash, no UI remains to own the tab IDs.
        for (id,profile) in profiles {
            profile.close()
            profiles[id] = nil
        }
        ui.reload()
    }
    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) {
        // Load local HTML offscreen. Let AppKit finish the launch/authorization
        // handoff before assigning the first responder or restoring mail.
        if ui.superview == nil && !quitting {
            window.orderFront(nil)
            scheduleActivationCheck()
        }
        #if TESTING
        smoke()
        #endif
    }
    // The local UI owns the grid. Validate the page slot before placing a
    // native web surface above it, both on first display and during resize.
    private func positionBrowser(_ view:BrowserView, _ data:[String:Any]) -> Bool {
        guard let left = data["left"] as? CGFloat, let top = data["top"] as? CGFloat,
              let inset = data["inset"] as? CGFloat, let radius = data["radius"] as? CGFloat,
              left >= 300, left <= ui.bounds.width-360, (64...120).contains(top),
              (8...18).contains(inset), (12...32).contains(radius) else { return false }
        view.frame = NSRect(x:left,y:inset,width:ui.bounds.width-left-inset,height:ui.bounds.height-top-inset)
        view.wantsLayer = true
        view.layer?.maskedCorners = [.layerMinXMinYCorner,.layerMaxXMinYCorner,.layerMinXMaxYCorner,.layerMaxXMaxYCorner]
        view.layer?.cornerRadius = radius
        view.layer?.masksToBounds = true
        return true
    }
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage,replyHandler reply:@escaping(Any?,String?)->Void) {
        guard message.webView === ui, message.frameInfo.isMainFrame, message.frameInfo.request.url == start,
              let data = message.body as? [String:Any], let action = data["action"] as? String else { reply(nil,"无效请求"); return }
        guard !quitting else { reply(nil,"正在退出"); return }
        let value = data["value"] as? String ?? ""
        do {
            switch action {
            case "load":
                #if TESTING
                if foregroundTest { deliverLibrary(try foregroundFixture(),reply:reply); return }
                #endif
                if !vault.canSave {
                    openVault(reply:reply)
                    return
                }
                let content = try vault.read() ?? ""
                locations = vault.readLocations()
                deliverLibrary(content,reply:reply)
                return
            case "memoLoad","memoCloud","memoSave","memoImage","memoFile","memoSaveAttachment","memoOpenAttachment","memoRecognize","memoCopy","memoExport":
                guard vault.canSave else { throw VaultFailure.notReady }
                Task { @MainActor in
                    do {
                        let response = try await memos.handle(action,value:value,data:data,app:self)
                        reply(response,nil)
                    } catch { reply(nil,error.localizedDescription) }
                }
                return
            case "recentPages":
                reply(["lastMail":UserDefaults.standard.string(forKey:"lastMail") ?? "",
                       "lastAccount":lastAccount ?? "",
                       "mail":recentMail,"open":openSites] as [String:Any],nil)
                return
            case "appVersion":
                reply(Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String,nil)
                return
            case "staticExit":
                Task { @MainActor in
                    do {
                        let result = try await staticExit.perform(value,data:data,window:window)
                        if !quitting && (value == "connect" || value == "disconnect") {
                            siteConnections.networkChanged()
                        }
                        reply(result,nil)
                    } catch { reply(nil,error.localizedDescription) }
                }
                return
            case "selectMail":
                if UUID(uuidString:value) != nil && UserDefaults.standard.string(forKey:"lastMail") != value {
                    UserDefaults.standard.set(value,forKey:"lastMail")
                }
            case "showAccountDetails":
                guard UUID(uuidString:value) != nil else { break }
                if lastAccount != value { lastAccount = value }
                if current != nil {
                    hideBrowser()
                    window.restoreWorkspaceInput()
                }
            case "save":
                let removalIDs = data["removeProjects"] as? [String] ?? (data["removeProject"] as? String).map { [$0] } ?? []
                guard Set(removalIDs).count == removalIDs.count else { throw ProjectFiles.Failure.unavailable }
                var removed = try removalIDs.map { try vault.projectFiles($0) }
                for project in removed {
                    if importingProjects.contains(project.directory.key) { throw ProjectFiles.Failure.copying }
                    try project.validateRemoval(from:value)
                }
                removed += try vault.removingTodoFiles(data["removeTodos"] as? [String] ?? [],from:value,importing:importingProjects)
                try saveLibrary(value)
                var remaining:[String] = []
                for project in removed {
                    do { try project.trashFolder() }
                    catch { remaining.append(project.folder.path) }
                }
                if !remaining.isEmpty {
                    send("materialError",["message":"条目已移除，部分资料文件夹未能移到废纸篓，仍保留在 " + remaining.joined(separator:"、")])
                }
            case "materialTarget":
                if let rect = data["rect"] as? [CGFloat], rect.count == 4, current == nil {
                    ui.materialTarget = NSRect(x:rect[0],y:rect[1],width:rect[2],height:rect[3])
                } else { ui.materialTarget = nil }
                ui.materialProject = ui.materialTarget == nil ? "" : value
                ui.materialBatch = ui.materialTarget == nil ? "" : data["batch"] as? String ?? ""
                ui.materialKeys = ui.materialTarget != nil && data["keys"] as? Bool == true
                ui.materialTree = ui.materialTarget != nil && data["tree"] as? Bool == true
                ui.materialTreeWriting = ui.materialTree && data["treeWriting"] as? Bool == true
                ui.materialTreeZones = ui.materialTree ? (data["zones"] as? [[String:Any]] ?? []).compactMap(MaterialTreeDropZone.init) : []
            case "materials":
                Task { @MainActor in
                    do { reply(try await materialAction(value,data),nil) }
                    catch { reply(nil,error.localizedDescription) }
                }
                return
            case "renderAuthenticatorQR":
                Task { @MainActor in
                    let png = await Task.detached(priority:.userInitiated) { AuthenticatorQR.render(value) }.value
                    reply(png,png == nil ? "无法生成二维码，请使用设置密钥。" : nil)
                }
                return
            case "authenticatorQR":
                let source = data["source"] as? String ?? ""
                Task { @MainActor in
                    await AuthenticatorQR.read(source,value:value,window:self.window,reply:reply)
                }
                return
            case "fillLogin":
                guard let box = current, box.id == UUID(uuidString:value), !box.view.isHidden,
                      data["tab"] as? String == box.tab, let origin = box.loginOrigin,
                      let target = box.loginTarget, origin == data["origin"] as? String else { reply(nil,"请先打开对应的登录页"); return }
                let user:String, password:String
                if box.kind == .account {
                    guard let record = try vault.accountCredentials(id:value,home:box.home) else {
                        reply(nil,"此账号暂不可填充"); return
                    }
                    (user,password) = record
                } else {
                    guard box.kind == .mail, let name = data["user"] as? String, !name.isEmpty, name.count <= 240,
                          let secret = data["password"] as? String, secret.count <= 2048 else {
                        reply(nil,"请检查邮箱和密码"); return
                    }
                    (user,password) = (name,secret)
                }
                fillLogin(box,target:target,user:user,password:password) { mask in
                    reply(mask,nil)
                }
                return
            case "checkForUpdates":
                Task {
                    await updates.checkManually()
                    reply(true,nil)
                }
                return
            case "copy":
                let clipboard = NSPasteboard.general
                clipboard.clearContents()
                clipboard.setString(value,forType:.string)
                if data["secret"] as? Bool == true {
                    let count = clipboard.changeCount
                    secretCopy = count
                    let expiry = (data["expires"] as? Double).map { $0/1000-Date().timeIntervalSince1970 }
                    DispatchQueue.main.asyncAfter(deadline:.now()+max(0,min(30,expiry ?? 30))) { [weak self] in
                        if self?.secretCopy == count { self?.clearCopy() }
                    }
                }
            case "external":
                guard let url = webURL(value) else { reply(nil,"无法打开此网址"); return }
                let login = url == OutlookEntry.inbox && current?.canRetryOutlook == true
                let destination = login ? OutlookEntry.signIn : url
                #if TESTING
                if let testOpenExternal {
                    let opened = testOpenExternal(destination)
                    reply(opened ? true : nil,opened ? nil : "无法打开此网址")
                    return
                }
                #endif
                guard NSWorkspace.shared.open(destination) else { reply(nil,"无法打开此网址"); return }
            case "enterModule":
                memoModuleActive = value == "note"
                if let kind = PageKind(rawValue:value), kind.supportsEmbeddedTabs { siteConnections.returned(to:kind) }
            case "anticipate":
                guard let id = UUID(uuidString:value), profiles[id] == nil,
                      let entry = environments.entries[id] else { break }
                siteConnections.prioritize(entry)
            case "preconnect":
                guard let ids = data["ids"] as? [String] else { break }
                var seen = Set<UUID>()
                siteConnections.schedule(ids.compactMap { raw in
                    guard let id = UUID(uuidString:raw), seen.insert(id).inserted, profiles[id] == nil,
                          let entry = environments.entries[id] else { return nil }
                    return entry
                })
            case "warmPage":
                guard let kind = PageKind(rawValue:data["kind"] as? String ?? ""), kind.supportsEmbeddedTabs,
                      let id = UUID(uuidString:value), (environments.entries[id]?.kind ?? kind) == kind,
                      let url = webURL(data["url"] as? String ?? "") else {
                    reply(nil,"无效的网页入口"); return
                }
                guard pressure == .normal else { reply("stop",nil); return }
                guard profiles[id] == nil else { break }
                // Start each navigation immediately, even while others await a response.
                guard openSites[value] != nil else { break }
                let profile = profileFor(id,kind:kind,url:url)
                profiles[id] = profile
                let box = profile.open(url,remember:kind == .mail,tab:value.lowercased())
                box.view.frame = current?.view.frame ?? NSRect(x:0,y:0,width:ui.bounds.width*0.56,height:ui.bounds.height-92)
                observePage(box,id:value)
                box.resume(location:kind == .mail ? locations[id] : nil)
            case "layoutBrowser":
                if let active = current, active.id == UUID(uuidString:value) {
                    dismissSuggestions()
                    _ = positionBrowser(active.view,data)
                }
            case "browse":
                guard let kind = PageKind(rawValue:data["kind"] as? String ?? ""), kind.supportsEmbeddedTabs,
                      let id = UUID(uuidString:value), (environments.entries[id]?.kind ?? kind) == kind,
                      let url = webURL(data["url"] as? String ?? "") else { reply(nil,"此条目无法在内置浏览器中打开"); return }
                let profile = profileFor(id,kind:kind,url:url)
                guard profile.kind == kind else { reply(nil,"条目类型不匹配"); return }
                let tab = data["tab"] as? String ?? ""
                guard UUID(uuidString:tab) != nil else {
                    reply(nil,"请重新选择条目")
                    return
                }
                let destination = (data["destination"] as? String).flatMap(webURL)
                let blank = data["blank"] as? Bool == true
                if data["destination"] != nil && (destination == nil || blank) {
                    reply(nil,"请检查网址"); return
                }
                let box = profile.open(url,remember:kind == .mail,tab:tab)
                guard positionBrowser(box.view,data) else { reply(nil,"请重新选择条目"); return }
                box.view.preferQQPassword = data["preferQQPassword"] as? Bool == true
                if current === box {
                    box.update()
                    reply(true,nil)
                    return
                }
                let primary = tab == value.lowercased()
                if primary, environments.entries[id] != nil {
                    siteConnections.recordVisit(id)
                }
                UserDefaults.standard.set(value,forKey:"lastMail")
                if recentMail.first != value {
                    recentMail = [value] + recentMail.filter { $0 != value }.prefix(10)
                }
                if primary || openSites[value] != nil { openSites[value] = true }
                finishInputRequest(false)
                hideBrowser()
                profiles[id] = profile
                current = box
                let view = box.view
                view.autoresizingMask = [.width,.height]
                if view.superview == nil { window.contentView?.addSubview(view) }
                view.isHidden = false
                observePage(box,id:value)
                let restoring = box.loginTarget != nil
                box.resume(newMailbox:data["newMailbox"] as? Bool == true,location:primary ? locations[id] : nil,destination:destination,blank:blank)
                view.returnedToPage()
                if restoring { loginFocused(box) }
            case "navigate":
                guard let box = current, box.kind != .preview, box.id == UUID(uuidString:value),
                      box.tab == data["tab"] as? String, let url = (data["url"] as? String).flatMap(webURL)
                else { reply(nil,"请检查网址"); return }
                box.navigate(url)
            case "closeTab":
                guard let id = UUID(uuidString:value), profiles[id]?.kind != .preview,
                      let tab = data["tab"] as? String, UUID(uuidString:tab) != nil else { reply(nil,"找不到标签页"); return }
                // A restored tab may be closed before its turn in the preload queue.
                if tab == value.lowercased() { forgetSite(value); siteConnections.remove(id) }
                guard let profile = profiles[id] else { break }
                if current?.id == id && current?.tab == tab { hideBrowser() }
                let mailLocation = profile.kind == .mail ? profile.savedLocation : nil
                profile.closeTab(tab)
                if profile.isEmpty {
                    profiles[id] = nil
                    siteConnections.prepareStores()
                    if profile.kind == .mail { locations[id] = mailLocation }
                }
            case "retryOutlook":
                if let id = UUID(uuidString:value), let current, current === profiles[id]?.browser {
                    current.retryOutlook()
                }
            case "home":
                if let current, current.id == UUID(uuidString:value) { current.navigate(current.home) }
            case "back": current?.view.previousPage()
            case "forward": current?.view.nextPage()
            case "refresh": current?.refresh()
            case "hide":
                if data["details"] as? Bool == true, current?.kind == .mail,
                   current?.id == UUID(uuidString:value), openSites[value] == true {
                    openSites[value] = false
                }
                hideBrowser()
                window.restoreWorkspaceInput()
            case "restoreInput":
                requestInput(reply:reply)
                return
            case "remove":
                if let id = UUID(uuidString:value) {
                    if let current, current === profiles[id]?.browser { hideBrowser() }
                    siteConnections.remove(id)
                    profiles.removeValue(forKey:id)?.close()
                    UserDefaults.standard.removeObject(forKey:"browserMode."+id.uuidString)
                    recentMail.removeAll { $0 == value }
                    if lastAccount == value { lastAccount = nil }
                    forgetSite(value)
                    BrowserData.retire(id)
                    locations[id] = nil
                    try? vault.saveLocations(locations)
                    // WebKit cleanup follows the successful save, using the
                    // old entry's store and the new list of remaining owners.
                }
            default: reply(nil,"未知操作"); return
            }
            reply(true,nil)
        } catch { reply(nil,error.localizedDescription) }
    }
}

if CommandLine.arguments.dropFirst().first == UpdateInstall.helperArgument {
    UpdateInstall.runHelper(Array(CommandLine.arguments.dropFirst()))
}

MainActor.assumeIsolated {
    let application = NSApplication.shared
    BrowserData.cleanup()
    let delegate = App()
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}
