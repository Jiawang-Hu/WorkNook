import AppKit
import WebKit
import CoreImage
let profileRun = ProcessInfo.processInfo.environment["NOOK_PROFILE_RUN"].flatMap(UUID.init(uuidString:))
let qqFocusTest = profileRun != nil && ["qq-form","qq-menu"].contains(ProcessInfo.processInfo.environment["NOOK_PHASE"] ?? "")
let foregroundTest = profileRun != nil && ProcessInfo.processInfo.environment["NOOK_PHASE"] == "focus"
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
                        precondition(menu.item(withTitle:"设置")?.isHidden == (stage == "start"))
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
    private func finishTests() async {
        hideBrowser()
        for profile in profiles.values { profile.close() }
        profiles.removeAll()
        vault.cleanup()
        NSApp.terminate(nil)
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
        switch ProcessInfo.processInfo.environment["NOOK_PHASE"] {
        case "qq-form":
            try await checkQQMailForm()
            return false
        case "qq-menu":
            // Optional live check in a disposable WebKit store. Never select
            // a suggestion or send credentials to the public login page.
            for warm in [false,true] {
                let id = UUID().uuidString.lowercased()
                try await runUI("""
                    const r={id:'\(id)',name:'Test',type:'mail',user:'123456789@qq.com',pass:'fixture',url:providers['QQ 邮箱']}
                    db.items.push(r)
                    if(\(warm))await native('warmPage',r.id,{kind:'mail',url:r.url})
                    else { selection.mail=r.id; await render() }
                    """)
                if warm {
                    guard let page=profiles[UUID(uuidString:id)!]?.browser else { throw VaultFailure.invalid }
                    for _ in 0..<120 {
                        if !page.view.loading && page.view.address != nil { break }
                        try await Task.sleep(for:.milliseconds(100))
                    }
                    guard page.view.window == nil, page.view.address?.host == "mail.qq.com",
                          page.view.focusedFrame == nil else { throw VaultFailure.invalid }
                    try await runUI("selection.mail='\(id)'; await render()")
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
                for(const [type,count] of [['mail',6],['account',4],['project',3]]){
                    for(let i=0;i<count;i++)db.items.push({
                        id:uuid(),type,name:type+i,user:'个人',url:originURL+'/startup-'+type+i,
                        restore:type!=='mail'||i!==5
                    })
                }
                await native('save',JSON.stringify(db))
                await render()
                for(const type of ['account','project']){
                    await run(type)
                    for(const row of items()){
                        await select(row.id)
                        await run('open')
                        if(row.name==='account2')await run('details')
                        if(row.name==='account3')await run('closeActiveTab')
                    }
                }
                await run('mail')
                """)
            try await expect("startup-mail0")
            return true
        case "startup-timing":
            // Every response takes one second independently. Compare the actual
            // load events across web processes without delaying the first page.
            try await expect("startup-mail0")
            let pages = profiles.values.compactMap(\.browser)
            guard pages.count == 11 else { throw VaultFailure.invalid }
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
            print("11 pages with 1s response delay, first to last load event (ms):", times.max()! - times.min()!)
            return true
        case "startup-restore":
            // Keep the foreground and the first background mailbox waiting
            // for response headers until every other page is ready.
            let started = Date()
            for _ in 0..<80 {
                let ready = profiles.values.compactMap(\.browser).filter {
                    !$0.view.loading && $0.view.pageTitle == $0.home.lastPathComponent
                }
                if ready.count == 9 { break }
                try await Task.sleep(for:.milliseconds(100))
            }
            let pages = profiles.values.compactMap(\.browser)
            let waiting = pages.filter { $0.view.loading }.map { $0.home.lastPathComponent }.sorted()
            print("Startup pages",pages.count,"waiting",waiting,"after",Date().timeIntervalSince(started),"seconds from check")
            guard pages.count == 11, waiting == ["startup-mail0","startup-mail1"],
                  current?.home.lastPathComponent == "startup-mail0" else { throw VaultFailure.invalid }
            _ = try await URLSession.shared.data(from:URL(string:testOrigin+"/release-startup")!)
            try await expect("startup-mail0")
            for _ in 0..<50 {
                if pages.allSatisfy({ !$0.view.loading }) { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            for page in pages {
                guard let web = page.view.subviews.first as? WKWebView, web.title == page.home.lastPathComponent,
                      !page.view.loading else { throw VaultFailure.invalid }
                _ = try await web.evaluateJavaScript("window.loadedBeforeSwitch=true")
                try await runUI("""
                    await run('\(page.kind.rawValue)')
                    await select('\(page.id.uuidString.lowercased())')
                    if(current().name==='account2'){
                        if(webID||!$('.accountDetail')||!$('.tabName'))throw Error('account details lost')
                        await run('open')
                    }
                    if(webID!==current().id)throw Error('site did not reopen')
                    """)
                guard current === page, !web.isLoading,
                      try await web.evaluateJavaScript("window.loadedBeforeSwitch") as? Bool == true
                else { throw VaultFailure.invalid }
            }
            print("PASS: 11 documents ready before selection, closed account and disabled mailbox excluded")
            return false
        case "memory":
            let accountID = UUID().uuidString.lowercased()
            let projectID = UUID().uuidString.lowercased()
            UserDefaults.standard.set(["account":accountID,"project":projectID],forKey:"recentSites")
            try await runUI("""
                db.items=Array.from({length:5},(_,i)=>({id:uuid(),type:'mail',name:'Mail '+i,url:originURL+'/'}))
                // This mailbox has no automatic checkbox changes.
                db.items[4].restore=false
                for(const [type,id] of [['account','\(accountID)'],['project','\(projectID)']]){
                    db.items.push({id,type,name:type,user:'个人',url:originURL+'/'})
                }
                await render()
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
                try await runUI("await select(items()[\(i)].id)")
                try await expect("signed out")
                pages.append(current!)
            }
            visit("signin-password")
            try await expect("password")
            let released = { [weak web = current?.view.subviews.first] in web == nil }
            for (section,preloaded) in [("account",account),("project",project)] {
                try await runUI("await run('\(section)'); if(webID)throw Error('expected details'); await run('open')")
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
                let blocked=false
                try{await native('fillLogin',webID,{origin:originURL,tab:lastTab(webID).id})}catch{blocked=true}
                if(!blocked||loginSummary())throw Error('disabled fill')
                await run('details')
                if(webID||!$('.accountDetail'))throw Error('return to details')
                await run('open')
                """)
            guard current === account else { throw VaultFailure.invalid }
            visit("signin-auto")
            try await expect("autofocus")
            try await Task.sleep(for:.milliseconds(350))
            guard suggestions == nil else { throw VaultFailure.invalid }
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
            guard let retryPage = current, retryPage.view.subviews.last is BrowserStatus,
                  retryPage.view.loading else { print("Missing loading status"); throw VaultFailure.invalid }
            try await runUI("""
                if(await native('warmPage',uuid(),{kind:'mail',url:originURL+'/'})!==true)throw Error('foreground blocked queue')
                """)
            for _ in 0..<100 {
                if retryPage.view.failedURL != nil { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            guard retryPage.view.failedURL?.path == "/retry",
                  let error = retryPage.view.subviews.last as? BrowserStatus else {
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
            try await runUI("await run('edit');await run('delete');await run('deleteItem')")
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
            try await runUI("await run('edit');await run('reset');await run('deleteLogin')")
            try await expect("signed out")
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
            return true
        default:
            try await expect("signed out")
            guard profiles.count == 2 else { throw VaultFailure.invalid }
            try await runUI("select(items()[0].id)")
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
