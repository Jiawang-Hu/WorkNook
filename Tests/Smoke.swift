import AppKit
import WebKit
import CoreImage
let profileRun = ProcessInfo.processInfo.environment["NOOK_PROFILE_RUN"].flatMap(UUID.init(uuidString:))
let qqFocusTest = profileRun != nil && ["qq-form","qq-menu"].contains(ProcessInfo.processInfo.environment["NOOK_PHASE"] ?? "")
let foregroundTest = profileRun != nil && ProcessInfo.processInfo.environment["NOOK_PHASE"] == "focus"
let mailSyncTest = profileRun != nil && ProcessInfo.processInfo.environment["NOOK_PHASE"] == "mail-sync"
let testOrigin = "http://127.0.0.1:" + (ProcessInfo.processInfo.environment["NOOK_TEST_PORT"] ?? "")

extension App {
    private func testAuthenticatorImage() -> String {
        let filter = CIFilter(name:"CIQRCodeGenerator")!
        let uri = "otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP&digits=8&algorithm=SHA256&period=60"
        filter.setValue(Data(uri.utf8),forKey:"inputMessage")
        let image = filter.outputImage!.transformed(by:CGAffineTransform(scaleX:8,y:8))
        return CIContext().pngRepresentation(of:image,format:.RGBA8,colorSpace:CGColorSpaceCreateDeviceRGB())!.base64EncodedString()
    }

    func smoke() {
        Task { @MainActor in
            do {
                try await Task.sleep(for:.milliseconds(600))
                if qqFocusTest {
                    for _ in 0..<50 {
                        if window.isKeyWindow && NSApp.isActive { break }
                        try await Task.sleep(for:.milliseconds(50))
                    }
                    guard window.isKeyWindow && NSApp.isActive else {
                        print("QQ test requires a foreground window")
                        throw VaultFailure.invalid
                    }
                }
                if foregroundTest {
                    try await checkForegroundInput()
                    NSApp.terminate(nil)
                    return
                }
                checkOutlookRouting()
                checkLocations()
                checkMailIdentity()
                if ProcessInfo.processInfo.environment["NOOK_MAIL_TIMING"] == "1" {
                    try await mailTiming()
                    await finishTests()
                    return
                }
                if profileRun != nil {
                    if ProcessInfo.processInfo.environment["NOOK_PHASE"] == "cleanup" {
                        let data = try vault.read() ?? "{}"
                        if let object = try JSONSerialization.jsonObject(with:Data(data.utf8)) as? [String:Any],
                           let items = object["items"] as? [[String:Any]] {
                            for item in items where item["type"] as? String == "mail" {
                                if let value = item["id"] as? String, let id = UUID(uuidString:value) {
                                    profiles[id] = profiles[id] ?? BrowserProfile(id:id)
                                }
                            }
                        }
                        await finishTests()
                        return
                    }
                    if try await testRestart() {
                        NSApp.terminate(nil)
                        return
                    }
                    await finishTests()
                    return
                }
                let file = Bundle.main.url(forResource:"test",withExtension:"js")!
                let code = try String(contentsOf:file,encoding:.utf8)
                var firstView: ObjectIdentifier?
                for stage in ["start","compact","browse","narrow","expanded","create","switch","return","mailEdit","account","project","tests","google","labels","legacy"] {
                    if stage == "compact" || stage == "narrow" { window.setContentSize(NSSize(width:940,height:620)) }
                    if stage == "browse" || stage == "create" { window.setContentSize(NSSize(width:1290,height:836)); window.center() }
                    try await Task.sleep(for:.milliseconds(150))
                    let result: Any? = try await withCheckedThrowingContinuation { continuation in
                        var args = ["stage":stage]
                        if stage == "account" { args["otpImage"] = testAuthenticatorImage() }
                        ui.callAsyncJavaScript(code,arguments:args,in:nil,in:.page) { continuation.resume(with:$0) }
                    }
                    print(stage,result ?? "nil")
                    if stage == "start" || stage == "legacy" {
                        guard let menu = NSApp.mainMenu?.items.compactMap({ $0.submenu }).first(where:{ $0.title == "工作空间" }) else {
                            throw VaultFailure.invalid
                        }
                        precondition(!menu.items.contains { $0.title == "锁定" })
                        precondition(menu.item(withTitle:"设置")?.isHidden == false)
                        precondition(menu.item(withTitle:"设置")?.keyEquivalent == ",")
                    }
                    if stage == "legacy" { precondition(profiles.count == 2) }
                    if ["narrow","expanded","return"].contains(stage) { precondition(current.map { ObjectIdentifier($0.view) } == firstView) }
                    if ["browse","switch","google"].contains(stage) {
                        if stage == "browse" { firstView=current.map { ObjectIdentifier($0.view) } }
                        guard let box = current, box.view.superview != nil else { throw VaultFailure.invalid }
                        let identities = profiles.values.compactMap { $0.browser?.id }
                        precondition(Set(identities).count == ["browse":1, "switch":2, "google":3][stage])
                        for _ in 0..<(stage == "google" ? 100 : 30) {
                            if box.view.address != nil && !box.view.loading { break }
                            try await Task.sleep(for:.milliseconds(200))
                        }
                        print("Web view:", box.view.address?.host ?? "-",box.view.pageTitle ?? "-",box.view.progress)
                    }
                    try await Task.sleep(for:.milliseconds(250))
                    let cfg = WKSnapshotConfiguration()
                    cfg.snapshotWidth = NSNumber(value:ui.frame.width / (window.screen?.backingScaleFactor ?? 1))
                    let image = try await ui.takeSnapshot(configuration:cfg)
                    if let view = current?.view {
                        // Compare the actual native surface with WebKit's measured slot
                        // after both live resize and sidebar toggles.
                        let js = "const r=$('.webPage').getBoundingClientRect();return [r.x,r.y,r.width,r.height]"
                        let result:Any? = try await withCheckedThrowingContinuation { continuation in
                            ui.callAsyncJavaScript(js,arguments:[:],in:nil,in:.page) { continuation.resume(with:$0) }
                        }
                        guard let slot = result as? [CGFloat], slot.count == 4 else { throw VaultFailure.invalid }
                        precondition(abs(view.frame.minX-slot[0]) <= 1 && abs(ui.bounds.height-view.frame.maxY-slot[1]) <= 1)
                        precondition(abs(view.frame.width-slot[2]) <= 1 && abs(view.frame.height-slot[3]) <= 1)
                        precondition(view.frame.minY > 0 && view.frame.maxX < ui.bounds.width)
                        precondition(view.layer?.masksToBounds == true && (view.layer?.cornerRadius ?? 0) >= 12)
                        precondition(!view.isHidden)
                        if let surface = view.subviews.first { precondition(surface.frame.size == view.bounds.size) }
                    }
                    let png = NSBitmapImageRep(data:image.tiffRepresentation!)!.representation(using:.png,properties:[:])!
                    try png.write(to:URL(fileURLWithPath:".build/\(stage).png"))
                }
                await finishTests()
            } catch {
                print("FAIL",error as NSError)
                vault.cleanup()
                exit(1)
            }
        }
    }
}

extension App {
    private func checkEnvironments() async throws {
        let hosts = ["chatgpt.com","auth.openai.com","github.com","claude.ai","claude.com","console.anthropic.com",
                     "mail.google.com","mail.qq.com","accounts.google.com","outlook.live.com","outlook.office.com",
                     "private.example","legacy.example"]
        let ids = hosts.map { _ in UUID() }
        var rows:[[String:Any]] = hosts.enumerated().map { i,host in
            ["id":ids[i].uuidString,"url":"https://"+host+"/","type":(6...10).contains(i) ? "mail" : "account","dedicated":i == 11]
        }
        func content() throws -> String {
            String(decoding:try JSONSerialization.data(withJSONObject:["items":rows]),as:UTF8.self)
        }
        rows[10]["restore"] = false
        var plan = BrowserEnvironments()
        let encoded = try plan.reconcile(content(),legacy:[ids[12]])
        let original = ids.map { plan.entries[$0]!.store }
        guard Set(original.prefix(6)).count == 3, original[0] != original[1], original[0] == original[2],
              Set(original[3...5]).count == 3, original[6] == original[7], original[6] != original[8],
              original[9] != original[10], original[6] != original[0],
              original[11] == ids[11], original[12] == ids[12] else { throw VaultFailure.invalid }

        guard var oldLibrary = try JSONSerialization.jsonObject(with:Data(encoded.utf8)) as? [String:Any] else { throw VaultFailure.invalid }
        var projectRows = rows
        projectRows[0]["type"] = "project" // Shared with the GitHub account in the saved library.
        projectRows[11]["type"] = "project" // Already independent.
        oldLibrary["items"] = projectRows
        var projects = BrowserEnvironments()
        let migrated = try projects.reconcile(String(decoding:JSONSerialization.data(withJSONObject:oldLibrary),as:UTF8.self),legacy:[])
        let fresh = UUID()
        projectRows.append(["id":fresh.uuidString,"url":"https://fresh.example/","type":"project"])
        var restoredProjects = BrowserEnvironments()
        guard try restoredProjects.reconcile(migrated,legacy:[]) == migrated else { throw VaultFailure.invalid }
        _ = try restoredProjects.reconcile(String(decoding:JSONSerialization.data(withJSONObject:["items":projectRows]),as:UTF8.self),warm:[original[0]])
        guard restoredProjects.entries[ids[0]]?.store == ids[0],
              restoredProjects.entries[ids[11]]?.store == ids[11],
              restoredProjects.entries[fresh]?.store == fresh,
              restoredProjects.entries[ids[2]]?.store == original[0] else { throw VaultFailure.invalid }
        print("PASS: project isolation, pooled project migration, existing dedicated store and restart")

        // Inspect scheduling without allowing any external network activity.
        let scheduler = SiteConnections()
        scheduler.suspend()
        let entries = ids.map { plan.entries[$0]! }
        for i in [0,1,6,7,8] {
            scheduler.recordDelay(0.2,entry:entries[i])
            scheduler.recordVisit(ids[i])
        }
        scheduler.recordDelay(9,entry:entries[2]) // single account
        scheduler.recordDelay(8,entry:entries[9]) // mailbox
        scheduler.recordDelay(12,entry:entries[10]) // mailbox with a retired setting
        scheduler.recordDelay(2,entry:entries[3])
        scheduler.recordDelay(2,entry:entries[4])
        scheduler.recordVisit(ids[4])
        scheduler.schedule(entries + entries)
        guard scheduler.pendingIDs == [10,2,9,4,3,5,11,12].map({ids[$0]}) else { throw VaultFailure.invalid }
        let trials = SiteConnections()
        trials.suspend()
        let duplicate = BrowserEnvironments.Entry(["id":UUID().uuidString,"type":"project",
                                                    "url":"https://CHATGPT.com:443/path?private#fragment"])!
        let otherPort = BrowserEnvironments.Entry(["id":UUID().uuidString,"type":"project",
                                                    "url":"https://chatgpt.com:8443/"])!
        let candidates = [entries[0],entries[0],duplicate,otherPort] + Array(entries[1...6])
        trials.schedule(candidates)
        guard trials.pendingIDs == [ids[0],otherPort.id,ids[1],ids[2]],
              BrowserPreconnect.origin(for:duplicate.home)?.absoluteString == "https://chatgpt.com/" else { throw VaultFailure.invalid }
        var assisted = SiteUsage(delay:3)
        var direct = assisted
        assisted.sample(0.1,hinted:true)
        direct.sample(0.1)
        let now = Date.timeIntervalSinceReferenceDate
        var firstHint = SiteUsage()
        firstHint.sample(0.1,hinted:true)
        guard firstHint.priority(now:now) > 0 else { throw VaultFailure.invalid }
        for _ in 0..<10 { firstHint.sample(0.1,hinted:true) }
        guard firstHint.priority(now:now) > 0,
              Set(trials.deferredIDs + trials.pendingIDs) == Set(candidates.map(\.id)) else { throw VaultFailure.invalid }
        let deadline = scheduler.reviewDeadline
        let initial = scheduler.score(ids[2])
        scheduler.recordDelay(1,entry:entries[2])
        scheduler.networkChanged()
        guard scheduler.reviewDeadline == deadline, scheduler.score(ids[2]) == initial else { throw VaultFailure.invalid }
        scheduler.advanceReview()
        scheduler.networkChanged()
        guard scheduler.score(ids[2]) != initial else { throw VaultFailure.invalid }
        guard assisted.delay > direct.delay,
              SiteUsage(delay:2,visits:1,last:now).priority(now:now) > SiteUsage(delay:2,visits:1).priority(now:now),
              SiteUsage(delay:2,visits:4).priority(now:now) > SiteUsage(delay:2).priority(now:now),
              SiteUsage(delay:0.2,visits:100,last:now).priority(now:now) == 0 else { throw VaultFailure.invalid }
        print("PASS: slow single site and mail, fast siblings, legacy mail eligibility, usage ranking, limited cold trials")
        var restarted = BrowserEnvironments()
        _ = try restarted.reconcile(encoded,legacy:[])
        rows[12]["dedicated"] = true
        rows.reverse()
        _ = try restarted.reconcile(content())
        guard original == ids.map({restarted.entries[$0]!.store}) else { throw VaultFailure.invalid }

        let shared = WKWebsiteDataStore(forIdentifier:original[0])
        for host in ["chatgpt.com","github.com"] {
            let cookie = HTTPCookie(properties:[.domain:host,.path:"/",.name:"test",.value:"mock",.secure:"TRUE"])!
            await shared.httpCookieStore.setCookie(cookie)
        }
        let cookies = await shared.httpCookieStore.allCookies()
        guard cookies.count == 2 else { throw VaultFailure.invalid }
        let old = restarted.entries[ids[0]]!
        rows.removeLast()
        let replacement = UUID()
        rows.append(["id":replacement.uuidString,"url":"https://chatgpt.com/","type":"project"])
        _ = try restarted.reconcile(content())
        guard restarted.entries[replacement]?.store != old.store,
              restarted.entries[ids[2]]?.store == old.store else { throw VaultFailure.invalid }
        restarted.erase(old)
        for _ in 0..<50 {
            if await shared.httpCookieStore.allCookies().count < 2 { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        let kept = await shared.httpCookieStore.allCookies()
        guard kept.count == 1, kept.first?.domain == "github.com" else {
            print("Unexpected cookies after scoped removal",kept.map(\.domain))
            throw VaultFailure.invalid
        }
        await shared.removeData(ofTypes:WKWebsiteDataStore.allWebsiteDataTypes(),modifiedSince:.distantPast)
        var slow = SiteUsage()
        slow.sample(8)
        slow.sample(0.5)
        let fast = SiteUsage(delay:0.4)
        guard slow.lifetime > fast.lifetime, slow.priority(now:1000000) > fast.priority(now:1000000) else { throw VaultFailure.invalid }
        print("PASS: three pooled stores, aliases, provider isolation, encrypted mapping round trip, legacy, reset and scoped cookie removal")
    }

    private func checkRecovery() async throws {
        func url(_ path:String) -> URL { URL(string:testOrigin+"/"+path)! }
        var fixtures:[BrowserProfile] = []
        defer { for profile in fixtures { profile.close() } }
        func start(_ path:String,_ kind:PageKind = .project,visible:Bool = false,store:WKWebsiteDataStore? = nil) -> BrowserPage {
            let profile = BrowserProfile(id:UUID(),kind:kind,store:store ?? .nonPersistent())
            fixtures.append(profile)
            let page = profile.open(url(path),remember:false)
            // Only these intentionally stalled fixtures use an accelerated deadline.
            if ["stuck","silent","menu-bar","return","offline","away","changed"].contains(path) {
                page.view.responseTimeout = 9
            }
            if path == "interrupt" { page.view.useProxyStart = false }
            if visible { window.contentView?.addSubview(page.view) }
            page.resume()
            return page
        }
        func ready(_ page:BrowserPage,_ title:String) async throws {
            for _ in 0..<200 {
                if page.view.pageTitle == title { return }
                try await Task.sleep(for:.milliseconds(50))
            }
            print("Missing title",title,page.view.pageTitle ?? "-",page.view.failedURL?.host ?? "-")
            throw VaultFailure.invalid
        }
        let seed = start("seed",.mail)
        try await ready(seed,"seed")
        let mail = start("mail",.mail,visible:true,store:fixtures[0].store)
        let original = mail.view.subviews.first
        let account = start("account",.account)
        let project = start("project")
        var firstCommit:TimeInterval?
        project.view.onFirstCommit = { firstCommit = $0 }
        let stuck = start("stuck",.project,visible:true)
        let silent = start("silent",.project,visible:true)
        let menuBar = start("menu-bar",.account,visible:true)
        let pendingSwitch = start("pending-switch",.project,visible:true)
        let back = start("return",.mail,visible:true,store:fixtures[0].store)
        let offline = start("offline",.account)
        let away = start("away",.mail)
        let changed = start("changed",.project,visible:true)
        let originalWeb = back.view.subviews.first
        let cases = ["interrupt","protected?token=mock","redirect","form","preview"]
        let pages = cases.map { start($0,$0 == "preview" ? .preview : .account) }
        let draft = start("draft",.account,visible:true)
        let replaced = start("replaced")
        let closed = start("closed")
        try await ready(draft,"draft")
        guard let web = draft.view.subviews.first as? WKWebView else { throw VaultFailure.invalid }
        _ = try await web.evaluateJavaScript("typing.value='unfinished';typing.dispatchEvent(new Event('input',{bubbles:true}))")
        try await Task.sleep(for:.milliseconds(400))
        closed.view.closePage()
        replaced.navigate(url("replacement"))
        try await ready(replaced,"replacement")
        for (page,title) in zip(pages,["interrupt","protected?token=mock","login?state=mock","submit","preview"]) {
            try await ready(page,title)
        }
        pendingSwitch.view.connectionChanged()
        mail.view.returnedToPage()
        project.view.returnedToPage()
        guard project.view.responseTimeout == 60, project.view.loading,
              project.view.failedURL == nil, firstCommit == nil,
              try await web.evaluateJavaScript("typing.value") as? String == "unfinished" else {
            print("Unexpected early response, failure or lost draft",project.view.loading,firstCommit ?? -1)
            throw VaultFailure.invalid
        }
        for _ in 0..<250 {
            if [stuck,silent,back,changed,menuBar].allSatisfy({ $0.view.failedURL != nil }) { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        guard stuck.view.failedURL == url("stuck"), stuck.view.subviews.last is BrowserFailureView else {
            print("No manual retry after response deadline")
            throw VaultFailure.invalid
        }
        guard let failure = menuBar.view.subviews.last as? BrowserFailureView,
              let exit = NSEvent.enterExitEvent(with:.mouseExited,
                location:failure.convert(NSPoint(x:10,y:failure.bounds.maxY+10),to:nil),
                modifierFlags:[],timestamp:0,windowNumber:window.windowNumber,context:nil,
                eventNumber:1,trackingNumber:1,userData:nil),
              let enter = NSEvent.enterExitEvent(with:.mouseEntered,
                location:failure.convert(NSPoint(x:10,y:failure.bounds.midY),to:nil),
                modifierFlags:[],timestamp:0,windowNumber:window.windowNumber,context:nil,
                eventNumber:2,trackingNumber:1,userData:nil) else { throw VaultFailure.invalid }
        failure.mouseExited(with:exit)
        stuck.refresh()
        current = back
        defer { current = nil }
        // Repeated activation and proxy signals should produce a single GET.
        applicationDidBecomeActive(Notification(name:NSApplication.didBecomeActiveNotification))
        back.view.returnedToPage()
        changed.view.connectionChanged()
        changed.navigate(url("new-home"))
        draft.view.connectionChanged()
        for page in pages { page.view.connectionChanged() }
        try await Task.sleep(for:.milliseconds(1100))
        failure.mouseEntered(with:enter)
        try await ready(stuck,"stuck")
        try await ready(back,"return")
        try await ready(changed,"new-home")
        try await ready(menuBar,"menu-bar")
        try await ready(pendingSwitch,"pending-switch")
        guard originalWeb === back.view.subviews.first, back.view.failedURL == nil,
              back.view.subviews.count == 1 else { throw VaultFailure.invalid }
        try await ready(silent,"silent")
        guard offline.view.canRetryEntry, away.view.canRetryEntry else { throw VaultFailure.invalid }
        current = offline
        window.contentView?.addSubview(offline.view)
        NetworkChanges.shared.update(available:false)
        offline.view.returnedToPage()
        try await Task.sleep(for:.seconds(4.5))
        guard offline.view.failedURL == url("offline"), away.view.failedURL == url("away") else {
            print("Offline or hidden page retried prematurely")
            throw VaultFailure.invalid
        }
        for _ in 0..<4 { NetworkChanges.shared.update(available:true) }
        try await ready(offline,"offline")
        current = away
        window.contentView?.addSubview(away.view)
        away.view.returnedToPage()
        try await ready(away,"away")
        try await ready(mail,"mail")
        try await ready(account,"account")
        for _ in 0..<450 {
            if project.view.pageTitle == "project" { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        guard project.view.pageTitle == "project", (firstCommit ?? 0) >= 32, original === mail.view.subviews.first,
              [mail,account,project].allSatisfy({ !$0.view.backAvailable && $0.view.address == $0.home && $0.view.failedURL == nil }) else {
            print("Slow navigation failed or added a history item")
            throw VaultFailure.invalid
        }
        print("PASS: 8/14/32s responses, strict cookie and no local document in history")
        print("PASS: return, silent switch, offline pause, coalesced network changes and deferred background recovery")
        print("PASS: three entry types, same session, bounded fallback, manual retry, interruption, redirect, form, draft, close and replacement")
    }

    private func finishTests() async {
        hideBrowser()
        for profile in profiles.values { profile.close() }
        profiles.removeAll()
        vault.cleanup()
        NSApp.terminate(nil)
    }

    private func checkProjectDirectories(temp:URL,original:URL) throws {
        let fm = FileManager.default
        let root = temp.appendingPathComponent("旧版资料",isDirectory:true)
        let key = UUID(), other = UUID()
        let legacy = root.appendingPathComponent(key.uuidString,isDirectory:true)
        try fm.createDirectory(at:legacy,withIntermediateDirectories:true)
        try Data("existing".utf8).write(to:legacy.appendingPathComponent("以前的文件"))
        let link = ["name":original.lastPathComponent,"bookmark":try original.bookmarkData().base64EncodedString(),
                    "id":UUID().uuidString]
        let rows:[[String:Any]] = [["id":key.uuidString,"name":"同名项目","type":"project","materials":[link]],
                                   ["id":other.uuidString,"name":"同名项目","type":"project"]]
        let library = String(decoding:try JSONSerialization.data(withJSONObject:["items":rows]),as:UTF8.self)
        let first = try ProjectFiles(library:library,project:key.uuidString,root:root)
        let second = try ProjectFiles(library:library,project:other.uuidString,root:root)
        guard try first.entries().count == 2, try first.entries().first?.resolve().lastPathComponent == original.lastPathComponent,
              try second.entries().isEmpty, first.folder.lastPathComponent == "同名项目",
              second.folder.lastPathComponent == "同名项目 2", !fm.fileExists(atPath:legacy.path)
        else { throw VaultFailure.invalid }
        let replacement = temp.appendingPathComponent("替换测试.txt")
        try Data("before".utf8).write(to:replacement)
        let staged = ProjectFiles.Import(url:replacement,move:true)
        try fm.moveItem(at:replacement,to:temp.appendingPathComponent("原位置.txt"))
        try Data("after".utf8).write(to:replacement)
        do {
            try second.importItems([.init(url:original,move:true),staged])
            throw VaultFailure.invalid
        } catch ProjectFiles.Failure.missing {}
        guard fm.fileExists(atPath:original.path), try Data(contentsOf:replacement) == Data("after".utf8),
              try second.entries().isEmpty else { throw VaultFailure.invalid }
        let renamed = ProjectDirectory(root:root,key:key,name:"重命名项目")
        do { _ = try renamed.ensure(rename:true,busy:[key]); throw VaultFailure.invalid }
        catch ProjectFiles.Failure.copying {}
        let path = try renamed.ensure(rename:true)
        let safe = try ProjectDirectory(root:root,key:UUID(),name:"../路径").ensure()
        guard path.lastPathComponent == "重命名项目", fm.fileExists(atPath:path.appendingPathComponent("以前的文件").path),
              safe.deletingLastPathComponent().standardizedFileURL.path == root.standardizedFileURL.path,
              try second.entries().isEmpty else { throw VaultFailure.invalid }
    }

    // Drive the same main-window selection and profile path across three app processes.
    private func testRestart() async throws -> Bool {
        func runUI(_ code:String) async throws {
            let _:Any? = try await withCheckedThrowingContinuation { continuation in
                ui.callAsyncJavaScript(code,arguments:["originURL":testOrigin],in:nil,in:.page) { continuation.resume(with:$0) }
            }
        }
        func expect(_ title:String) async throws {
            for _ in 0..<100 {
                if let box = current, !box.view.loading, box.view.pageTitle == title,
                   box.kind != .mail || box.id == UserDefaults.standard.string(forKey:"lastMail").flatMap(UUID.init(uuidString:)) {
                    print("OK", title)
                    return
                }
                try await Task.sleep(for:.milliseconds(80))
            }
            print("Expected", title, "got", current?.view.pageTitle ?? "empty")
            throw VaultFailure.invalid
        }
        func mouseEvent(_ type:NSEvent.EventType,_ pt:NSPoint) -> NSEvent {
            NSEvent.mouseEvent(with:type,location:pt,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,
                               windowNumber:window.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1)!
        }
        func clickWindow(_ pt:NSPoint) {
            NSApp.sendEvent(mouseEvent(.leftMouseDown,pt))
            NSApp.sendEvent(mouseEvent(.leftMouseUp,pt))
        }
        func checkMenu(_ action:String?, click:Bool = false, automatic:Bool = false) async throws {
            if click {
                let page = current!.view
                window.makeFirstResponder(ui)
                let pt = page.convert(NSPoint(x:120,y:page.bounds.height-100),to:nil)
                // Our transparent background test window is not key. AppKit
                // monitors see the synthetic events, but the window won't
                // deliver a first mouse click to a non-key web view.
                guard let surface = window.contentView?.hitTest(pt),surface.isDescendant(of:page) else { throw VaultFailure.invalid }
                clickWindow(pt)
                surface.mouseDown(with:mouseEvent(.leftMouseDown,pt))
                surface.mouseUp(with:mouseEvent(.leftMouseUp,pt))
            } else if !automatic { inspectField() }
            for _ in 0..<(automatic ? 72 : 20) {
                try await Task.sleep(for:.milliseconds(25))
                if suggestions != nil { break }
            }
            guard suggestions?.firstAction == action else {
                print("Unexpected menu",suggestions?.firstAction ?? "none",action ?? "none")
                throw VaultFailure.invalid
            }
            if let popup = suggestions {
                guard popup.frame.intersects(current!.view.frame),
                      popup.hitTest(NSPoint(x:popup.frame.midX,y:popup.frame.maxY-20)) === popup else { throw VaultFailure.invalid }
            }
            print("Menu",action ?? "none")
        }
        func visit(_ path:String) {
            current!.view.navigate(URL(string:testOrigin + "/" + path)!)
        }
        func workspaceSnapshot(_ name:String) async throws {
            let cfg = WKSnapshotConfiguration()
            cfg.snapshotWidth = NSNumber(value:ui.frame.width / (window.screen?.backingScaleFactor ?? 1))
            let image = try await ui.takeSnapshot(configuration:cfg)
            let png = NSBitmapImageRep(data:image.tiffRepresentation!)!.representation(using:.png,properties:[:])!
            try png.write(to:URL(fileURLWithPath:".build/\(name).png"))
        }
        switch ProcessInfo.processInfo.environment["NOOK_PHASE"] {
        case "search":
            let file = Bundle.main.url(forResource:"test",withExtension:"js")!
            let code = try String(contentsOf:file,encoding:.utf8)
            for (stage,width,height) in [("search",1280,778),("search-filter",940,620)] {
                window.setContentSize(NSSize(width:width,height:height))
                try await Task.sleep(for:.milliseconds(150))
                try await runUI("const stage='\(stage)'\n" + code)
                try await workspaceSnapshot(stage)
            }
            print("PASS: scoped search, matched identities and shared filter menu across four modules")
            return false
        case "todos":
            let file = Bundle.main.url(forResource:"test",withExtension:"js")!
            let code = try String(contentsOf:file,encoding:.utf8)
            for (stage,width,height) in [("todos",1280,778),("todo-group-menu",1280,778),("todo-group-status",1280,778),("todo-filter",940,620),("todo-edit",940,620),("todo-finish",1280,778),("todo-project-owner",940,620),("todo-project-tree",1280,778),("todo-bulk-menu",1280,778),("todo-bulk-transfer",940,620),("todo-bulk-finish",1280,778),("todo-picker-match",940,620),("todo-unlinked-menu",940,620),("todo-status-row-menu",1280,778),("todo-unlinked-delete",940,620),("todo-project-cascade",940,620),("todo-project-cascade-finish",1280,778)] {
                window.setContentSize(NSSize(width:width,height:height))
                try await Task.sleep(for:.milliseconds(150))
                try await runUI("const stage='\(stage)'\n" + code)
                try await workspaceSnapshot(stage)
                if stage == "todos" {
                    let root = FileManager.default.temporaryDirectory.appendingPathComponent("local.nook.test." + profileRun!.uuidString + ".materials")
                    let names = try FileManager.default.contentsOfDirectory(atPath:root.path)
                    guard Set(names) == ["日志管理助手","AI 工作台","网上留言簿"] else { throw VaultFailure.invalid }
                }
                if stage == "todo-project-cascade-finish" {
                    let root = FileManager.default.temporaryDirectory.appendingPathComponent("local.nook.test." + profileRun!.uuidString + ".materials")
                    let names = try FileManager.default.contentsOfDirectory(atPath:root.path)
                    let trashed = try FileManager.default.contentsOfDirectory(atPath:root.appendingPathComponent("test-trash").path)
                    guard Set(names).isDisjoint(with:["待移除父项目","待移除子项目甲","待移除子项目乙"]),
                          names.contains("运营端"),names.contains("门户端"),trashed.count == 4 else { throw VaultFailure.invalid }
                }
            }
            print("PASS: todo editing, project folders, grouping, detail navigation and persistence")
            return false
        case "materials":
            let fm = FileManager.default
            let temp = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
            let subdir = temp.appendingPathComponent("项目文档",isDirectory:true)
            try fm.createDirectory(at:subdir,withIntermediateDirectories:true)
            defer {
                try? fm.removeItem(at:temp)
                materialClipboard.releaseGlobally()
            }
            let moved = temp.appendingPathComponent("资料附件",isDirectory:true)
            try fm.createDirectory(at:moved,withIntermediateDirectories:false)
            try Data("folder".utf8).write(to:moved.appendingPathComponent("附件.txt"))
            let original = temp.appendingPathComponent("技术方案.md")
            let slides = temp.appendingPathComponent("项目汇报.pptx")
            let child = subdir.appendingPathComponent("进度.txt")
            for url in [original,slides,child] { try Data("test".utf8).write(to:url) }
            try await runUI("""
                db.items=[{id:uuid(),type:'project',name:'进程',user:'个人',url:'https://example.test/',color:2},
                          {id:uuid(),type:'project',name:'博客',user:'个人',url:''},
                          {id:uuid(),type:'project',name:'工作室',user:'公司',url:'',color:1}]
                await native('save',JSON.stringify(db))
                await run('project')
                await $('.materials').refresh()
                if($('.materialRow'))throw Error('legacy project')
                $('.addMaterials').click()
                """)
            try await Task.sleep(for:.milliseconds(180))
            guard let target = ui.materialTarget, target.width < 600 else { throw VaultFailure.invalid }
            let json = try vault.read()!
            let records = (try JSONSerialization.jsonObject(with:Data(json.utf8)) as! [String:Any])["items"] as! [[String:Any]]
            let first = records[0]["id"] as! String
            let files = try vault.projectFiles(first)
            let root = files.folder.deletingLastPathComponent()
            guard files.folder.lastPathComponent == "进程",
                  fm.fileExists(atPath:root.appendingPathComponent("博客").path),
                  fm.fileExists(atPath:root.appendingPathComponent("工作室").path) else { throw VaultFailure.invalid }
            try checkProjectDirectories(temp:temp,original:original)
            do {
                try files.importItems([.init(url:slides,move:true),.init(url:temp.appendingPathComponent("missing"),move:false)])
                throw VaultFailure.invalid
            } catch let error as CocoaError where error.code == .fileReadNoSuchFile {}
            guard try files.entries().isEmpty else { throw VaultFailure.invalid }
            guard fm.fileExists(atPath:slides.path) else { throw VaultFailure.invalid }
            testMaterialSelection = [original,slides]
            ui.droppedFiles = [moved]
            try ProjectFiles.copy([subdir,slides],to:materialClipboard)
            try await runUI("""
                if($('.materialDrop .pickFiles')?.textContent.trim()!=='从磁盘选择导入'||$('.pasteFiles')||$('#dialog .primary').textContent!=='确认'||
                   !$('#dialog .primary').disabled)throw Error('batch dialog')
                await $('.materials').importFiles('paste')
                if($$('.pendingRow').length!==2||$('.materialRow'))throw Error('early paste')
                await $('.materials').importFiles('drop')
                if(!$('.pendingList').innerText.includes('移动'))throw Error('missing move notice')
                $('#dialog .cancel').click()
                """)
            guard try files.entries().isEmpty, ui.pendingFiles.isEmpty, fm.fileExists(atPath:moved.path)
            else { throw VaultFailure.invalid }
            ui.droppedFiles = [moved]
            try await runUI("""
                $('.addMaterials').click()
                await $('.pickFiles').onclick()
                if($$('.pendingRow').length!==2)throw Error('multiselect')
                $('.pendingRow:last-child button').click()
                await $('.materials').importFiles('paste')
                await $('.materials').importFiles('drop')
                if($$('.pendingRow').length!==4||!$('.pendingList').innerText.includes('复制')||$('.materialRow')||$('#dialog .primary').disabled)
                    throw Error('batch staging')
                """)
            try await Task.sleep(for:.milliseconds(200))
            try await workspaceSnapshot("materials-batch")
            guard try files.entries().isEmpty else { throw VaultFailure.invalid }
            try await runUI("""
                await $('#dialog').onsubmit({preventDefault(){}})
                await $('.materials').refresh()
                if($('#dialog')||$$('.materialRow').length!==4||$('.materialName .source')||$('.materialRow button'))
                   throw Error('batch confirm')
                """)
            let stored = files.folder.appendingPathComponent(original.lastPathComponent)
            try Data("updated".utf8).write(to:original)
            guard try vault.projectFiles(first).links.isEmpty, ui.pendingFiles.isEmpty,
                  try Data(contentsOf:stored) == Data("test".utf8), !fm.fileExists(atPath:moved.path),
                  try Data(contentsOf:files.folder.appendingPathComponent("资料附件/附件.txt")) == Data("folder".utf8)
            else { throw VaultFailure.invalid }
            try await Task.sleep(for:.milliseconds(180))
            guard let list = ui.materialTarget, list.width > 600 else { throw VaultFailure.invalid }
            let other = try vault.projectFiles(records[1]["id"] as! String)
            do { _ = try other.selected(["copy-"+original.lastPathComponent]); throw VaultFailure.invalid }
            catch ProjectFiles.Failure.unavailable {}
            do { try files.importItems([.init(url:files.folder,move:false)]); throw VaultFailure.invalid }
            catch ProjectFiles.Failure.recursive {}
            try Data("changed".utf8).write(to:child)
            let copied = try Data(contentsOf:files.folder.appendingPathComponent("项目文档/进度.txt"))
            precondition(copied == Data("test".utf8))
            let middle = NSPoint(x:list.midX,y:ui.bounds.height-list.midY)
            guard window.contentView?.hitTest(middle) === ui, ui.registeredDraggedTypes.contains(.fileURL) else {
                throw VaultFailure.invalid
            }
            ui.droppedFiles = [slides]
            ui.onMaterialDrag?("drop")
            try await Task.sleep(for:.milliseconds(300))
            try await runUI("""
                if($$('.materialRow').length!==5||!$('.materialList').innerText.includes('2.pptx'))throw Error('drop or duplicate')
                $$('.materialRow').find(row=>row.innerText.includes('技术方案.md')).click()
                """)
            guard !fm.fileExists(atPath:slides.path),
                  fm.fileExists(atPath:files.folder.appendingPathComponent("项目汇报 2.pptx").path)
            else { throw VaultFailure.invalid }
            // Feed a real mouse gesture through the workspace monitor. Inspect
            // the AppKit writers in a private pasteboard instead of dropping
            // test files onto the user's desktop.
            func dragOut(_ selector:String, distance:CGFloat = 18) async throws -> [String] {
                let result:Any? = try await withCheckedThrowingContinuation { continuation in
                    ui.callAsyncJavaScript("const r=document.querySelector(selector).getBoundingClientRect();return [r.x+32,r.y+r.height/2]",
                                          arguments:["selector":selector],in:nil,in:.page) { continuation.resume(with:$0) }
                }
                guard let xy = result as? [CGFloat] else { throw VaultFailure.invalid }
                var items = [NSDraggingItem]()
                ui.materialDragSource.testItems = { items = $0 }
                defer { ui.materialDragSource.testItems = nil }
                var point = NSPoint(x:xy[0],y:ui.bounds.height-xy[1])
                NSApp.sendEvent(mouseEvent(.leftMouseDown,point))
                point.x += distance
                NSApp.sendEvent(mouseEvent(.leftMouseDragged,point))
                try await Task.sleep(for:.milliseconds(200))
                NSApp.sendEvent(mouseEvent(.leftMouseUp,point))
                if items.isEmpty { return [] }
                let board = NSPasteboard.withUniqueName()
                defer { board.releaseGlobally() }
                let writers = items.compactMap { $0.item as? NSPasteboardWriting }
                guard writers.count == items.count, items.allSatisfy({ !$0.draggingFrame.isEmpty }),
                      board.writeObjects(writers) else { throw VaultFailure.invalid }
                let urls = ProjectFiles.files(from:board)
                guard urls.count == items.count, urls.allSatisfy({
                    $0.deletingLastPathComponent().resolvingSymlinksInPath().path == files.folder.resolvingSymlinksInPath().path
                }) else { throw VaultFailure.invalid }
                return urls.map(\.lastPathComponent)
            }
            let docSelector = ".materialRow[data-file='copy-技术方案.md']"
            let folderSelector = ".materialRow[data-file='copy-项目文档']"
            guard try await dragOut(".materialHeader").isEmpty,
                  try await dragOut(docSelector,distance:1).isEmpty,
                  try await dragOut(folderSelector) == ["项目文档"] else { throw VaultFailure.invalid }
            try await runUI("""
                const row=$$('.materialRow').find(row=>row.innerText.includes('技术方案.md'))
                row.dispatchEvent(new MouseEvent('click',{bubbles:true,metaKey:true}))
                """)
            guard try await dragOut(docSelector) == ["技术方案.md","项目文档"],
                  try files.entries().count == 5 else { throw VaultFailure.invalid }
            try await runUI("""
                $('.materialList').click()
                $$('.materialRow').find(row=>row.innerText.includes('项目汇报.pptx')).click()
                """)
            guard try await dragOut(docSelector) == ["技术方案.md"] else { throw VaultFailure.invalid }
            print("PASS: single, folder and multi-item drag-out, click threshold and header exclusion")
            func shortcut(_ key:String,_ code:UInt16) async throws {
                window.focusWorkspace()
                try await Task.sleep(for:.milliseconds(80))
                guard ui.materialKeys else { throw VaultFailure.invalid }
                for type in [NSEvent.EventType.keyDown,.keyUp] {
                    NSApp.sendEvent(NSEvent.keyEvent(with:type,location:.zero,modifierFlags:[.command],
                        timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,
                        context:nil,characters:key,charactersIgnoringModifiers:key,isARepeat:false,keyCode:code)!)
                }
                try await Task.sleep(for:.milliseconds(250))
            }
            try await shortcut("c",8)
            guard ProjectFiles.files(from:materialClipboard).first?.resolvingSymlinksInPath().path == stored.resolvingSymlinksInPath().path else {
                print("FAIL: command-C from",window.firstResponder?.className ?? "-")
                throw VaultFailure.invalid
            }
            try await runUI("""
                $('#q').focus()
                """)
            guard !ui.materialKeys else { throw VaultFailure.invalid }
            try await runUI("""
                $('#q').blur()
                await select(db.items[1].id)
                await $('.materials').refresh()
                if($('.materialRow'))throw Error('project isolation')
                """)
            try await shortcut("v",9)
            try await runUI("""
                if(!$('.materialRow')||$('.materialName .source'))throw Error('copy from project folder')
                const id=db.items[0].id
                await select(id)
                await run('edit')
                $('#url').value='new.example.test'
                await submit(current())
                await $('.materials').refresh()
                if(current().id===id||$$('.materialRow').length!==5)throw Error('change website')
                $('.materialRow').click()
                """)
            for width in [1290,940] {
                window.setContentSize(NSSize(width:width,height:width==940 ? 620 : 836))
                try await Task.sleep(for:.milliseconds(240))
                try await workspaceSnapshot("materials-"+String(width))
            }
            func rightClickFirst(_ title:String) async throws {
                let code = "const r=$('.materialRow').getBoundingClientRect();return [r.left+75,r.top+r.height/2]"
                let result:Any? = try await withCheckedThrowingContinuation { continuation in
                    ui.callAsyncJavaScript(code,arguments:[:],in:nil,in:.page) { continuation.resume(with:$0) }
                }
                guard let xy = result as? [CGFloat] else { throw VaultFailure.invalid }
                let pt = NSPoint(x:xy[0],y:ui.bounds.height-xy[1])
                testMaterialOp = nil
                var handled = false
                testMaterialMenu = { menu in
                    guard menu.items.filter({ !$0.isSeparatorItem }).map(\.title) == ["打开","打开方式","在访达中显示","删除"],
                          let apps = menu.item(withTitle:"打开方式")?.submenu else { return }
                    if title == "打开方式" {
                        apps.delegate?.menuNeedsUpdate?(apps)
                        let choices = apps.items.filter { $0.image != nil }
                        guard apps.items.last?.title == "其他…", apps.item(withTitle:"App Store…") != nil,
                              Set(choices.map(\.title)).count == choices.count else { return }
                        if NSWorkspace.shared.urlForApplication(toOpen:original) != nil {
                            guard choices.first?.title.hasSuffix("（默认）") == true else { return }
                        }
                        apps.performActionForItem(at:choices.isEmpty ? apps.numberOfItems-1 : 0)
                    } else {
                        menu.performActionForItem(at:menu.indexOfItem(withTitle:title))
                    }
                    handled = true
                }
                defer { testMaterialMenu = nil }
                NSApp.sendEvent(mouseEvent(.rightMouseDown,pt))
                NSApp.sendEvent(mouseEvent(.rightMouseUp,pt))
                for _ in 0..<50 where !handled { try await Task.sleep(for:.milliseconds(40)) }
                guard handled else { print("Menu failed",title); throw VaultFailure.invalid }
                try await Task.sleep(for:.milliseconds(100))
            }
            print("PASS: cancelled and confirmed batches, paste, shortcuts and editing")
            try await rightClickFirst("打开")
            guard testMaterialOp?.0 == "open" else { throw VaultFailure.invalid }
            try await rightClickFirst("打开方式")
            guard testMaterialOp?.0 == "with" || testMaterialOp?.0 == "other" else { throw VaultFailure.invalid }
            try await rightClickFirst("在访达中显示")
            guard testMaterialOp?.0 == "reveal", testMaterialOp?.1.first?.lastPathComponent == original.lastPathComponent
            else { throw VaultFailure.invalid }
            try await rightClickFirst("删除")
            try await runUI("""
                if(!$('.hint').innerText.includes('废纸篓'))throw Error('delete confirmation')
                $('#dialog .cancel').click()
                const row=$$('.materialRow').find(el=>el.innerText.includes('项目文档'))
                row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))
                """)
            try await Task.sleep(for:.milliseconds(150))
            guard testMaterialOp?.0 == "folder", let folder = testMaterialOp?.1.first,
                  folder.lastPathComponent == subdir.lastPathComponent,
                  fm.fileExists(atPath:folder.appendingPathComponent("进度.txt").path) else { throw VaultFailure.invalid }
            try await runUI("""
                $('.batchMaterials').click()
                if(!$('.deleteSelected').disabled||$$('.materialRow input').length!==5)throw Error('batch mode')
                $('.selectAllMaterials').click()
                if($$('.materialRow input:checked').length!==5)throw Error('select all')
                $('.cancelBatch').click()
                if($('.materialRow input')||$('.materialRow[aria-selected=true]'))throw Error('cancel batch mode')
                $('.batchMaterials').click()
                $$('.materialRow').find(row=>row.innerText.includes('技术方案.md')).querySelector('input').click()
                $$('.materialRow').find(el=>el.innerText.includes('项目文档')).click()
                if(!$('.selectAllMaterials').indeterminate||$$('.materialRow input:checked').length!==2)
                    throw Error('mixed selection')
                """)
            try await workspaceSnapshot("materials-selection")
            try await runUI("""
                $('.deleteSelected').click()
                const hint=$('#dialog .hint').innerText
                if(!hint.includes('2 项资料')||hint.includes('解除')||!hint.includes('废纸篓'))throw Error('batch warning')
                $('#dialog .cancel').click()
                if($$('.materialRow input:checked').length!==2||current().materials?.length)
                    throw Error('cancel batch confirmation')
                $('.deleteSelected').click()
                await $('#dialog').onsubmit({preventDefault(){},currentTarget:$('#dialog')})
                if($$('.materialRow').length!==3||current().materials?.length||$('.batchMode'))throw Error('batch delete')
                """)
            guard fm.fileExists(atPath:original.path), fm.fileExists(atPath:child.path),
                  !fm.fileExists(atPath:folder.path) else { throw VaultFailure.invalid }
            for i in 0..<45 {
                try Data().write(to:files.folder.appendingPathComponent("长列表测试 \(i).pdf"))
            }
            try await runUI("""
                await $('.materials').refresh()
                const list=$('.materialList'),first=list.firstElementChild
                first.click()
                first.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))
                if($('.materialRow[aria-selected=true]'))throw Error('sticky selection')
                list.scrollTop=920
                window.dispatchEvent(new Event('focus'))
                await $('.materials').refresh()
                if(first!==list.firstElementChild||Math.abs(list.scrollTop-920)>1)throw Error('focus reset list')
                list.click()
                if(Math.abs(list.scrollTop-920)>1)throw Error('gap scroll jump')
                """)
            guard testMaterialOp?.0 == "open" else { throw VaultFailure.invalid }
            let pointer = NSPoint(x:list.minX+95,y:100)
            ui.mouseMoved(with:mouseEvent(.mouseMoved,pointer))
            try await Task.sleep(for:.milliseconds(160))
            try await runUI("""
                const hovered=$('.materialRow.hovered')
                if(!hovered||getComputedStyle(hovered).backgroundColor==='rgba(0, 0, 0, 0)')throw Error('no row hover after opening')
                """)
            try await workspaceSnapshot("materials-hover")
            try Data().write(to:files.folder.appendingPathComponent("长列表变更.pdf"))
            try await runUI("""
                await $('.materials').refresh()
                if(Math.abs($('.materialList').scrollTop-920)>1)throw Error('reload scroll jump')
                confirmRemoval(current())
                await run('deleteItem')
                """)
            guard fm.fileExists(atPath:original.path), fm.fileExists(atPath:child.path),
                  !fm.fileExists(atPath:slides.path), !fm.fileExists(atPath:files.folder.path),
                  try other.entries().count == 1 else { throw VaultFailure.invalid }
            print("PASS: named folders, copy, move, cancel, confirmation, native submenu, open folder, reveal, batch deletion, long-list scroll, copy, drop and isolation")
            return false
        case "recovery":
            try await checkRecovery()
            return false
        case "connections":
            try await checkEnvironments()
            // Start with one project, then add accounts and mailboxes on
            // the same origin. Hinting must not request a page or open tabs.
            try await runUI("""
                db.items=[{id:uuid(),type:'project',name:'Fixture 0',user:'个人',
                           url:originURL+'/connection-0?fixture=1#fragment'}]
                await native('save',JSON.stringify(db))
                """)
            guard let first = environments.order.first.flatMap({environments.entries[$0]}),
                  siteConnections.count == 1, siteConnections.isPrepared(first.id) else { throw VaultFailure.invalid }
            siteConnections.recordDelay(3,entry:first)
            window.miniaturize(nil)
            if !window.isMiniaturized { window.orderOut(nil) }
            guard window.isMiniaturized || !window.isVisible else { throw VaultFailure.invalid }
            try await runUI("""
                for(let i=1;i<=9;i++)db.items.push({
                    id:uuid(),type:i<4?'account':'mail',name:'Fixture '+i,user:'fixture'+i,restore:i!==9,
                    url:originURL+'/connection-'+i+'?fixture=1#fragment'
                })
                await native('save',JSON.stringify(db))
                await warmPages({mail:[],open:{[db.items[1].id]:false}})
                await native('preconnect','',{ids:db.items.map(r=>r.id)})
                if(db.items.some(r=>r.id!==db.items[1].id&&tabsFor(r.id).length))throw Error('unexpected tab')
                """)
            for _ in 0..<40 where siteConnections.count < 10 { try await Task.sleep(for:.milliseconds(50)) }
            for _ in 0..<40 where siteConnections.pool.standbyIDs.count < 5 { try await Task.sleep(for:.milliseconds(50)) }
            guard siteConnections.pool.standbyIDs.count >= 5,
                  profiles.isEmpty, siteConnections.count == 10,
                  siteConnections.isPrepared(environments.order[9]) else { throw VaultFailure.invalid }
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.orderBack(nil)
            try await runUI("db.items[8].restore=false;await native('save',JSON.stringify(db))")
            guard siteConnections.count == 10 else { throw VaultFailure.invalid }
            try await runUI("const [r]=db.items.splice(7,1);await native('save',JSON.stringify(db));await native('remove',r.id)")
            guard siteConnections.count == 9 else { throw VaultFailure.invalid }
            guard let standby = siteConnections.pool.standby(first.store), standby.url == nil,
                  standby.backForwardList.currentItem == nil else { throw VaultFailure.invalid }
            _ = try await URLSession.shared.data(from:URL(string:testOrigin+"/before-open")!)
            try await runUI("await run('project'); await select(db.items[0].id); await run('open')")
            try await expect("connected")
            guard let page = current, page.view.subviews.first === standby,
                  page.view.address?.fragment == "fragment", !page.view.backAvailable,
                  (siteConnections.lastCommit[page.id] ?? 3) < 3, siteConnections.visits(page.id) == 1,
                  siteConnections.count == 8, profiles.count == 1 else { throw VaultFailure.invalid }
            let slow = environments.entries[environments.order[6]]!
            siteConnections.recordDelay(8,entry:slow)
            siteConnections.recordVisit(slow.id)
            siteConnections.advanceReview()
            for _ in 0..<50 where siteConnections.pool.standby(slow.store) == nil {
                try await Task.sleep(for:.milliseconds(50))
            }
            guard let heldStandby = siteConnections.pool.standby(slow.store) else {
                print("Missing standby for the slow mailbox")
                throw VaultFailure.invalid
            }
            handleMemoryPressure(.warning)
            guard siteConnections.pool.standby(slow.store) === heldStandby,
                  siteConnections.count == 0, current === page else {
                print("Memory warning did not preserve the spare and suspend hints")
                throw VaultFailure.invalid
            }
            try await Task.sleep(for:.milliseconds(300))
            handleMemoryPressure(.normal)
            guard siteConnections.count == 4, siteConnections.isPrepared(slow.id) else { throw VaultFailure.invalid }
            try await Task.sleep(for:.milliseconds(800))
            _ = try await URLSession.shared.data(from:URL(string:testOrigin+"/before-mail")!)
            try await runUI("await run('closeActiveTab');await run('mail');await select(db.items[6].id);await run('open')")
            try await expect("connected")
            guard current?.id == slow.id, siteConnections.visits(slow.id) == 2,
                  (siteConnections.lastCommit[slow.id] ?? 8) < 8,
                  current?.view.subviews.first === heldStandby else { throw VaultFailure.invalid }
            try await runUI("await run('closeActiveTab')")

            // Let a known slow site roll into maintenance with no window.
            // The server checks that none of these hints request a document.
            window.close()
            guard !window.isVisible else { throw VaultFailure.invalid }
            siteConnections.warmupWindowOverride = 1
            siteConnections.schedule([slow])
            for _ in 0..<60 where !siteConnections.isMaintained(slow.id) {
                try await Task.sleep(for:.milliseconds(50))
            }
            guard siteConnections.isMaintained(slow.id), profiles[slow.id] == nil else { throw VaultFailure.invalid }
            handleMemoryPressure(.critical)
            guard siteConnections.pool.standbyIDs.isEmpty else { throw VaultFailure.invalid }
            print("PASS: spare views and preconnects prepared while minimized, renewed after closing the window and retained through memory warning")
            print("PASS: single project, shared timing, mailbox learning, no extra tabs, legacy settings, removal and memory pressure")
            return false
        case "site-timing":
            // Opt-in public timing test. No saved user data, accounts or form input.
            let id = UUID()
            let lead = max(0,min(180,Int(ProcessInfo.processInfo.environment["NOOK_LEAD_SECONDS"] ?? "12") ?? 12))
            siteConnections.suspend()
            try await runUI("""
                db.items=[{id:'\(id.uuidString.lowercased())',type:'project',name:'Timing',user:'个人',url:'https://chatgpt.com/'}]
                await native('save',JSON.stringify(db))
                await warmPages(await native('recentPages'))
                """)
            if lead > 0, let entry = environments.entries[id] {
                // Give the disposable project the same budget as a known slow site.
                siteConnections.recordDelay(10,entry:entry)
                siteConnections.resume()
            }
            try await Task.sleep(for:.seconds(lead))
            guard profiles[id] == nil else { throw VaultFailure.invalid }
            let age = siteConnections.hintAge(id)
            print("预热等待",lead,"秒，点击前有效提示",siteConnections.isPrepared(id),
                  "提示年龄（秒）",age ?? -1,"备用视图",siteConnections.pool.standbyIDs.count)
            try await runUI("await run('project')")
            let start = ProcessInfo.processInfo.systemUptime
            try await runUI("await run('open')")
            guard let page = current, page.kind == .project, page.id == id,
                  let web = page.view.subviews.first as? WKWebView else { throw VaultFailure.invalid }
            var title:Double?
            var content:Double?
            for _ in 0..<1500 {
                try await Task.sleep(for:.milliseconds(25))
                guard web.title?.isEmpty == false else { continue }
                if title == nil { title = ProcessInfo.processInfo.systemUptime-start }
                if content == nil, (try? await web.evaluateJavaScript("""
                    document.title.includes("ChatGPT") && !!document.body?.innerText.trim() &&
                    !!document.querySelector('textarea,[contenteditable=true],button')
                    """)) as? Bool == true {
                    content = ProcessInfo.processInfo.systemUptime-start
                }
                if content != nil && !page.view.loading { break }
            }
            let elapsed = ProcessInfo.processInfo.systemUptime-start
            print("Lead (s)",lead,"click to title",title ?? -1,"content and controls",content ?? -1,"end",elapsed)
            print("Main document commit (s)",siteConnections.lastCommit[id] ?? -1)
            if let metrics = try? await web.evaluateJavaScript("""
                (()=>{
                    const n=performance.getEntriesByType('navigation')[0]
                    if(!n)return '无可用计时'
                    return JSON.stringify({
                        connectMs:Math.round(n.connectEnd-n.connectStart),
                        tlsMs:n.secureConnectionStart>0?Math.round(n.connectEnd-n.secureConnectionStart):null,
                        firstByteMs:Math.round(n.responseStart)
                    })
                })()
                """) as? String { print("WebKit 网页计时",metrics) }
            try await runUI("await run('closeActiveTab')")
            try await runUI("db.items=[];await native('save',JSON.stringify(db))")
            guard content != nil else { throw VaultFailure.invalid }
            return false
        case "qq-form":
            try await checkQQMailForm()
            return false
        case "qq-menu":
            // Optional live check in a disposable WebKit store. Never select
            // a suggestion or send credentials to the public login page.
            for warm in [false,true] {
                let id = UUID().uuidString.lowercased()
                if warm { UserDefaults.standard.set([id:true],forKey:"openSites") }
                try await runUI("""
                    const r={id:'\(id)',name:'Test',type:'mail',user:'123456789@qq.com',pass:'fixture',url:providers['QQ 邮箱']}
                    db.items.push(r)
                    if(\(warm))await native('warmPage',r.id,{kind:'mail',url:r.url})
                    else { await select(r.id); await run('open') }
                    """)
                if warm {
                    guard let page=profiles[UUID(uuidString:id)!]?.browser else { throw VaultFailure.invalid }
                    for _ in 0..<120 {
                        if !page.view.loading && page.view.address != nil { break }
                        try await Task.sleep(for:.milliseconds(100))
                    }
                    guard page.view.window == nil, page.view.address?.host == "mail.qq.com",
                          page.view.focusedFrame == nil else { throw VaultFailure.invalid }
                    try await runUI("await select('\(id)'); await run('open')")
                    guard current === page else { throw VaultFailure.invalid }
                }
                for _ in 0..<120 {
                    if !window.isKeyWindow || suggestions != nil || current?.view.focusedFrame != nil { break }
                    try await Task.sleep(for:.milliseconds(100))
                }
                if !window.isKeyWindow {
                    print("Returning to QQ test window after loading")
                    window.makeKeyAndOrderFront(nil)
                    NSApp.activate(ignoringOtherApps:true)
                }
                for _ in 0..<120 {
                    if suggestions != nil { break }
                    try await Task.sleep(for:.milliseconds(100))
                }
                try await checkMenu("fillLogin",automatic:true)
                guard window.isKeyWindow, current?.loginOrigin == "https://graph.qq.com",
                      suggestions?.firstAction == "fillLogin" else {
                    print("QQ menu missing",warm,window.isKeyWindow,current?.loginOrigin ?? "-",current?.view.preferQQPassword ?? false)
                    throw VaultFailure.invalid
                }
                try await runUI("if($('.webbar').dataset.origin!=='https://graph.qq.com')throw Error('wrong frame')")
                guard let frame = current?.view.focusedFrame else { throw VaultFailure.invalid }
                dismissSuggestions()
                frame.execute("document.querySelector('input[name=password][type=password]')?.focus()") { _ in }
                try await checkMenu("fillLogin",automatic:true)
                print("PASS: QQ Mail showed native menu automatically and on password focus, preloaded",warm)
            }
            return false
        case "public-menus":
            // Optional network check. Use a new ephemeral store per public page.
            // Only move focus, never choose a suggestion or submit a form.
            let list = ["github.com/login","claude.ai/login","www.namecheap.com/myaccount/login/",
                        "www.binance.com/en/login","kyfw.12306.cn/otn/resources/login.html",
                        "www.luogu.com.cn/auth/login","www.processon.com/login","www.shopify.com/login",
                        "www.npmjs.com/login","www.zhihu.com/signin","chat.deepseek.com/sign_in",
                        "www.todoist.com/auth/login","www.figma.com/login","accounts.google.com/"]
            for site in list {
                try await runUI("""
                    const r={id:uuid(),name:'Test',type:'account',user:'demo@example.test',pass:'fixture',url:'https://\(site)'}
                    db.items.push(r)
                    await run('account')
                    await select(r.id)
                    await openEntry(r)
                    """)
                guard let page = current?.view.subviews.first as? WKWebView else { throw VaultFailure.invalid }
                for _ in 0..<28 {
                    try await Task.sleep(for:.milliseconds(500))
                    let ready = try? await page.evaluateJavaScript("Array.from(document.querySelectorAll('input')).some(el=>['text','email','tel','password'].includes(el.type)&&el.getClientRects().length)")
                    if ready as? Bool == true { break }
                }
                try await Task.sleep(for:.milliseconds(1300))
                let initial = suggestions?.firstAction ?? "-"
                let control = try? await page.evaluateJavaScript("""
                    (()=>{
                      const field=Array.from(document.querySelectorAll('input')).find(el=>
                        ['text','email','tel','password'].includes(el.type)&&el.getClientRects().length&&
                        el.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false&&!el.disabled&&
                        !/search|keyword|搜索/i.test([el.id,el.name,el.placeholder].join(' ')))
                      if(!field)return 'no field'
                      if(document.activeElement===field)return 'autofocus'
                      field.focus()
                      return document.activeElement===field?'focus':'unfocused'
                    })()
                    """)
                try await Task.sleep(for:.milliseconds(600))
                let visible = try? await page.evaluateJavaScript("document.visibilityState")
                let shown = suggestions?.firstAction ?? "-"
                print("MENU",site,initial,control ?? "unknown",shown,visible ?? "-")
                try await runUI("await run('closeActiveTab')")
            }
            return false
        case "startup-setup":
            try await runUI("""
                for(const [type,count] of [['mail',8],['account',4],['project',3]]){
                    for(let i=0;i<count;i++)db.items.push({
                        id:uuid(),type,name:type+i,user:'个人',url:originURL+'/startup-'+type+i,
                        ...(type==='mail'&&i===5?{restore:false}:{})
                    })
                }
                await native('save',JSON.stringify(db))
                await render()
                for(const row of items().slice(0,7)){
                    await select(row.id)
                    await run('open')
                    if(row.name==='mail2')await run('details')
                    if(row.name==='mail6')await run('closeActiveTab')
                }
                await select(items()[0].id)
                for(const type of ['account','project']){
                    await run(type)
                    for(const row of items()){
                        await select(row.id)
                        await run('open')
                        if(row.name==='account1'){
                            await run('details')
                            await run('newTab')
                        }
                        if(row.name==='account2'){
                            await hideBrowser()
                            await run('details')
                        }
                        if(row.name==='account3')await run('closeActiveTab')
                    }
                }
                await run('account')
                await select(items().find(r=>r.name==='account2').id)
                if(webID||!$('.accountDetail')||!$('.tabName'))throw Error('details lost on account switch')
                await run('mail')
                """)
            try await expect("startup-mail0")
            return true
        case "startup-timing":
            // Every response takes one second independently. Compare the actual
            // load events across web processes without delaying the first page.
            try await expect("startup-mail0")
            let pages = profiles.values.compactMap(\.browser)
            guard pages.count == 12 else { throw VaultFailure.invalid }
            for _ in 0..<100 {
                if pages.allSatisfy({ !$0.view.loading }) { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            var times = [Double]()
            for page in pages {
                guard let web = page.view.subviews.first as? WKWebView, web.title == page.home.lastPathComponent,
                      let ready = try await web.evaluateJavaScript("window.readyAt") as? Double else { throw VaultFailure.invalid }
                times.append(ready)
            }
            print("12 pages with 1s response delay, first to last load event (ms):", times.max()! - times.min()!)
            return true
        case "startup-restore":
            // Keep the foreground and the first background mailbox waiting
            // for response headers until every other page is ready.
            let started = Date()
            for _ in 0..<80 {
                let ready = profiles.values.compactMap(\.browser).filter {
                    !$0.view.loading && $0.view.pageTitle == $0.home.lastPathComponent
                }
                if ready.count == 10 { break }
                try await Task.sleep(for:.milliseconds(100))
            }
            let pages = profiles.values.compactMap(\.browser)
            let waiting = pages.filter { $0.view.loading }.map { $0.home.lastPathComponent }.sorted()
            print("Startup pages",pages.count,"waiting",waiting,"after",Date().timeIntervalSince(started),"seconds from check")
            guard pages.count == 12, waiting == ["startup-mail0","startup-mail1"],
                  current?.home.lastPathComponent == "startup-mail0" else { throw VaultFailure.invalid }
            _ = try await URLSession.shared.data(from:URL(string:testOrigin+"/release-startup")!)
            try await expect("startup-mail0")
            for _ in 0..<50 {
                if pages.allSatisfy({ !$0.view.loading }) { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            try await runUI("""
                await run('account')
                if(current()?.name!=='account2'||webID||!$('.accountDetail')||!$('.tabName'))
                    throw Error('last account and its details were not restored')
                """)
            for page in pages {
                guard let web = page.view.subviews.first as? WKWebView, web.title == page.home.lastPathComponent,
                      !page.view.loading else { throw VaultFailure.invalid }
                _ = try await web.evaluateJavaScript("window.loadedBeforeSwitch=true")
                try await runUI("""
                    await run('\(page.kind.rawValue)')
                    await select('\(page.id.uuidString.lowercased())')
                    if(['account2','mail2'].includes(current().name)){
                        if(webID||!$('.'+section+'Detail')||!$('.tabName'))throw Error('details lost')
                        await run('open')
                    }
                    if(webID!==current().id)throw Error('site did not reopen')
                    """)
                guard current === page, !web.isLoading,
                      try await web.evaluateJavaScript("window.loadedBeforeSwitch") as? Bool == true
                else { throw VaultFailure.invalid }
            }
            try await runUI("""
                await run('mail')
                const legacy=items().find(row=>row.name==='mail5')
                if('restore' in legacy||!lastTab(legacy.id))throw Error('legacy preference blocked restore')
                for(const row of items().slice(6)){
                    await select(row.id)
                    if(webID||!$('.mailDetail')||$('.tabStrip'))throw Error('unexpected mailbox reopen')
                }
                """)
            guard current == nil, profiles.count == 12 else { throw VaultFailure.invalid }
            print("PASS: 12 documents ready before selection, legacy mailbox restored, details preserved, closed and unvisited pages excluded")
            return false
        case "memory":
            let accountID = UUID().uuidString.lowercased()
            let projectID = UUID().uuidString.lowercased()
            UserDefaults.standard.set([accountID:false,projectID:true],forKey:"openSites")
            try await runUI("""
                db.items=Array.from({length:5},(_,i)=>({id:uuid(),type:'mail',name:'Mail '+i,url:originURL+'/'}))
                for(const [type,id] of [['account','\(accountID)'],['project','\(projectID)']]){
                    db.items.push({id,type,name:type,user:'个人',url:originURL+'/'})
                }
                await render()
                for(const row of items().slice(0,4)){
                    await select(row.id)
                    await run('open')
                }
                await select(items()[0].id)
                await warmPages(await native('recentPages'))
                """)
            try await expect("signed out")
            // Dispatch completes before WebKit receives the background responses.
            for _ in 0..<100 {
                if profiles.values.allSatisfy({ $0.browser?.view.pageTitle == "signed out" && $0.browser?.view.loading == false }) { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            guard let first = current, let draft = first.view.subviews.first as? WKWebView,
                  let account = profiles[UUID(uuidString:accountID)!]?.browser,
                  let project = profiles[UUID(uuidString:projectID)!]?.browser,
                  account.view.pageTitle == "signed out", project.view.pageTitle == "signed out"
            else { throw VaultFailure.invalid }
            _ = try await draft.evaluateJavaScript("""
                const field=document.createElement('textarea')
                document.body.append(field)
                field.value='unfinished'
                field.dispatchEvent(new Event('input',{bubbles:true}))
                """)
            var pages = [first]
            for i in 1...4 {
                try await runUI("await select(items()[\(i)].id); if(!webID)await run('open')")
                try await expect("signed out")
                pages.append(current!)
            }
            visit("signin-password")
            try await expect("password")
            let released = { [weak web = current?.view.subviews.first] in web == nil }
            for (section,preloaded) in [("account",account),("project",project)] {
                try await runUI("""
                    await run('\(section)')
                    if(section==='account'){
                        if(webID||!$('.accountDetail')||!$('.tabName'))throw Error('expected details with a restored account tab')
                        await run('open')
                    }
                    """)
                guard current === preloaded, current?.view.loading == false else { throw VaultFailure.invalid }
                pages.append(preloaded)
                for _ in 0..<2 {
                    try await runUI("await openBrowser(current(),true,originURL+'/')")
                    try await expect("signed out")
                    pages.append(current!)
                }
            }
            guard pages.count == 11, pages.allSatisfy({ $0.view.subviews.first is WKWebView }) else { throw VaultFailure.invalid }
            let old = ProcessInfo.processInfo.systemUptime - 3600
            first.hiddenSince = old-1
            pages[4].hiddenSince = old
            handleMemoryPressure(.warning)
            try await Task.sleep(for:.milliseconds(200))
            guard pages.allSatisfy({ $0.view.subviews.first is WKWebView }) else { throw VaultFailure.invalid }
            print("PASS: 5 mail, 3 account, 3 project pages retained at warning pressure. Both preloads reused")
            handleMemoryPressure(.critical)
            for _ in 0..<100 {
                if released() { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            print("Released",released(),"sleeping",pages.compactMap { $0.view.sleepingURL?.path })
            guard released(), pages.filter({ $0.view.sleepingURL != nil }).count == 1,
                  pages[4].view.sleepingURL?.path == "/signin-password", current === pages.last,
                  first.view.subviews.first === draft,
                  try await draft.evaluateJavaScript("document.querySelector('textarea').value") as? String == "unfinished"
            else { throw VaultFailure.invalid }
            handleMemoryPressure(.normal)
            try await runUI("await run('mail')")
            try await expect("password")
            guard current === pages[4], current?.view.backAvailable == true else { throw VaultFailure.invalid }
            try await runUI("await run('back')")
            try await expect("signed out")
            print("PASS: simulated critical pressure spared drafts and recent pages, restored idle tab with history")
            return false
        case "sites":
            // Replace and close pending navigations within one event turn.
            // The fixture verifies that only the final GET arrived, exactly once.
            let obsolete = URL(string:testOrigin+"/obsolete")!
            let final = URL(string:testOrigin+"/first-load?fixture=1#fragment")!
            let probe = BrowserProfile(id:UUID(),kind:.preview)
            let cancelled = probe.open(obsolete,remember:false,tab:"cancel")
            cancelled.resume()
            probe.closeTab("cancel")
            let latest = probe.open(obsolete,remember:false)
            latest.resume()
            latest.navigate(final)
            latest.refresh()
            guard latest.view.displayAddress == final, latest.view.address == nil, latest.view.loading,
                  BrowserPreconnect.origin(for:final)?.absoluteString == testOrigin+"/",
                  BrowserPreconnect.origin(for:URL(string:"https://example.org:8443/a?b=c#d")!)?.absoluteString == "https://example.org:8443/",
                  BrowserPreconnect.origin(for:URL(string:"https://user@example.org/")!) == nil else { throw VaultFailure.invalid }
            for _ in 0..<100 {
                if !latest.view.loading { break }
                try await Task.sleep(for:.milliseconds(40))
            }
            guard latest.view.pageTitle == "first load", latest.view.address == final,
                  !latest.view.backAvailable, latest.view.subviews.count == 1 else { throw VaultFailure.invalid }
            probe.close()
            print("PASS: pending navigation replaced, no intermediate page in history")
            try await runUI("""
                const url=originURL+'/signin-both'
                db.items=[{id:uuid(),type:'account',name:'个人',platformName:'Demo',user:'demo@example.com',pass:'demo-test',url},
                          {id:uuid(),type:'account',name:'工作',platformName:'Demo',user:'other@example.com',pass:'other-test',url},
                          {id:uuid(),type:'project',name:'Project',user:'个人',url}]
                await native('save',JSON.stringify(db))
                await run('account')
                await run('loginAccount')
                if(!webID||!$('.webbar')||$('.engine')||$('#dialog')||!loginSummary()?.saved)throw Error('account page')
                """)
            try await expect("combined")
            guard let account = current, account.kind == .account,
                  account.view.subviews.first is WKWebView else { throw VaultFailure.invalid }
            try await Task.sleep(for:.milliseconds(200))
            try await checkMenu("fillLogin",click:true)
            guard let popup = suggestions else { throw VaultFailure.invalid }
            clickWindow(popup.convert(NSPoint(x:70,y:25),to:nil))
            try await expect("both filled")
            guard let original = account.view.subviews.first as? WKWebView else { throw VaultFailure.invalid }
            _ = try await original.evaluateJavaScript("localStorage.tabFixture='first'; document.title='草稿';")
            try await runUI("""
                if($('.webbar [data-act=copy],.webbar [data-act=browserOTP]'))throw Error('unexpected shortcuts')
                await select(items()[1].id)
                if(webID||!$('.accountDetail')||$('.tabName'))throw Error('new account detail')
                await select(items()[0].id)
                if(webID!==items()[0].id||$('.accountDetail'))throw Error('did not resume first account')
                """)
            try await expect("草稿")
            guard current === account else { throw VaultFailure.invalid }
            try await runUI("await select(items()[1].id); await run('open')")
            try await expect("combined")
            guard let other = current, other.id != account.id,
                  let otherWeb = other.view.subviews.first as? WKWebView,
                  try await otherWeb.evaluateJavaScript("localStorage.tabFixture || 'empty'") as? String == "empty"
            else { throw VaultFailure.invalid }
            try await runUI("""
                if($$('.tabName').length!==1||$('.tabStrip').textContent.includes('草稿'))throw Error('other tabs leaked')
                await select(items()[0].id)
                if(current().id!==items()[0].id||$('.selected').dataset.id!==webID)throw Error('selection mismatch')
                await run('newTab')
                if($$('.accountTab').length!==2||$$('.accountTab.active').length!==1)throw Error('tab count')
                if($('.tabURL').value||document.activeElement!==$('.tabURL')||$('.accountTab.active').textContent.trim()!=='新标签页')throw Error('expected empty address')
                """)
            guard current?.blank == true, current?.view.address == nil, current?.view.subviews.isEmpty == true, current?.view.loading == false else { throw VaultFailure.invalid }
            try await runUI("await run('home')")
            try await expect("combined")
            guard let second = current, second !== account, second.id == account.id, second.tab != account.tab,
                  let secondWeb = second.view.subviews.first as? WKWebView,
                  try await secondWeb.evaluateJavaScript("localStorage.tabFixture") as? String == "first"
            else { throw VaultFailure.invalid }
            _ = try await secondWeb.evaluateJavaScript("document.title='收件箱'")
            try await runUI("await select(items()[1].id); await select(items()[0].id)")
            try await expect("收件箱")
            guard current === second else { throw VaultFailure.invalid }
            try await runUI("""
                await run('details')
                await select(items()[1].id)
                if(webID!==items()[1].id||!$('.webbar'))throw Error('other account lost its page')
                await select(items()[0].id)
                if(webID||!$('.accountDetail')||$('.accountTab.active')||$$('.tabName').length!==2)
                    throw Error('account did not stay on details with both tabs open')
                await run('project')
                await run('account')
                if(current().id!==items()[0].id||webID||!$('.accountDetail')||$$('.tabName').length!==2)
                    throw Error('account details lost on module switch')
                """)
            guard current == nil else { throw VaultFailure.invalid }
            try await runUI("await run('switchTab',$$('.tabName')[1]); await select(items()[1].id); await select(items()[0].id)")
            try await expect("收件箱")
            guard current === second else { throw VaultFailure.invalid }
            for width in [1290,940] {
                window.setContentSize(NSSize(width:width,height:width==940 ? 620 : 836))
                try await Task.sleep(for:.milliseconds(230))
                try await runUI("""
                    const rect=s=>$(s).getBoundingClientRect()
                    const top=rect('.library').top
                    if(Math.abs(top-rect('.tabStrip').top)>1||rect('.webPage').top-top>80||rect('.webPage').top-rect('.webbar').bottom<5||
                       rect('.accountTab').bottom>rect('.webbar').top-4||
                       rect('.webbar').right>rect('main').right||rect('.webbar').scrollWidth>rect('.webbar').clientWidth+1)
                        throw Error('account controls misaligned')
                    """)
                let cfg = WKSnapshotConfiguration()
                cfg.rect = CGRect(x:0,y:0,width:width,height:110)
                cfg.snapshotWidth = NSNumber(value:Double(width)/2)
                let image = try await ui.takeSnapshot(configuration:cfg)
                let png = NSBitmapImageRep(data:image.tiffRepresentation!)!.representation(using:.png,properties:[:])!
                try png.write(to:URL(fileURLWithPath:".build/tabs-\(width).png"))
            }
            try await runUI("""
                await run('newTab')
                await run('closeActiveTab')
                if($$('.accountTab').length!==2||webID!==items()[0].id)throw Error('close active')
                await run('switchTab',$('.tabName'))
                await run('closeTab',$('.accountTab:not(.active) [data-act=closeTab]'))
                if($$('.accountTab').length!==1)throw Error('close inactive')
                """)
            try await expect("草稿")
            guard current === account, second.view.superview == nil,
                  try await original.evaluateJavaScript("document.querySelector('input[type=email]').value") as? String == "demo@example.com"
            else { throw VaultFailure.invalid }
            _ = try await original.evaluateJavaScript("""
                const link=document.createElement('a')
                link.href='/signin-password'
                link.target='_blank'
                document.body.append(link)
                link.click()
                """)
            try await expect("password")
            guard current !== account, current?.id == account.id else { throw VaultFailure.invalid }
            try await runUI("await run('closeActiveTab')")
            try await expect("草稿")
            visit("signin-auto")
            try await expect("autofocus")
            try await checkMenu("fillLogin",automatic:true)
            guard let autoMenu = suggestions,
                  try await original.evaluateJavaScript("Array.from(document.querySelectorAll('input')).every(el=>!el.value)") as? Bool == true
            else { throw VaultFailure.invalid }
            clickWindow(autoMenu.convert(NSPoint(x:70,y:25),to:nil))
            try await expect("automatic suggestion chosen")
            visit("login/conflict")
            try await expect("autofocus")
            try await checkMenu("reviewPassword",automatic:true)
            guard let conflictMenu = suggestions else { throw VaultFailure.invalid }
            clickWindow(conflictMenu.convert(NSPoint(x:70,y:25),to:nil))
            try await Task.sleep(for:.milliseconds(300))
            guard let warning = window.attachedSheet,
                  try await original.evaluateJavaScript("Array.from(document.querySelectorAll('input')).every(el=>!el.value)") as? Bool == true
            else { throw VaultFailure.invalid }
            window.endSheet(warning,returnCode:.alertSecondButtonReturn)
            try await expect("automatic suggestion chosen")
            print("PASS: conflicting password hint requires separate one-time confirmation")
            visit("signin-frame")
            try await expect("framed")
            try await checkMenu("fillLogin",automatic:true)
            guard let frameMenu = suggestions else { throw VaultFailure.invalid }
            clickWindow(frameMenu.convert(NSPoint(x:70,y:25),to:nil))
            try await expect("frame chosen")
            visit("signin-late")
            try await expect("late component")
            try await checkMenu("fillLogin",automatic:true)
            account.view.focusPage()
            let esc = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,
                                      windowNumber:window.windowNumber,context:nil,characters:"\u{1b}",charactersIgnoringModifiers:"\u{1b}",isARepeat:false,keyCode:53)!
            NSApp.sendEvent(esc)
            _ = try await original.evaluateJavaScript("document.querySelector('input').placeholder='Email'")
            try await Task.sleep(for:.milliseconds(1100))
            guard suggestions == nil else { throw VaultFailure.invalid }
            _ = try await original.evaluateJavaScript("document.activeElement.blur(); document.querySelector('input').focus()")
            try await checkMenu("fillLogin",automatic:true)
            _ = try await original.evaluateJavaScript("document.activeElement.blur()")
            try await Task.sleep(for:.milliseconds(130))
            guard suggestions == nil else { throw VaultFailure.invalid }
            print("PASS: automatic focus, delayed field, dismissal and blur")
            _ = try await original.evaluateJavaScript("""
                document.body.innerHTML='<form class="login-form"><input name="username"><button>登录</button></form>'
                const who=document.querySelector('input')
                who.focus()
                """)
            try await checkMenu("fillLogin",automatic:true)
            let beforeRoute = suggestionGeneration
            _ = try await original.evaluateJavaScript("history.replaceState(null,'','/signin-late?step=next')")
            try await Task.sleep(for:.milliseconds(150))
            try await checkMenu("fillLogin",automatic:true)
            guard suggestionGeneration > beforeRoute else { throw VaultFailure.invalid }
            _ = try await original.evaluateJavaScript("who.value='x';who.dispatchEvent(new Event('input',{bubbles:true}))")
            try await Task.sleep(for:.milliseconds(100))
            guard suggestions == nil else { throw VaultFailure.invalid }
            _ = try await original.evaluateJavaScript("who.value='';who.dispatchEvent(new Event('input',{bubbles:true}))")
            try await checkMenu("fillLogin",automatic:true)
            _ = try await original.evaluateJavaScript("""
                document.body.innerHTML='<div class="login-panel" style="opacity:0"><input type="email"><button>登录</button></div>'
                document.querySelector('input').focus()
                """)
            try await Task.sleep(for:.milliseconds(1800))
            guard suggestions == nil else { throw VaultFailure.invalid }
            _ = try await original.evaluateJavaScript("document.querySelector('.login-panel').style.opacity='1'")
            try await checkMenu("fillLogin",automatic:true)
            print("PASS: route, cleared input and delayed animated dialog")
            visit("signin-email-first")
            try await expect("continue")
            try await checkMenu("fillLogin",click:true)
            guard let emailPopup = suggestions else { throw VaultFailure.invalid }
            clickWindow(emailPopup.convert(NSPoint(x:70,y:25),to:nil))
            try await expect("email only filled")
            visit("signin-both")
            try await expect("combined")
            print("PASS: tab navigation, account selection, draft, shared and isolated storage, compact and wide layouts")
            try await runUI("""
                const r={id:uuid(),type:'account',name:'SSO',user:'demo@example.com',pass:'demo-test',url:'https://saved.example/login'}
                db.items.push(r)
                await native('save',JSON.stringify(db))
                await select(r.id)
                await openBrowser(r,true,originURL+'/signin-auto')
                """)
            try await expect("autofocus")
            try await checkMenu("reviewLogin",automatic:true)
            guard let redirect = current, let target = redirect.loginTarget, redirect.loginOrigin == nil,
                  let redirectWeb = redirect.view.subviews.first as? WKWebView else { throw VaultFailure.invalid }
            try await runUI("""
                let blocked=false
                try{await native('fillLogin',webID,{origin:originURL,tab:lastTab(webID).id})}catch{blocked=true}
                if(!blocked)throw Error('unreviewed destination')
                """)
            guard let review = suggestions else { throw VaultFailure.invalid }
            clickWindow(review.convert(NSPoint(x:70,y:25),to:nil))
            try await Task.sleep(for:.milliseconds(300))
            guard let sheet = window.attachedSheet else { throw VaultFailure.invalid }
            window.endSheet(sheet,returnCode:.alertSecondButtonReturn)
            try await checkMenu("fillLogin",automatic:true)
            guard redirect.loginOrigin == target.recipient, let approved = suggestions,
                  try await redirectWeb.evaluateJavaScript("Array.from(document.querySelectorAll('input')).every(el=>!el.value)") as? Bool == true
            else { throw VaultFailure.invalid }
            clickWindow(approved.convert(NSPoint(x:70,y:25),to:nil))
            try await expect("automatic suggestion chosen")
            try await runUI("await openBrowser(current(),true,originURL+'/signin-auto')")
            try await expect("autofocus")
            try await checkMenu("reviewLogin",automatic:true)
            guard current !== redirect, current?.loginOrigin == nil else { throw VaultFailure.invalid }
            try await runUI("""
                await run('closeActiveTab')
                await run('closeActiveTab')
                db.items.pop()
                await select(items()[0].id)
                """)
            guard current === account else { throw VaultFailure.invalid }
            print("PASS: other login host requires review and explicit choice, authorization scoped to one tab")
            try await runUI("""
                db.accountAutofill=false
                await native('save',JSON.stringify(db))
                if(!loginSummary()?.saved)throw Error('legacy preference disabled suggestions')
                await run('details')
                if(webID||!$('.accountDetail'))throw Error('return to details')
                await run('open')
                """)
            guard current === account else { throw VaultFailure.invalid }
            visit("signin-auto")
            try await expect("autofocus")
            try await checkMenu("fillLogin",automatic:true)
            guard let legacyMenu = suggestions else { throw VaultFailure.invalid }
            clickWindow(legacyMenu.convert(NSPoint(x:70,y:25),to:nil))
            try await expect("automatic suggestion chosen")
            print("PASS: legacy disabled preference no longer blocks login suggestions or filling")
            visit("signin-both")
            try await expect("combined")
            try await runUI("""
                await run('project')
                await run('open')
                if(!webID||loginSummary()||$('.tabDetails').textContent!=='项目详情'||$$('.tabName').length!==1)throw Error('project isolation')
                await run('newTab')
                if(!lastTab(webID).blank||$('.tabURL').value||$$('.tabName').length!==2)throw Error('project blank tab')
                await run('closeActiveTab')
                """)
            try await expect("combined")
            guard current?.kind == .project, current?.loginOrigin == nil,
                  current?.view.subviews.first is WKWebView else { throw VaultFailure.invalid }
            try await runUI("""
                await run('details')
                await run('account')
                await run('edit')
                $('#name').value='Unsaved draft'
                await previewWebsite(originURL+'/')
                """)
            try await expect("signed out")
            guard current?.kind == .preview, current?.loginOrigin == nil,
                  current?.view.subviews.first is WKWebView else { throw VaultFailure.invalid }
            try await runUI("""
                await run('details')
                if(webID||$('#name').value!=='Unsaved draft')throw Error('draft lost')
                await run('close')
                await run('open')
                """)
            guard current === account, account.view.subviews.count == 1 else { throw VaultFailure.invalid }
            try await runUI("await openBrowser(current(),true,originURL+'/retry')")
            guard let retryPage = current, retryPage.view.subviews.count == 1,
                  retryPage.view.subviews.first is WKWebView,
                  retryPage.view.loading else { print("Unexpected view over the loading page"); throw VaultFailure.invalid }
            let backgroundMail = UUID().uuidString.lowercased()
            var open = UserDefaults.standard.dictionary(forKey:"openSites") ?? [:]
            open[backgroundMail] = true
            UserDefaults.standard.set(open,forKey:"openSites")
            try await runUI("await native('warmPage','\(backgroundMail)',{kind:'mail',url:originURL+'/'})")
            guard profiles[UUID(uuidString:backgroundMail)!] != nil else { throw VaultFailure.invalid }
            for _ in 0..<100 {
                if retryPage.view.failedURL != nil { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            guard retryPage.view.failedURL?.path == "/retry",
                  let error = retryPage.view.subviews.last as? BrowserFailureView else {
                print("Missing failure status", retryPage.view.pageTitle ?? "",retryPage.view.loading)
                throw VaultFailure.invalid
            }
            error.layoutSubtreeIfNeeded()
            let buttons = error.subviews.first?.subviews.last?.subviews.compactMap { $0 as? NSButton }
            guard let buttons, buttons.map(\.title) == ["重试","在外部浏览器打开"],
                  buttons.allSatisfy({ $0.visibleRect.width > 0 && $0.action != nil }) else { throw VaultFailure.invalid }
            _ = try await URLSession.shared.data(from:URL(string:testOrigin+"/retry-ready")!)
            buttons[0].performClick(nil)
            try await expect("retry succeeded")
            guard current === retryPage, retryPage.view.subviews.count == 1 else { throw VaultFailure.invalid }
            try await runUI("await run('closeActiveTab')")
            guard current === account, account.view.subviews.count == 1 else { throw VaultFailure.invalid }
            print("PASS: opening, concurrent preload, connection failure, same-tab retry and warm return")
            try await runUI("""
                await run('closeActiveTab')
                if(webID||!$('.accountDetail')||$('.tabStrip'))throw Error('last tab')
                """)
            guard current == nil else { throw VaultFailure.invalid }
            try await runUI("""
                await run('open')
                for(let i=0;i<5;i++)await run('newTab')
                const strip=$('.tabList'),active=$('.accountTab.active')
                if(strip.scrollWidth<=strip.clientWidth||active.getBoundingClientRect().right>strip.getBoundingClientRect().right+1)
                    throw Error('tab overflow')
                await run('editAddress')
                const input=$('.tabURL')
                if(input.hidden||input.value)throw Error('address field')
                input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
                if(!input.hidden)throw Error('address escape')
                await native('navigate',webID,{tab:lastTab(webID).id,url:originURL+'/signin-password'})
                """)
            try await expect("password")
            try await runUI("""
                await run('details')
                while($('.tabStrip'))await run('closeTab',$('[data-act=closeTab]'))
                if(webID||$('.detailBody')||!$('.accountDetail'))throw Error('close from details')
                """)
            guard profiles[account.id] == nil else { throw VaultFailure.invalid }
            try await runUI("""
                db.items.unshift({id:uuid(),type:'mail',name:'Mail',url:originURL+'/'})
                await run('mail')
                if(webID||!$('.mailDetail'))throw Error('unvisited mailbox should show details')
                await run('open')
                """)
            try await expect("signed out")
            let inbox = current
            try await runUI("""
                if($('.tabDetails').textContent!=='邮箱详情'||$$('.tabName').length!==1)throw Error('mail tabs')
                await run('newTab')
                if(!lastTab(webID).blank||$('.tabURL').value||$$('.tabName').length!==2)throw Error('mail blank tab')
                await run('project')
                if($$('.tabName').length!==1)throw Error('project tab count changed')
                await run('mail')
                if($$('.tabName').length!==2||!lastTab(webID).blank)throw Error('mail tab not preserved')
                await run('closeActiveTab')
                """)
            guard current === inbox else { throw VaultFailure.invalid }
            print("PASS: account tab overflow, address editing, detail view, project and preview")
            return false
        case "scroll":
            try await runUI("await addMailbox(originURL+'/scroll')")
            try await expect("native ready")
            guard let web = current?.view.subviews.first as? WKWebView,
                  let scale = try await web.evaluateJavaScript("devicePixelRatio") as? NSNumber,
                  scale.doubleValue == window.backingScaleFactor else { print("Unexpected web view or scale"); throw VaultFailure.invalid }
            let point = web.convert(NSPoint(x:32,y:web.isFlipped ? 32 : web.bounds.height-32),to:nil)
            guard let surface = window.contentView?.hitTest(point), surface.isDescendant(of:web) else { print("Missed target",point); throw VaultFailure.invalid }
            var times:[Double] = []
            for index in 1...24 {
                try await Task.sleep(for:.milliseconds(40+index%7))
                let start = CACurrentMediaTime()
                surface.mouseDown(with:mouseEvent(.leftMouseDown,point))
                surface.mouseUp(with:mouseEvent(.leftMouseUp,point))
                let target = "clicked "+String(index)
                for _ in 0..<250 {
                    if web.title == target { break }
                    try await Task.sleep(for:.milliseconds(1))
                }
                guard web.title == target else { print("Missed click",target,web.title ?? "",point,web.isFlipped); throw VaultFailure.invalid }
                times.append((CACurrentMediaTime()-start)*1000)
            }
            times.sort()
            print("Native WebKit",web.bounds.size,"backing",web.convertToBacking(web.bounds).size,"scale",scale)
            print("Input to document title update ms, median",times[12],"p95",times[22])
            return false
        case "mail-sync":
            func enterFixture(_ selector:String,_ value:String) async throws {
                guard let web = current?.view.subviews.first as? WKWebView,
                      web.url?.absoluteString.hasPrefix(testOrigin+"/signin") == true else { throw VaultFailure.invalid }
                let _:Any? = try await withCheckedThrowingContinuation { continuation in
                    web.callAsyncJavaScript("""
                        const field=document.querySelector(selector)
                        field.focus()
                        field.value=value
                        field.dispatchEvent(new Event('input',{bubbles:true}))
                        """,arguments:["selector":selector,"value":value],in:nil,in:.page) { continuation.resume(with:$0) }
                }
            }
            try await runUI("""
                providers.Gmail=originURL+'/'
                await addMailbox(providers.Gmail,'manual@example.com','previous-test')
                """)
            try await expect("signed out")
            visit("inbox")
            try await expect("Inbox - other@example.com - Gmail")
            visit("signin")
            try await expect("sign in")
            try await enterFixture("input[type=email]","other@example.com")
            visit("signin-other-account")
            try await expect("another account")
            try await checkMenu(nil,automatic:true)
            try await enterFixture("input[type=password]","invalid-test")
            try await expect("wrong credentials")
            try await runUI("""
                if(current().user!=='manual@example.com'||current().pass!=='previous-test')throw Error('passive title or failed login replaced credentials')
                """)
            try await enterFixture("input[type=password]","demo-test")
            try await expect("other account password filled")
            guard let inbox = current?.view else { throw VaultFailure.invalid }
            let start = CACurrentMediaTime()
            visit("inbox?slow")
            for _ in 0..<300 {
                if inbox.pageTitle == "Inbox - other@example.com - Gmail" { break }
                try await Task.sleep(for:.milliseconds(10))
            }
            guard inbox.pageTitle == "Inbox - other@example.com - Gmail", inbox.loading else {
                print("Expected the inbox title while the image was loading")
                throw VaultFailure.invalid
            }
            let titled = CACurrentMediaTime()
            try await runUI("""
                await run('details')
                for(let i=0;i<1200&&(busy||$('.selected b').textContent!=='other');i++)await new Promise(r=>setTimeout(r,10))
                if(current().user!=='other@example.com'||current().pass||$('.selected b').textContent!=='other'||
                   !$('.mailDetail').textContent.includes('other@example.com'))throw Error('inbox identity missing')
                """)
            let synced = CACurrentMediaTime()
            print("Inbox title after",Int((titled-start)*1000),"ms, list and details after",Int((synced-start)*1000),"ms, loading:",inbox.loading)
            guard inbox.loading, synced-titled < 1.5 else { throw VaultFailure.invalid }
            try await runUI("""
                await addMailbox(providers.Gmail,'placeholder@example.com')
                """)
            try await expect("signed out")
            visit("signin-both")
            try await expect("combined")
            try await enterFixture("input[type=email]","other@example.com")
            guard let combined = current?.view.subviews.first as? WKWebView else { throw VaultFailure.invalid }
            _ = try await combined.evaluateJavaScript("document.querySelector('input[type=password]').focus()")
            try await checkMenu(nil,automatic:true)
            try await checkMenu(nil)
            try await enterFixture("input[type=password]","mock-test")
            try await runUI("if(current().user!=='placeholder@example.com')throw Error('login still pending')")
            visit("inbox")
            try await expect("Inbox - other@example.com - Gmail")
            try await runUI("""
                for(let i=0;i<50&&(busy||current().user!=='other@example.com');i++)await new Promise(r=>setTimeout(r,30))
                if(current().user!=='other@example.com'||$('.selected b').textContent!=='other'||current().pass)throw Error('combined login identity')
                const [saved,other]=JSON.parse(await native('load')).items
                if(saved.id!==webID||saved.user!=='other@example.com'||saved.pass||other.pass||
                   loginSummary().user!==saved.user||loginSummary().saved)throw Error('mail sync failed')
                """)
            visit("signin")
            try await expect("sign in")
            try await checkMenu("fillLogin",automatic:true)
            visit("signin-other-account")
            try await expect("another account")
            try await checkMenu(nil,automatic:true)
            visit("signin-password")
            try await expect("password")
            try await checkMenu(nil,automatic:true)
            print("PASS: silent mailbox switch, no password prompts, username suggestion preserved")
            return false
        case "setup":
            try await runUI("await addMailbox(originURL+'/')")
            try await expect("signed out")
            visit("signin")
            try await expect("sign in")
            try await checkMenu("prepareLogin",automatic:true)
            try await runUI("if ($('[data-act=back]').disabled) throw Error('back unavailable'); await run('back')")
            try await expect("signed out")
            try await runUI("if ($('[data-act=forward]').disabled) throw Error('forward unavailable'); await run('forward')")
            try await expect("sign in")
            try await checkMenu("prepareLogin")
            dismissSuggestions()
            try await runUI("""
                await run('prepareLogin')
                $('#user').value='demo@example.com'
                $('#pass').value='demo-test'
                await run('submit')
                const stored=JSON.parse(await native('load')).items[0]
                if(stored.id!==webID||stored.user!=='demo@example.com'||stored.pass!=='demo-test')throw Error('save before login')
                await run('edit')
                if($('#user').value!==stored.user||$('#pass').value!==stored.pass)throw Error('editor not synchronized')
                await run('close')
                """)
            try await expect("username filled")
            visit("signin-otp")
            try await expect("OTP")
            try await checkMenu(nil)
            try await runUI("""
                if(await fillLogin(current(),originURL)!==0)throw Error('filled OTP')
                """)
            visit("signin-proof")
            try await expect("verify")
            try await checkMenu(nil,click:true)
            try await runUI("await run('fillLogin'); if ($('.loginBar')) throw Error('old bar')")
            let page = current!.view
            try await Task.sleep(for:.milliseconds(120))
            print("Web focus",String(describing:window.firstResponder?.className))
            guard let responder = window.firstResponder as? NSView, responder.isDescendant(of:page) else {
                throw VaultFailure.invalid
            }
            for type in [NSEvent.EventType.keyDown,.keyUp] {
                let letter = NSEvent.keyEvent(with:type,location:.zero,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,
                                             windowNumber:window.windowNumber,context:nil,characters:"a",charactersIgnoringModifiers:"a",isARepeat:false,keyCode:0)!
                NSApp.sendEvent(letter)
            }
            try await expect("typed manually")
            visit("signin-password")
            try await expect("password")
            try await checkMenu("fillLogin")
            dismissSuggestions()
            try await runUI("""
                if(await fillLogin(current(),originURL)!==2)throw Error('password step')
                """)
            try await expect("password filled")
            visit("signin-other-account")
            try await expect("another account")
            try await checkMenu("fillLogin")
            for answer in [NSApplication.ModalResponse.alertFirstButtonReturn,.alertSecondButtonReturn] {
                try await runUI("window.mismatchedFill=fillLogin(current(),originURL)")
                for _ in 0..<20 {
                    if window.attachedSheet != nil { break }
                    try await Task.sleep(for:.milliseconds(25))
                }
                guard let sheet = window.attachedSheet, current?.view.pageTitle == "another account" else {
                    print("Expected account mismatch prompt before any fill")
                    throw VaultFailure.invalid
                }
                window.endSheet(sheet,returnCode:answer)
                if answer == .alertFirstButtonReturn {
                    try await runUI("if(await window.mismatchedFill!=null)throw Error('cancelled fill returned a result')")
                    guard current?.view.pageTitle == "another account" else { throw VaultFailure.invalid }
                } else {
                    try await runUI("if(await window.mismatchedFill!==2)throw Error('mismatch confirmation did not fill the password')")
                }
            }
            try await expect("other account password filled")
            visit("preference")
            try await expect("preferences ok")
            try await runUI("""
                const id=webID
                receive('mailIdentity',{id,account:'different@example.com'})
                if(current().user!=='demo@example.com'||current().pass!=='demo-test')throw Error('detected identity changed saved login')
                let blocked=false
                try { await native('fillLogin',id,{origin:originURL,user:'demo@example.com',password:'demo-test'}) } catch { blocked=true }
                if(!blocked)throw Error('fill outside login')
                """)
            visit("A")
            try await expect("inbox A A")
            visit("sent")
            try await expect("sent A A")
            try await runUI("""
                providers['测试邮箱']=originURL+'/'
                await run('new')
                $('.provider[data-id="测试邮箱"]').click()
                if (webID || items().length!==1) throw Error('premature creation')
                $('#user').value='new@example.com'
                $('#pass').value='new-test'
                $('#dialog').requestSubmit()
                while(busy)await new Promise(resolve=>setTimeout(resolve,10))
                if (!loginSummary()?.saved) throw Error('missing first login')
                """)
            try await expect("signed out")
            visit("signin-new")
            try await expect("combined")
            try await checkMenu("fillLogin",click:true)
            guard let firstMenu = suggestions else { throw VaultFailure.invalid }
            clickWindow(firstMenu.convert(NSPoint(x:70,y:25),to:nil))
            try await expect("both filled")
            visit("B")
            try await expect("inbox B B")
            visit("archive")
            try await expect("archive B B")
            try await runUI("await addMailbox(originURL+'/')")
            try await expect("signed out")
            visit("C")
            try await expect("inbox C C")
            let active = current
            NSWorkspace.shared.notificationCenter.post(name:NSWorkspace.willSleepNotification,object:NSWorkspace.shared)
            NSWorkspace.shared.notificationCenter.post(name:NSWorkspace.didWakeNotification,object:NSWorkspace.shared)
            guard current === active else { throw VaultFailure.invalid }
            try await runUI("if (webID !== current()?.id || !$('.webbar')) throw Error('mailbox lost after wake')")
            print("Sleep and wake preserved the active mailbox")
            window.performClose(nil)
            guard !window.isVisible else { throw VaultFailure.invalid }
            _ = applicationShouldHandleReopen(NSApp,hasVisibleWindows:false)
            guard window.isVisible, active === current else { throw VaultFailure.invalid }
            current?.view.refreshPage()
            try await Task.sleep(for:.milliseconds(200))
            try await expect("inbox C C")
            print("Window reopened with the same session-only mailbox")
            try await runUI("select(items()[2].id)")
            try await expect("sent A A")
            // Simulate a previous release that exited with all workspace restrictions enabled.
            UserDefaults.standard.set(true,forKey:"locked")
            UserDefaults.standard.set(true,forKey:"lockOnLaunch")
            UserDefaults.standard.set(1,forKey:"idle")
            return true
        case "restore":
            try await expect("sent A A")
            for key in ["locked","lockOnLaunch","idle"] {
                precondition(UserDefaults.standard.object(forKey:key) == nil)
            }
            print("Workspace opened directly and obsolete preferences are absent")
            try await runUI("""
                if(current().pass!=='demo-test'||current().user!=='demo@example.com'||items()[0].pass||items()[1].pass!=='new-test'||items()[1].user!=='new@example.com')throw Error('login isolation')
                """)
            for _ in 0..<100 {
                if profiles.count == 3 && profiles.values.allSatisfy({ $0.browser?.view.loading == false && $0.browser?.view.pageTitle != nil }) { break }
                try await Task.sleep(for:.milliseconds(100))
            }
            let titles = profiles.values.compactMap { $0.browser?.view.pageTitle }.sorted()
            print("Before selecting any other mailbox:",titles)
            guard titles == ["archive B B","sent A A","signed out"], current?.view.pageTitle == "sent A A" else { throw VaultFailure.invalid }
            let loaded = profiles.values.compactMap { $0.browser?.view }
            let start = Date()
            for n in 0..<30 {
                try await runUI("await select(items()[\(n % 2 == 0 ? 1 : 2)].id)")
                guard let view = current?.view, !view.loading,
                      view.pageTitle == (n % 2 == 0 ? "archive B B" : "sent A A"),
                      loaded.contains(where: { $0 === view }),
                      loaded.filter({$0.superview != nil && !$0.isHidden}).count == 1 else { throw VaultFailure.invalid }
            }
            print("30 warm switches, no new views. Native selection round trip, ms per switch",Date().timeIntervalSince(start)*1000/30)
            let archive = profiles.values.first { $0.browser?.view.pageTitle == "archive B B" }?.browser
            try await runUI("select(items()[0].id)")
            try await expect("signed out")
            print("After Quit only the temporary session ended")
            try await runUI("await run('details');await run('delete');await run('deleteItem')")
            try await runUI("select(items()[0].id)")
            try await expect("archive B B")
            guard current === archive else { throw VaultFailure.invalid }
            try await runUI("providers['测试邮箱']=originURL+'/';await run('edit');if ($('#engine')) throw Error('obsolete engine selector');await run('submit')")
            guard current === archive else { throw VaultFailure.invalid }
            // Recreated views must still use their own stores on a shared origin.
            hideBrowser()
            for profile in profiles.values { profile.close() }
            try await runUI("resumeBrowser()")
            try await expect("archive B B")
            guard let oldID = current?.id else { throw VaultFailure.invalid }
            try await runUI("""
                await run('edit')
                const reset=$('#dialog [data-act=confirmMailReset]')
                if(reset?.textContent!=='清除登录状态')throw Error('missing mailbox reset')
                reset.click()
                if($('#dialog h2').textContent!=='重新登录')throw Error('reset confirmation missing')
                await run('close')
                """)
            try await expect("archive B B")
            guard current?.id == oldID else { throw VaultFailure.invalid }
            try await runUI("""
                const old=current().id
                await run('edit')
                $('#user').value='draft@example.com'
                $('#pass').value='draft'
                await run('confirmMailReset')
                await run('resetMailLogin')
                const fresh=current()
                const stored=JSON.parse(await native('load')).items.find(item=>item.id===fresh.id)
                if(fresh.id===old||webID!==fresh.id||tabsFor(old).length||tabsFor(fresh.id).length!==1||
                   stored?.user!=='new@example.com'||stored.pass!=='new-test')throw Error('reset lost saved login or reused tabs')
                """)
            try await expect("signed out")
            guard let fresh = current, fresh.id != oldID, profiles[oldID] == nil,
                  environments.entries[fresh.id]?.store == fresh.id, fresh.view.address?.absoluteString == testOrigin+"/"
            else { throw VaultFailure.invalid }
            try await runUI("select(items()[1].id)")
            try await expect("sent A A")
            visit("signin-both")
            try await expect("combined")
            try await checkMenu("fillLogin",click:true)
            guard let popup = suggestions else { throw VaultFailure.invalid }
            if let bitmap = popup.bitmapImageRepForCachingDisplay(in:popup.bounds) {
                popup.cacheDisplay(in:popup.bounds,to:bitmap)
                try bitmap.representation(using:.png,properties:[:])?.write(to:URL(fileURLWithPath:".build/suggestions.png"))
            }
            let pt = popup.convert(NSPoint(x:70,y:25),to:nil)
            guard window.contentView?.hitTest(pt) === popup else { throw VaultFailure.invalid }
            clickWindow(pt)
            print("Menu dismissed",suggestions == nil)
            try await expect("both filled")
            try await runUI("if(current().pass!=='demo-test')throw Error('lost saved password')")
            visit("logout")
            try await expect("signed out")
            // Also exercise quitting immediately after closing the very tab
            // that just removed its persistent cookie.
            if ProcessInfo.processInfo.environment["NOOK_CLOSE_LOGOUT"] != "1" {
                try await runUI("await select(items()[0].id)")
            }
            try await runUI("await run('closeActiveTab')")
            return true
        default:
            guard current == nil, profiles.count == 1 else { throw VaultFailure.invalid }
            let closedLogout = ProcessInfo.processInfo.environment["NOOK_CLOSE_LOGOUT"] == "1"
            try await runUI("""
                if(current()?.user!=='\(closedLogout ? "demo" : "new")@example.com'||webID||!$('.mailDetail')||$('.tabStrip'))throw Error('closed mailbox not restored to details')
                await run('open')
                """)
            try await expect("signed out")
            guard profiles.count == 2 else { throw VaultFailure.invalid }
            try await runUI("select(items()[\(closedLogout ? 0 : 1)].id)")
            try await expect("signed out")
            guard profiles.count == 2 else { throw VaultFailure.invalid }
            return false
        }
    }
}

extension App {
    // Simulate the QQ Connect document locally, without external resources.
    // The fixture supplies only the parent/referrer normally set by the iframe.
    private func checkQQMailForm() async throws {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let page = WKWebView(frame:window.contentView!.bounds,configuration:config)
        window.contentView!.addSubview(page)
        defer { page.removeFromSuperview() }
        let url = URL(string:"https://graph.qq.com/connect/?appid=102013353&redirect_uri=https%3A%2F%2Fwx.mail.qq.com%2Flist%2Freadtemplate")!
        page.loadSimulatedRequest(URLRequest(url:url),responseHTML:"""
            <!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'">
            <button type="button">一键登录</button>
            <button type="button" class="login-mode-switcher__item">扫码登录</button>
            <button type="button" class="login-mode-switcher__item" id="mode">账密登录</button>
            """)
        for _ in 0..<100 {
            if page.url == url && !page.isLoading { break }
            try await Task.sleep(for:.milliseconds(30))
        }
        window.makeFirstResponder(page)
        let mode = try String(contentsOf:Bundle.main.url(forResource:"qq-mail",withExtension:"js")!,encoding:.utf8)
        let script = """
            const top={},parent=top
            Object.defineProperty(document,'referrer',{value:'https://mail.qq.com/'})
            const fill=\(BrowserView.fields)
            const install=\(mode)
            const events=[]
            for(const type of ['click','submit'])document.addEventListener(type,e=>events.push(e.target.id||type))
            document.querySelector('#mode').onclick=()=>queueMicrotask(()=>{
              document.body.innerHTML='<div class="password-login-panel"><div class="password-login-panel__fields">'+
                '<div class="password-login-panel__account"><div class="login-input"><input type="text" name="qq" autocomplete="off" placeholder="请输入QQ号"></div></div>'+
                '<div class="login-input"><input type="password" name="password" autocomplete="current-password"></div><button>忘记密码</button></div>'+
                '<input type="checkbox"><button>登录</button></div>'
            })
            install(signal=>events.push(signal))
            if(events.join()!=='qqMode'||!nookShowQQPassword())throw Error('mode')
            await new Promise(resolve=>setTimeout(resolve,80))
            const [id,secret,agree]=document.querySelectorAll('input')
            const run=(user='123456789@qq.com')=>fill(location.origin,user,'fixture',false,false,'',true)
            const inspect=()=>fill(location.origin,'','',true,false,'',true)?.[0]
            if(document.activeElement!==id||inspect()!==1||id.value||secret.value)throw Error('autofocus')
            secret.focus()
            if(inspect()!==2||run('alias@qq.com')||run('123456789@other.test'))throw Error('number only')
            id.value='987654321'
            if(run()||secret.value)throw Error('other account')
            id.value=''
            const original=location.href
            for(const bad of [original.replace('102013353','999'),original.replace('wx.mail.qq.com','other.test'),
                              original+'&appid=102013353',original.replace('/connect/','/other/')]){
              history.replaceState(null,'',bad)
              if(inspect()||run()||id.value||secret.value)throw Error('untrusted QQ destination')
            }
            history.replaceState(null,'',original)
            if(run()!==3||id.value!=='123456789'||secret.value!=='fixture')throw Error('paired fill')
            if(agree.checked||events.join()!=='qqMode,mode'||nookShowQQPassword())throw Error('unexpected action')
            return true
            """
        let result:Any? = try await withCheckedThrowingContinuation { continuation in
            page.callAsyncJavaScript(script,arguments:[:],in:nil,in:.defaultClient) { continuation.resume(with:$0) }
        }
        guard result as? Bool == true else { throw VaultFailure.invalid }
        print("PASS: simulated QQ Mail mode, QQ number and password, destination checks, no consent or submission")
    }

    private func checkMailIdentity() {
        let site = URL(string:"https://example.org/login")!
        precondition(LoginDestination.origin(home:site,page:URL(string:"https://example.org/signin")) == "https://example.org")
        precondition(LoginDestination.accountOrigin(home:site,page:URL(string:"https://example.org:443/signin")) == "https://example.org")
        for destination in ["http://example.org/","https://other.example.org/","https://example.org:8443/","https://example.org@other.org/"] {
            precondition(LoginDestination.accountOrigin(home:site,page:URL(string:destination)) == nil)
            precondition(LoginDestination.origin(home:site,page:URL(string:destination)) == nil)
        }
        let origin = LoginTarget(url:site,frame:nil)!
        let embedded = LoginTarget(url:site,frame:"https://auth.example.org")!
        precondition(origin != embedded && embedded.origins == ["https://example.org","https://auth.example.org"])
        precondition(embedded != LoginTarget(url:URL(string:"https://other.example.org"),frame:embedded.frame))
        for frame in ["http://example.org","null","https://other.example/login","https://example.org@evil.example"] {
            precondition(LoginTarget(url:site,frame:frame) == nil)
        }
        let gmail = URL(string:"https://mail.google.com/")!
        let inbox = URL(string:"https://mail.google.com/mail/u/0/#inbox")!
        let outlook = OutlookEntry.inbox
        precondition(MailIdentity.supportsSignIn(gmail))
        precondition(!MailIdentity.supportsSignIn(site))
        precondition(!MailIdentity.supportsSignIn(URL(string:"https://mail.google.com.example.org/")!))
        let login = MailSignIn(), other = MailSignIn()
        login.begin()
        precondition(!other.finish(account:"new@gmail.com"))
        precondition(!login.finish(account:"Alex Chen"))
        precondition(login.finish(account:"new@gmail.com"))
        precondition(!login.finish(account:"new@gmail.com"))
        login.begin()
        login.cancel()
        precondition(!login.finish(account:"new@gmail.com"))
        precondition(LoginDestination.origin(home:gmail,page:URL(string:"https://accounts.google.com/signin")) != nil)
        for raw in ["https://accounts.google.com.evil.example/", "http://accounts.google.com/", "https://accounts.google.com:444/", "https://login.live.com/", "https://accounts.google.com@evil.example/"] {
            precondition(LoginDestination.origin(home:gmail,page:URL(string:raw)) == nil)
        }
        let qq = URL(string:"https://mail.qq.com/")!
        precondition(LoginDestination.frameOrigins(for:"https://mail.qq.com").contains("https://graph.qq.com"))
        precondition(!LoginDestination.frameOrigins(for:"https://accounts.google.com").contains("https://graph.qq.com"))
        precondition(LoginDestination.origin(home:qq,page:URL(string:"https://graph.qq.com/connect/")) == nil)
        precondition(LoginDestination.origin(home:qq,page:URL(string:"https://mail.qq.com/inbox")) == nil)
        precondition(MailIdentity.account(home:qq,url:URL(string:"https://wx.mail.qq.com/home/index"),title:"123456@qq.com - QQ邮箱") == "123456@qq.com")
        let title = "收件箱 (3) - test.box+work@gmail.com - Gmail"
        precondition(MailIdentity.account(home:gmail,url:inbox,title:title) == "test.box+work@gmail.com")
        precondition(MailIdentity.account(home:gmail,url:inbox,title:"someone@example.com - Gmail") == nil)
        precondition(MailIdentity.account(home:gmail,url:outlook,title:title) == nil)
        precondition(MailIdentity.account(home:gmail,url:gmail,title:title) == nil)
        precondition(MailIdentity.account(home:outlook,url:outlook,title:"邮件 - 王小明 - Outlook") == "王小明")
        precondition(MailIdentity.account(home:outlook,url:outlook,title:"Mail - name@outlook.com - Outlook") == "name@outlook.com")
        precondition(MailIdentity.account(home:outlook,url:outlook,title:"Re: message - subject - Outlook") == nil)
        precondition(MailIdentity.account(home:outlook,url:OutlookEntry.signIn,title:"Outlook") == nil)
    }

    private func checkLocations() {
        let gmail = URL(string:"https://mail.google.com/")!
        let outlook = OutlookEntry.inbox
        for (base,path) in [(gmail,"mail/u/0/#sent/ABCDEFG123456789"),(outlook,"0/inbox/id/Abc123456789"),(outlook,"0/archive/")] {
            let target = URL(string:base.absoluteString+path)!
            precondition(MailLocation.safe(target,for:base)==target)
        }
        for raw in ["https://accounts.google.com/mail/u/0/#inbox","https://mail.google.com/mail/u/0/?code=test#inbox",
                    "https://mail.google.com/mail/u/0/#search/private","https://mail.google.com/logout","https://mail.google.com/mail/u/0/#inbox?compose=new"] {
            precondition(MailLocation.safe(URL(string:raw),for:gmail)==nil)
        }
    }

    private func checkOutlookRouting() {
        var entry = OutlookEntry()
        let landing = URL(string:"https://www.microsoft.com/zh-cn/microsoft-365/outlook/email-and-calendar-software-microsoft-outlook")!
        precondition(entry.start(newMailbox:true) == OutlookEntry.signIn)
        precondition(!entry.replaceLandingPage(landing,automatic:true))
        precondition(entry.start(newMailbox:false) == OutlookEntry.inbox)
        precondition(!entry.replaceLandingPage(OutlookEntry.inbox,automatic:true))
        precondition(entry.replaceLandingPage(landing,automatic:true))
        precondition(!entry.replaceLandingPage(landing,automatic:true))
        _ = entry.start(newMailbox:false)
        precondition(!entry.replaceLandingPage(landing,automatic:false))
        _ = entry.start(newMailbox:false)
        precondition(!entry.replaceLandingPage(URL(string:"https://login.live.com/")!,automatic:true))
        precondition(!entry.replaceLandingPage(landing,automatic:true))
    }

    // Public landing pages only. Do not record query strings or form content.
    private func mailTiming() async throws {
        let sites = [OutlookEntry.inbox.absoluteString, OutlookEntry.inbox.absoluteString, "https://mail.google.com/"]
        for (index, site) in sites.enumerated() {
            let started = Date()
            let command = index == 1 ? "await addMailbox(site);hideBrowser()" : "await addMailbox(site)"
            let _:Any? = try await withCheckedThrowingContinuation { continuation in
                ui.callAsyncJavaScript(command,arguments:["site":site],in:nil,in:.page) { continuation.resume(with:$0) }
            }
            try await Task.sleep(for:.milliseconds(120))
            if index == 1 {
                for profile in profiles.values { profile.close() }
                let _:Any? = try await withCheckedThrowingContinuation { continuation in
                    ui.callAsyncJavaScript("resumeBrowser()",arguments:[:],in:nil,in:.page) { continuation.resume(with:$0) }
                }
                try await Task.sleep(for:.milliseconds(120))
            }
            guard let box = current, box.home.absoluteString == site else { throw VaultFailure.invalid }
            var lastHost = ""
            var idle = 0
            for _ in 0..<120 {
                let host = box.view.address?.host ?? ""
                if host != lastHost {
                    print(index,host,host == "www.microsoft.com" ? box.view.address!.path : "",String(format:"%.2fs",Date().timeIntervalSince(started)))
                    lastHost = host
                }
                idle = !host.isEmpty && !box.view.loading ? idle + 1 : 0
                if idle > 5 && host != "outlook.live.com" { break }
                try await Task.sleep(for:.milliseconds(200))
            }
            print("settled",lastHost,box.view.pageTitle ?? "-",box.view.progress,String(format:"%.2fs",Date().timeIntervalSince(started)))
            if index == 0 {
                let storeID = box.id
                for _ in 0..<55 {
                    if box.canRetryOutlook { break }
                    try await Task.sleep(for:.milliseconds(200))
                }
                guard box.canRetryOutlook else { throw VaultFailure.invalid }
                try await Task.sleep(for:.milliseconds(250))
                let _:Any? = try await withCheckedThrowingContinuation { continuation in
                    ui.callAsyncJavaScript("const b=$('.retryOutlook'); if(b.hidden)throw Error('missing retry'); b.click()",arguments:[:],in:nil,in:.page) { continuation.resume(with:$0) }
                }
                try await Task.sleep(for:.milliseconds(250))
                guard current === box, box.id == storeID,
                      profiles.count == 1, !box.canRetryOutlook else { throw VaultFailure.invalid }
                print("Outlook retry kept the original browser and profile")
            }
        }
    }
}

// Foreground-only regression check. Drive the real AppKit event path using
// a temporary in-memory mailbox and the loopback test server. Never submit.
extension App {
    func foregroundFixture() throws -> String {
        let mail = (1...6).map { index in
            ["type":"mail","id":UUID().uuidString,"name":"Test \(index)","url":testOrigin+"/"]
        }
        let ids = mail.compactMap { $0["id"] }
        UserDefaults.standard.set(Dictionary(uniqueKeysWithValues:ids.map { ($0,true) }),forKey:"openSites")
        UserDefaults.standard.set(ids.first,forKey:"lastMail")
        return String(decoding:try JSONSerialization.data(withJSONObject:["items":mail]),as:UTF8.self)
    }
    private func checkForegroundInput() async throws {
        func status(_ stage:String) {
            print(stage,"pages",profiles.count,"active",NSApp.isActive,"front",NSRunningApplication.current.isActive,
                  "key",window.isKeyWindow,"main",window.isMainWindow,
                  "responder",window.firstResponder?.className ?? "none")
            fflush(stdout)
        }
        func run(_ code:String, arguments:[String:Any]) async throws -> Any? {
            try await withCheckedThrowingContinuation { continuation in
                ui.callAsyncJavaScript(code,arguments:arguments,in:nil,in:.page) { continuation.resume(with:$0) }
            }
        }
        func click(_ selector:String) async throws {
            let code = "const r=$(selector).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]"
            guard let xy = try await run(code,arguments:["selector":selector]) as? [CGFloat]
            else { throw VaultFailure.invalid }
            let point = NSPoint(x:xy[0],y:ui.bounds.height-xy[1])
            for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
                NSApp.sendEvent(NSEvent.mouseEvent(with:type,location:point,modifierFlags:[],
                    timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,
                    context:nil,eventNumber:1,clickCount:1,pressure:1)!)
            }
            try await Task.sleep(for:.milliseconds(140))
        }
        status("started")
        if !NSRunningApplication.current.isActive && (!profiles.isEmpty || ui.superview != nil) {
            print("FAIL: workspace or browsers attached behind the authorization prompt")
            throw VaultFailure.invalid
        }
        for _ in 0..<1200 {
            if NSRunningApplication.current.isActive && current?.view.pageTitle == "signed out" { break }
            try await Task.sleep(for:.milliseconds(100))
        }
        try await Task.sleep(for:.milliseconds(250))
        status("returned")
        guard current?.view.pageTitle == "signed out", NSRunningApplication.current.isActive else { throw VaultFailure.invalid }
        try await click("[data-act=new]")
        try await click(".provider")
        for selector in ["#user","#pass"] {
            try await click(selector)
            status(selector)
            guard NSApp.isActive, NSApp.keyWindow === window, window.isKeyWindow else { throw VaultFailure.invalid }
            for type in [NSEvent.EventType.keyDown,.keyUp] {
                NSApp.sendEvent(NSEvent.keyEvent(with:type,location:.zero,modifierFlags:[],
                    timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,
                    context:nil,characters:"a",charactersIgnoringModifiers:"a",isARepeat:false,keyCode:0)!)
            }
            try await Task.sleep(for:.milliseconds(160))
            let code = "return [document.hasFocus(),document.activeElement===$(selector),$(selector).value==='a']"
            let checks = try await run(code,arguments:["selector":selector]) as? [Bool]
            print("document focused, target active, key received", checks ?? [])
            guard checks == [true,true,true] else { throw VaultFailure.invalid }
        }
        for _ in 0..<100 {
            if profiles.count == 6 { break }
            try await Task.sleep(for:.milliseconds(100))
        }
        guard profiles.count == 6 else { throw VaultFailure.invalid }
        try await Task.sleep(for:.milliseconds(350))
        guard try await run("return document.hasFocus() && document.activeElement===$('#pass') && $('#pass').value==='a'",arguments:[:]) as? Bool == true
        else { throw VaultFailure.invalid }
        print("PASS: foreground mailbox dialog accepted account and password keystrokes, six mailboxes restored")
        fflush(stdout)
    }
}
