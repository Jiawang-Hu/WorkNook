import AppKit
import WebKit
import CryptoKit
import SQLite3
let profileRun = ProcessInfo.processInfo.environment["NOOK_PROFILE_RUN"].flatMap(UUID.init(uuidString:))
let qqFocusTest = profileRun != nil && ["qq-form","qq-menu"].contains(ProcessInfo.processInfo.environment["NOOK_PHASE"] ?? "")
let foregroundTest = profileRun != nil && ProcessInfo.processInfo.environment["NOOK_PHASE"] == "focus"
let mailSyncTest = profileRun != nil && ProcessInfo.processInfo.environment["NOOK_PHASE"] == "mail-sync"
let testOrigin = "http://127.0.0.1:" + (ProcessInfo.processInfo.environment["NOOK_TEST_PORT"] ?? "")

@MainActor
private final class TestFileDrag:NSObject,NSDraggingInfo {
    let draggingPasteboard:NSPasteboard
    var draggingLocation:NSPoint = .zero
    var draggingSource:Any?
    var draggingSourceOperationMask:NSDragOperation = .move
    var draggingDestinationWindow:NSWindow? { nil }
    var draggedImageLocation:NSPoint { draggingLocation }
    nonisolated var draggedImage:NSImage? { nil }
    var draggingSequenceNumber = 1
    var draggingFormation:NSDraggingFormation = .default
    var animatesToDestination = false
    var numberOfValidItemsForDrop = 0
    var springLoadingHighlight:NSSpringLoadingHighlight { .none }

    init(board:NSPasteboard) { draggingPasteboard = board }
    func slideDraggedImage(to screenPoint:NSPoint) {}
    func enumerateDraggingItems(options:NSDraggingItemEnumerationOptions,for view:NSView?,classes:[AnyClass],
                                searchOptions:[NSPasteboard.ReadingOptionKey:Any],
                                using block:(NSDraggingItem,Int,UnsafeMutablePointer<ObjCBool>)->Void) {}
    func resetSpringLoading() {}
}

// Simulate a legacy sender delivering a file and a directory after mouse-up.
private final class TestMaterialPromise:NSFilePromiseReceiver {
    override var fileNames:[String] { ["聊天附件.txt","聊天目录"] }
    override func receivePromisedFiles(atDestination folder:URL,options:[AnyHashable:Any],
                                       operationQueue queue:OperationQueue,reader:@escaping (URL,Error?)->Void) {
        queue.addOperation {
            do {
                let file = folder.appendingPathComponent("聊天附件.txt")
                let directory = folder.appendingPathComponent("聊天目录",isDirectory:true)
                try Data("chat".utf8).write(to:file)
                reader(file,nil)
                try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:false)
                try Data("nested".utf8).write(to:directory.appendingPathComponent("内容.txt"))
                reader(directory,nil)
            } catch { reader(folder,error) }
        }
    }
}

extension App {
    private func dropOnMaterialPanel(_ board:NSPasteboard,operation:NSDragOperation) async throws {
        guard let target = ui.materialTarget, !ui.materialTree else { throw VaultFailure.invalid }
        let drag = TestFileDrag(board:board)
        drag.draggingSourceOperationMask = operation
        drag.draggingLocation = ui.convert(NSPoint(x:target.midX,y:ui.isFlipped ? target.midY : ui.bounds.height-target.midY),to:nil)
        guard ui.draggingEntered(drag) == operation else { throw VaultFailure.invalid }
        let copy = try await ui.callAsyncJavaScript("return !!document.querySelector('.dragging.copyDrop')",
                                                   arguments:[:],in:nil,contentWorld:.page)
        guard copy as? Bool == (operation == .copy), ui.prepareForDragOperation(drag),
              ui.performDragOperation(drag) else { throw VaultFailure.invalid }
        ui.draggingEnded(drag)
        try await Task.sleep(for:.milliseconds(200))
    }

    func smoke() {
        Task { @MainActor in
            do {
                try await Task.sleep(for:.milliseconds(600))
                if profileRun != nil && ProcessInfo.processInfo.environment["NOOK_PHASE"] == "static-exit" {
                    try await checkStaticExit()
                    vault.cleanup()
                    NSApp.terminate(nil)
                    return
                }
                if profileRun != nil && ProcessInfo.processInfo.environment["NOOK_PHASE"] == "static-exit-whitelist" {
                    try await checkStaticExitWhitelist()
                    vault.cleanup()
                    NSApp.terminate(nil)
                    return
                }
                // Earlier smoke flows exercise mailbox startup. Enter it from the new home.
                if ProcessInfo.processInfo.environment["NOOK_PHASE"] != "dashboard" {
                    _ = try await ui.callAsyncJavaScript("await run('mail')", arguments:[:], in:nil, contentWorld:.page)
                }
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
                        ui.callAsyncJavaScript(code,arguments:["stage":stage],in:nil,in:.page) { continuation.resume(with:$0) }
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
    private func checkStaticExitWhitelist() async throws {
        window.ignoresMouseEvents = false
        window.alphaValue = 0.04
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        _ = try await ui.callAsyncJavaScript("""
            await run('staticExit')
            await exitStatusPending
            await run('exit:bypass')
            $('#exitBypassText').value='https://Example.cn/path\\n/Applications/WorkNook Fixture.app/'
            $('#exitBypassText').dispatchEvent(new Event('input',{bubbles:true}))
            if($('.exitBypassCount').textContent!=='2 条')throw Error('Incorrect whitelist count')
            """,arguments:[:],in:nil,contentWorld:.page)
        try await ui.evaluateJavaScript("void run('exit:addBypassApp')")
        for _ in 0..<60 where window.attachedSheet == nil { try await Task.sleep(for:.milliseconds(50)) }
        guard let panel = window.attachedSheet as? NSOpenPanel, panel.canChooseFiles,
              !panel.canChooseDirectories, panel.allowsMultipleSelection
        else { throw failure("Whitelist application picker did not open") }
        panel.cancel(nil)
        for _ in 0..<60 {
            if try await ui.evaluateJavaScript("!exitWorking") as? Bool == true { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        let result = try await ui.callAsyncJavaScript("""
            if($('#exitBypassText').value!=='https://Example.cn/path\\n/Applications/WorkNook Fixture.app/')throw Error('Picker cancellation changed entries')
            await run('exit:saveBypass')
            await run('exit:bypass')
            if($('#exitBypassText').value!=='example.cn\\n/Applications/WorkNook Fixture.app')throw Error('Canonical entries were not saved')
            $('#exitBypassText').value='*.com'
            await run('exit:saveBypass')
            if(!$('#dialog')||$('.exitFormError').hidden)throw Error('Invalid whitelist was saved')
            dismiss()
            await run('exit:bypass')
            $('#toast').className=''
            return $('#exitBypassText').value==='example.cn\\n/Applications/WorkNook Fixture.app'&&$('.exitBypassCount').textContent==='2 条'
            """,arguments:[:],in:nil,contentWorld:.page)
        guard result as? Bool == true else { throw failure("Whitelist did not retain the original saved entries") }
        try await Task.sleep(for:.milliseconds(250))
        let image = try await ui.takeSnapshot(configuration:nil)
        let png = NSBitmapImageRep(data:image.tiffRepresentation!)!.representation(using:.png,properties:[:])!
        try png.write(to:URL(fileURLWithPath:".build/static-exit-whitelist.png"))
        print("Static exit whitelist editor, application picker and validation passed")
    }

    private func checkStaticExit() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at:directory, withIntermediateDirectories:true)
        defer {
            testOpenPanel = nil
            try? FileManager.default.removeItem(at:directory)
        }
        // Two requests on one private socket. The test bundle never installs a
        // daemon, requests elevation, or uses the production service identity.
        let task = Process(), output = Pipe()
        task.executableURL = URL(fileURLWithPath:"/bin/sh")
        task.arguments = ["-c", """
            for n in 1 2; do
              printf '{"id":%d,"body":{"op":"start","fixture":"%016384d"}}\\n' "$n" 0 >&2
              IFS= read -r response <&2 || exit 1
              echo "$response"
            done
            """]
        task.standardOutput = output
        try ExitNetworkService.launch(task)
        for _ in 0..<100 where task.isRunning { try await Task.sleep(for:.milliseconds(30)) }
        guard !task.isRunning else { task.terminate(); throw failure("Network bridge blocked") }
        let messages = String(decoding:output.fileHandleForReading.readDataToEndOfFile(),as:UTF8.self).split(separator:"\n")
        guard task.terminationStatus==0, messages.count==2, messages.allSatisfy({$0.contains("安装网络服务")}) else {
            throw failure("Network bridge did not return two isolated replies")
        }
        let yaml = directory.appendingPathComponent("模拟订阅.yaml")
        let csv = directory.appendingPathComponent("模拟出口.csv")
        try "proxies: [{name: 模拟中转, type: socks5, server: relay.example, port: 1080}, {name: 快速中转, type: socks5, server: fast.example, port: 1080}]".write(to:yaml, atomically:true, encoding:.utf8)
        let verge = directory.appendingPathComponent("Verge")
        let profiles = verge.appendingPathComponent("profiles")
        try FileManager.default.createDirectory(at:profiles,withIntermediateDirectories:true)
        try FileManager.default.copyItem(at:yaml,to:profiles.appendingPathComponent("example.yaml"))
        try "current: local1\nitems: [{type: local, uid: local1, name: 本地迁移, file: example.yaml}]".write(to:verge.appendingPathComponent("profiles.yaml"),atomically:true,encoding:.utf8)
        let active = directory.appendingPathComponent("active.json")
        let activeConfig = #"{"proxies":[{"name":"静态IP出口","type":"socks5","server":"exit.example","port":1080,"username":"simulated","password":"active-fixture-password"}]}"#
        try activeConfig.write(to:active,atomically:true,encoding:.utf8)
        try activeConfig.write(to:verge.appendingPathComponent("clash-verge.yaml"),atomically:true,encoding:.utf8)
        func writeCSV(_ name:String, password:String) throws {
            let content = "ip:port,username,password,remark,expired\nexit.example:1080,simulated,\(password),\(name),2035-01-01 10:00:00"
            try content.write(to:csv, atomically:true, encoding:.utf8)
        }
        try writeCSV("初次导入", password:"first-password")
        func clickImport(_ action:String) async throws {
            let location = try await ui.callAsyncJavaScript("""
                const root=action==='importYAML'?$('#exitSubscriptionMenu'):document
                const button=root.querySelector('[data-act="exit:'+action+'"]')
                button.scrollIntoView({block:'nearest'})
                const rect=button.getBoundingClientRect()
                return [rect.left+rect.width/2,rect.top+rect.height/2]
                """,arguments:["action":action],in:nil,contentWorld:.page)
            guard let xy = location as? [CGFloat] else { throw failure("Missing import button " + action) }
            let point = ui.convert(NSPoint(x:xy[0],y:ui.isFlipped ? xy[1] : ui.bounds.height-xy[1]),to:nil)
            for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
                NSApp.sendEvent(NSEvent.mouseEvent(with:type,location:point,modifierFlags:[],
                    timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,
                    eventNumber:1,clickCount:1,pressure:1)!)
            }
        }
        window.ignoresMouseEvents = false
        window.alphaValue = 0.04
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        try await ui.evaluateJavaScript("void run('staticExit')")
        try await Task.sleep(for:.milliseconds(300))
        try await clickImport("csv")
        for _ in 0..<60 where window.attachedSheet == nil { try await Task.sleep(for:.milliseconds(50)) }
        guard let panel = window.attachedSheet as? NSOpenPanel else {
            throw failure("CSV did not present NSOpenPanel")
        }
        panel.cancel(nil)
        for _ in 0..<60 where window.attachedSheet != nil { try await Task.sleep(for:.milliseconds(50)) }
        for (action,url,condition) in [
            ("verge",verge,"exitSource()?.name==='本地迁移'&&exitDraft.relay==='模拟中转'&&exitLibrary().exits.length===0&&!exitDraft.useStatic"),
            ("importYAML",yaml,"exitLibrary().subscriptions.some(row=>row.name==='模拟订阅')&&exitSource()?.name==='本地迁移'"),
            ("csv",csv,"exitLibrary().exits[0]?.name==='初次导入'"),
            ("csv",csv,"exitLibrary().exits[0]?.name==='模拟出口'"),
            ("current",active,"exitLibrary().exits.length===1&&exitLibrary().exits[0].name==='模拟出口'&&exitLibrary().exits[0].password==='active-fixture-password'&&exitDraft.useStatic&&exitSource()?.name==='本地迁移'")
        ] {
            if action == "importYAML" {
                try await clickImport("subscriptionMenu")
                for _ in 0..<30 {
                    if try await ui.evaluateJavaScript("!!$('#exitSubscriptionMenu')") as? Bool == true { break }
                    try await Task.sleep(for:.milliseconds(50))
                }
            }
            testOpenPanel = { panel in
                if url == verge { return panel.canChooseDirectories && !panel.canChooseFiles ? [url] : nil }
                return panel.canChooseFiles && !panel.canChooseDirectories && !panel.allowsMultipleSelection ? [url] : nil
            }
            try await clickImport(action)
            var imported = false
            for _ in 0..<80 {
                try await Task.sleep(for:.milliseconds(50))
                if try await ui.evaluateJavaScript("!exitWorking && !$('#dialog') && " + condition) as? Bool == true {
                    imported = true
                    break
                }
            }
            guard imported else { throw failure("File import failed at " + action) }
            if url == csv { try writeCSV("模拟出口", password:"fixture-password") }
        }
        testOpenPanel = nil
        let script = """
        await run('staticExit')
        const coreReady=(await exitNative('status')).coreReady
        const bundledSetup=coreReady&&!document.querySelector('[data-act="exit:chooseCore"],[data-act="exit:downloadCore"]')&&
         !!document.querySelector('[data-act="exit:connect"]')&&
         ($('.exitServiceNotice').hidden===!$('[data-act="exit:connect"]').disabled)
        const order=Array.from(document.querySelectorAll('.exitSettings [role=switch]'),field=>field.name).join(',')
        const follow=$('[name="followTimezone"]')
        follow.checked=true
        await run('exit:followTimezone',follow)
        if($('[name="networkScope"]')||$('.exitEngine')||$('.exitSettingsMenu')||$('.exitPageTitle [data-act="checkForUpdates"]')||!exitDraft.system)throw Error('Unexpected header settings')
        await run('settings')
        await exitStatusPending?.catch(()=>{})
        const install=$('.settingsStaticExit [data-act="exit:installNetworkService"]')
        if(!install||!$('#settingsGeneralTitle')||!$('#settingsExitTitle')||!$('.settingsUpdate [data-act="releaseNotes"]'))throw Error('Central settings missing')
        const actualStatus=exitStatus
        exitStatus={state:'disconnected',serviceInstalled:true}
        paintExitSettings()
        if(!install.disabled||$('.settingsServiceStatus').textContent!=='已安装')throw Error('Installed service can be reinstalled')
        exitStatus={state:'disconnected',serviceInstalled:false}
        paintExitSettings()
        if(install.disabled)throw Error('Missing service cannot be installed')
        exitStatus={state:'disconnected',serviceInstalled:false,serviceNeedsUpdate:true}
        paintExitSettings()
        if(install.disabled||install.textContent!=='更新网络服务')throw Error('Outdated service cannot be updated')
        exitStatus={state:'connected',serviceInstalled:false}
        paintExitSettings()
        if(!install.disabled)throw Error('Can install during a connection')
        exitStatus=actualStatus
        dismiss()
        paintExitStatus()
        const picker=$('.exitNodeTrigger'),nodes=$('#exitNodeList'),relay=exitDraft.relay
        const press=key=>$('.exitNodeTrigger').dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
        picker.click()
        if(nodes.hidden||!nodes.querySelector('[aria-selected=true]')?.textContent.includes(relay)||
           !$('[name=relay]').hidden)throw Error('Relay list not embedded')
        press('Home')
        press('Escape')
        if(!nodes.hidden||exitDraft.relay!==relay)throw Error('Cancelling changed relay')
        await exitStatusPending
        showExitDelays(exitDraft.subscription,[{name:relay,ok:true,delay:180,testedAt:Date.now()},
          {name:'快速中转',ok:true,delay:42,testedAt:Date.now()}])
        picker.click()
        if(nodes.firstElementChild.textContent.trim()!=='自动选择')throw Error('Missing automatic relay action')
        nodes.firstElementChild.click()
        for(let i=0;i<60&&exitWorking;i++)await new Promise(resolve=>setTimeout(resolve,50))
        if(exitDraft.relay!=='快速中转'||!$('#exitNodeList').hidden||$('[name=relay]').value!==exitDraft.relay||
           $('.exitNodeName').textContent!==exitDraft.relay)throw Error('Automatic relay click failed')
        $('.exitNodeTrigger').click()
        press('ArrowUp')
        press('Enter')
        if(exitDraft.relay!==relay||!$('#exitNodeList').hidden)throw Error('Relay keyboard selection failed')
        const original=exitStatus
        exitStatus={state:'connected',system:true,dns:true,coreReady:true,serviceInstalled:true,ip:'8.8.8.8',verifiedAt:Date.now(),location:{country:'US',timezone:'America/Los_Angeles'}}
        appliedExitDraft=exitConfigurationKey(exitDraft)
        const job=exitLatencyJob
        exitLatencyJob={id:exitDraft.subscription,text:exitSource().text,relay:'',count:2,background:false}
        paintExitStatus()
        if(!$('.exitSpinner')||!$('.exitNodeMeasurement').textContent.includes('测速中')||
           !$('[data-act="exit:cancelLatency"]'))throw Error('Missing latency progress')
        const cancelTest=$('[data-act="exit:cancelLatency"]')
        $('.exitNodeTrigger').click()
        exitLatencyJob.preview=new Map([[relay,{name:relay,ok:true,delay:37,testedAt:Date.now()}]])
        paintExitNodeTest()
        if(!$('.exitTestProgress').textContent.includes('1 / 2')||!$('.exitNodeMeasurement').textContent.includes('37 ms')||
           !$('#exitNodeList').textContent.includes('37 ms')||!$('#exitNodeList').textContent.includes('测速中')||
           cancelTest!==$('[data-act="exit:cancelLatency"]')||$('.exitNodeTrigger').disabled)throw Error('Fast relay preview not usable')
        exitLatencyJob=job
        paintExitStatus()
        if($('#exitNodeList').textContent.includes('37 ms'))throw Error('Cancelled relay preview still visible')
        press('Escape')
        if($('.exitSpinner'))throw Error('Stale latency progress')
        if($('.exitBadge').textContent!=='已连接'||!$('.exitStatus').textContent.includes('已实测')||
           !$('.exitRecheck')||!$('.exitDisconnect')||$('.exitZoneLabel').textContent!=='已设为 America/Los_Angeles'||
           !$('.exitServiceNotice').hidden||$('.exitRouteSummary').textContent.includes('TUN'))throw Error('Connected view mismatch')
        exitStatus=original
        appliedExitDraft=undefined
        paintExitStatus()
        await run('exit:bypass')
        $('#exitBypassText').value='*.example.cn\\n/Applications/WorkNook Fixture.app/'
        $('#exitBypassText').dispatchEvent(new Event('input',{bubbles:true}))
        const appShown=$('.exitBypassCount').textContent==='2 条'&&
         $('#exitBypassText').value.includes('/Applications/WorkNook Fixture.app/')&&
         $('[data-act="exit:addBypassApp"]').closest('.foot')&&$('#dialog [type=submit]').textContent==='保存'
        await run('exit:saveBypass')
        await run('exit:bypass')
        if($('#exitBypassText').value!=='example.cn\\n/Applications/WorkNook Fixture.app')throw Error('Whitelist values were not normalized')
        $('#exitBypassText').value='*.com'
        await run('exit:saveBypass')
        if(!$('#dialog')||$('.exitFormError').hidden||$('#exitBypassText').value!=='*.com')throw Error('Invalid whitelist was not retained for correction')
        dismiss()
        await run('exit:subscriptionMenu',$('[data-act="exit:subscriptionMenu"]'))
        const menu=$('#exitSubscriptionMenu')
        const addChoices=menu?Array.from(menu.querySelectorAll('button'),button=>button.textContent).join(','):''
        const opensMenuFirst=!$('#dialog')&&addChoices==='添加订阅链接,导入本地 YAML'
        await run('exit:addSubscription',menu.querySelector('[data-act="exit:addSubscription"]'))
        const packageForm=$('#dialog'),link=$('#exitSourceURL'),submit=packageForm.querySelector('[type=submit]')
        const linkOnly=!$('#exitSourceName')&&!packageForm.querySelector('input[type=file]')&&link.type==='password'&&submit.disabled
        link.value='http://subscription.example/test'
        link.dispatchEvent(new Event('input',{bubbles:true}))
        const submitEnabled=!submit.disabled
        dismiss()
        let linkImportWorks=true
        if(fixture){
         await run('exit:addSubscription')
         const input=$('#exitSourceURL')
         input.value=fixture+'?reject=1'
         input.dispatchEvent(new Event('input',{bubbles:true}))
         await run('exit:saveSubscriptionLink')
         const retained=$('#exitSourceURL')===input&&!$('.exitFormError').hidden&&$('.exitFormError').textContent.includes('HTTP 403')
         input.value=fixture
         input.dispatchEvent(new Event('input',{bubbles:true}))
         await run('exit:saveSubscriptionLink')
         linkImportWorks=retained&&!$('#dialog')&&subscriptionRow(exitLibrary().subscriptions.at(-1),false).includes('模拟服务商')&&exitSource().name==='本地迁移'
        }
        const importedRow=$('.exitTable tbody tr')
        await run('exit:manageProfile',importedRow.querySelector('[data-act="exit:manageProfile"]'))
        await run('exit:profile',$('#exitSubscriptionMenu [data-act="exit:profile"]'))
        const preserved=$('#exitPassword').value===''&&$('#exitExpires').value==='2035-01-01'
        $('#exitName').value='模拟出口'
        $('#exitServer').value='exit.example'
        $('#exitPort').value='1080'
        $('#exitExpected').value='8.8.4.4'
        $('#exitUser').value='simulated'
        await run('exit:saveProfile')
        const row=$('.exitTable tbody tr')
        await run('exit:selectProfile',row.querySelector('[data-act="exit:selectProfile"]'))
        const takesEffect=exitDraft.useStatic&&$('.exitTable tbody tr').classList.contains('selected')
        const saving=run('exit:saveChoice')
        $('#saveExitChoice [data-choice=confirm]').click()
        await saving
        const savedChoice=exitLibrary().connection.useStatic&&$('.exitEntryName').textContent.includes('已保存')
        const search=$('[name="exitQuery"]')
        search.value='missing-fixture'
        search.dispatchEvent(new Event('input',{bubbles:true}))
        const filtered=$('.exitTableEmpty').textContent.includes('没有匹配')
        search.value=''
        search.dispatchEvent(new Event('input',{bubbles:true}))
        await run('dashboard')
        await run('staticExit')
        const checks={bundledSetup,opensMenuFirst,linkOnly,submitEnabled,preserved,linkImportWorks,appShown,takesEffect,savedChoice,filtered}
        for(const [name,passed] of Object.entries(checks))if(!passed)throw Error('Static exit check failed: '+name)
        return order==='useStatic,followTimezone,routeChinaThroughExit,chromeLanguage'&&
         exitDraft.system&&$('.exitBypass').textContent.includes('2 条 · example.cn、WorkNook Fixture')&&
         $('[name="followTimezone"]').checked&&$('.exitSources').textContent.includes('模拟订阅') &&
         $('.exitTable').textContent.includes('模拟出口') &&
         $('.exitConnection').textContent.includes('当前公网出口') &&
         !$('.staticExit').innerHTML.includes('fixture-password')
        """
        let fixture = ProcessInfo.processInfo.environment["NOOK_EXIT_SUBSCRIPTION_FIXTURE"] ?? ""
        let result = try await ui.callAsyncJavaScript(script,arguments:["fixture":fixture],in:nil,contentWorld:.page)
        guard result as? Bool == true,
              let saved = try vault.read()?.data(using:.utf8),
              let data = try JSONSerialization.jsonObject(with:saved) as? [String:Any],
              let config = data["staticExit"] as? [String:Any],
              let connection = config["connection"] as? [String:Any], connection["followTimezone"] as? Bool == true,
              connection["apps"] as? [String] == ["/Applications/WorkNook Fixture.app"],
              let exits = config["exits"] as? [[String:Any]], exits.count == 1,
              exits.first?["password"] as? String == "active-fixture-password" else { throw VaultFailure.invalid }
        if ProcessInfo.processInfo.environment["NOOK_EXIT_SNAPSHOT"] == "1" {
            _ = try await ui.callAsyncJavaScript("""
                await exitStatusPending
                clearTimeout(exitPoll)
                $('#toast').className=''
                exitStatus={state:'connected',system:true,dns:true,coreReady:true,serviceInstalled:true,ip:'203.0.113.120',verifiedAt:Date.now(),location:{country:'US',region:'California',city:'Los Angeles',timezone:'America/Los_Angeles'}}
                exitLatencies.set(exitDraft.subscription,new Map([[exitDraft.relay,{ok:true,delay:146}]]))
                exitDraft.chinaDirect=false
                db.staticExit.connection.chinaDirect=false
                appliedExitDraft=exitConfigurationKey(exitDraft)
                drawStaticExit()
                $('.exitOverview').scrollTop=0
                """,arguments:[:],in:nil,contentWorld:.page)
            try await Task.sleep(for:.milliseconds(250))
            let image = try await ui.takeSnapshot(configuration:nil)
            let png = NSBitmapImageRep(data:image.tiffRepresentation!)!.representation(using:.png,properties:[:])!
            try png.write(to:URL(fileURLWithPath:".build/static-exit-verified.png"))
        }
        print("Static exit UI, native bridge and vault passed")
    }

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
        let account = plan.entries[ids[12]]!
        let entries = ids.dropLast().map { id -> BrowserEnvironments.Entry in
            let entry = plan.entries[id]!
            if entry.kind == .mail { return entry }
            return BrowserEnvironments.Entry(["id":id.uuidString,"type":"mail","url":entry.home.absoluteString])!
        }
        for i in [0,1,6,7,8] {
            scheduler.recordDelay(0.2,entry:entries[i])
            scheduler.recordVisit(ids[i])
        }
        scheduler.recordDelay(9,entry:entries[2]) // single site
        scheduler.recordDelay(8,entry:entries[9]) // mailbox
        scheduler.recordDelay(12,entry:entries[10]) // mailbox with a retired setting
        scheduler.recordDelay(2,entry:entries[3])
        scheduler.recordDelay(2,entry:entries[4])
        scheduler.recordVisit(ids[4])
        scheduler.schedule(entries + [account] + entries)
        guard scheduler.pendingIDs == [10,2,9,4,3,5,11].map({ids[$0]}) else { throw VaultFailure.invalid }
        let trials = SiteConnections()
        trials.suspend()
        let duplicate = BrowserEnvironments.Entry(["id":UUID().uuidString,"type":"mail",
                                                    "url":"https://CHATGPT.com:443/path?private#fragment"])!
        let otherPort = BrowserEnvironments.Entry(["id":UUID().uuidString,"type":"mail",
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

    private func failure(_ step:String) -> NSError {
        NSError(domain:"WorkNook smoke test",code:1,userInfo:[NSLocalizedDescriptionKey:step])
    }

    private func checkTreeDrag(in fixture:URL) async throws {
        func evaluate(_ script:String, _ arguments:[String:Any] = [:]) async throws -> Any? {
            try await withCheckedThrowingContinuation { continuation in
                ui.callAsyncJavaScript(script,arguments:arguments,in:nil,in:.page) { continuation.resume(with:$0) }
            }
        }
        func point(_ selector:String, after:Bool = false) async throws -> NSPoint {
            let result = try await evaluate("""
                const row=document.querySelector(selector)
                row.scrollIntoView({block:'nearest'})
                await syncMaterialTarget()
                const rect=row.getBoundingClientRect()
                return [rect.left+32,rect.top+rect.height*(after ? .75 : .25)]
                """,["selector":selector,"after":after])
            guard let xy = result as? [CGFloat] else { throw failure("Could not locate " + selector) }
            return ui.convert(NSPoint(x:xy[0],y:ui.isFlipped ? xy[1] : ui.bounds.height-xy[1]),to:nil)
        }
        func mouse(_ type:NSEvent.EventType,_ point:NSPoint) {
            NSApp.sendEvent(NSEvent.mouseEvent(with:type,location:point,modifierFlags:[],
                timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,
                eventNumber:1,clickCount:1,pressure:1)!)
        }
        let root = ui.materialProject
        guard let owners = try await evaluate("""
            const parent=current(),portal=todoProjects().find(p=>p.name==='门户端')
            return [portal.id,'todo:'+projectTodos(projectKey(parent))[0].id]
            """) as? [String], owners.count == 2 else { throw failure("Missing test tree owners") }
        let portal = owners[0], task = owners[1]
        let original = "验收清单.md", renamed = "验收清单 2.md"
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let drag = TestFileDrag(board:board)
        func selector(_ owner:String, _ file:String? = nil) -> String {
            if let file { return ".treeFile[data-owner='\(owner)'][data-file='copy-\(file)']" }
            return "[data-drop-owner='\(owner)']"
        }
        func names(_ owner:String) throws -> [String] {
            guard let files = try vault.materialTree(root)[owner] else { throw failure("Missing stored tree owner") }
            return try files.treeEntries().map(\.name)
        }
        func drop(_ destination:String, anchor:String? = nil, after:Bool = false) async throws {
            drag.draggingLocation = try await point(selector(destination,anchor),after:after)
            let canceled = TestFileDrag(board:board)
            canceled.draggingSequenceNumber = drag.draggingSequenceNumber
            canceled.draggingLocation = drag.draggingLocation
            canceled.draggingSource = drag.draggingSource
            canceled.draggingSourceOperationMask = drag.draggingSourceOperationMask
            _ = ui.draggingEntered(canceled)
            ui.draggingExited(canceled)
            drag.draggingSequenceNumber += 1
            let operation = ui.draggingUpdated(drag)
            ui.draggingEnded(canceled)
            let indicator = anchor == nil ? "treeDropTarget" : after ? "treeInsertAfter" : "treeInsertBefore"
            let shown = try await evaluate("return !!document.querySelector('.'+indicator)",["indicator":indicator]) as? Bool
            guard operation == drag.draggingSourceOperationMask else {
                throw failure("Drag operation \(operation.rawValue) for \(anchor ?? "heading"), \(ui.materialTreeZones.count) zones, point \(drag.draggingLocation)")
            }
            guard shown == true else { throw failure("Missing \(indicator) for \(anchor ?? "heading")") }
            guard ui.prepareForDragOperation(drag), ui.performDragOperation(drag)
            else { throw failure("AppKit rejected drop onto \(anchor ?? "heading")") }
            ui.draggingEnded(drag)
            _ = try await evaluate("""
                await new Promise(resolve=>setTimeout(resolve,80))
                for(let i=0;i<30&&$('.materialTree').writing;i++)await new Promise(resolve=>setTimeout(resolve,40))
                if($('.materialTree').writing||$('.treeDropTarget,.treeInsertBefore,.treeInsertAfter'))throw Error('drop state did not clear')
                """)
        }
        func beginTreeGesture(_ owner:String,_ name:String) async throws -> NSPoint {
            let start = try await point(selector(owner,name))
            mouse(.leftMouseDown,start)
            mouse(.leftMouseDragged,NSPoint(x:start.x+18,y:start.y))
            for _ in 0..<10 {
                if try await evaluate("return !$('.treeDragPreview').hidden") as? Bool == true { return start }
                try await Task.sleep(for:.milliseconds(25))
            }
            throw failure("Workspace preview did not appear for " + name)
        }

        enum CaptureInterruption { case focus, mouseRelease }
        func move(_ owner:String,_ name:String,to destination:String,anchor:String? = nil,
                  after:Bool = false, interrupted:CaptureInterruption? = nil) async throws {
            var items:[NSDraggingItem] = []
            ui.materialDragSource.testItems = { items = $0 }
            defer {
                ui.materialDragSource.testItems = nil
                ui.materialDragSource.finishTestDrag()
            }
            _ = try await beginTreeGesture(owner,name)
            let target = try await point(selector(destination,anchor),after:after)
            mouse(.leftMouseDragged,target)
            let indicator = anchor == nil ? "treeDropTarget" : after ? "treeInsertAfter" : "treeInsertBefore"
            let shown = try await evaluate("return !!document.querySelector('.'+indicator)",["indicator":indicator]) as? Bool
            guard shown == true, items.isEmpty, ui.materialDragSource.treeItem == nil
            else { throw failure("Workspace move did not keep its insertion marker without starting a system drag") }
            if let interrupted {
                switch interrupted {
                case .focus:
                    windowDidResignKey(Notification(name:NSWindow.didResignKeyNotification,object:window))
                case .mouseRelease:
                    // The capture utility consumes the release without changing WorkNook's key window.
                    let now = ProcessInfo.processInfo.systemUptime
                    ui.materialDragSource.recoverReleasedDrag(buttonDown:false,now:now)
                    ui.materialDragSource.recoverReleasedDrag(buttonDown:false,now:now+0.25)
                }
                let cleared = try await evaluate("return $('.treeDragPreview').hidden && !document.querySelector('.treeDropTarget,.treeInsertBefore,.treeInsertAfter')") as? Bool
                guard cleared == true else { throw failure("Capture overlay left a workspace gesture active") }
                return
            }
            mouse(.leftMouseUp,target)
            _ = try await evaluate("""
                await new Promise(resolve=>setTimeout(resolve,80))
                for(let i=0;i<30&&$('.materialTree').writing;i++)await new Promise(resolve=>setTimeout(resolve,40))
                if($('.materialTree').writing||!$('.treeDragPreview').hidden||
                   $('.treeDropTarget,.treeInsertBefore,.treeInsertAfter'))throw Error('workspace drop state did not clear')
                """)
        }

        func checkDragOut(_ owner:String,_ name:String) async throws {
            var items:[NSDraggingItem] = []
            ui.materialDragSource.testItems = { items = $0 }
            defer {
                ui.materialDragSource.testItems = nil
                ui.materialDragSource.finishTestDrag()
            }
            let start = try await beginTreeGesture(owner,name)
            guard items.isEmpty else { throw failure("System drag started before the cursor left the workspace") }
            mouse(.leftMouseDragged,window.convertPoint(fromScreen:NSPoint(x:window.frame.minX-20,y:window.frame.midY)))
            mouse(.leftMouseUp,start)
            guard items.count == 1, let writer = items.first?.item as? NSPasteboardWriting,
                  let expected = try vault.materialTree(root)[owner]?.folder.appendingPathComponent(name)
            else { throw failure("Leaving the workspace did not start a file drag for " + name) }
            guard let preview = items[0].imageComponents?.first?.contents as? NSImage,
                  preview.accessibilityDescription == name, preview.size.width > 34
            else { throw failure("Missing named file preview for tree drag of " + name) }
            board.clearContents()
            guard board.writeObjects([writer]),
                  ProjectFiles.files(from:board).first?.resolvingSymlinksInPath().path == expected.resolvingSymlinksInPath().path
            else { throw failure("Wrong file URL for tree drag of " + name) }
        }
        _ = try await evaluate("""
            const tree=$('.materialTree')
            tree.treeDrag({sequence:0,active:true,x:-1,y:-1})
            await tree.refresh()
            tree.treeDropStart()
            await syncMaterialTarget()
            await tree.treeDropFinish({to:current().id,message:'已更新资料'})
            """)
        guard !ui.materialTreeWriting, !ui.materialTreeZones.isEmpty
        else { throw failure("A previous drag prevented resynchronizing the drop locations") }
        try await checkDragOut(root,original)
        try await move(root,original,to:portal,anchor:original,interrupted:.focus)
        try await move(root,original,to:portal,anchor:original,interrupted:.mouseRelease)
        guard try names(root) == [original], try names(portal) == [original] else { throw failure("Interrupted drag moved a file") }
        try await move(root,original,to:portal,anchor:original)
        guard try names(root).isEmpty, try names(portal) == [renamed,original] else { throw failure("Wrong order after moving from parent to child") }
        try await move(portal,renamed,to:portal,anchor:original,after:true)
        guard try names(portal) == [original,renamed] else { throw failure("Wrong order after reordering the child") }
        try await move(portal,renamed,to:task)
        guard try names(task) == [renamed], try names(portal) == [original] else { throw failure("Wrong files after dropping on the empty task") }
        _ = try await evaluate("await $('.materialTree').importFiles('paste')")

        let incoming = fixture.appendingPathComponent("外部资料",isDirectory:true)
        try FileManager.default.createDirectory(at:incoming,withIntermediateDirectories:false)
        let sameName = incoming.appendingPathComponent(original)
        let folder = incoming.appendingPathComponent("测试文件夹",isDirectory:true)
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:false)
        try Data("external".utf8).write(to:sameName)
        try Data("nested".utf8).write(to:folder.appendingPathComponent("文件.txt"))
        try ProjectFiles.copy([sameName,folder],to:board)
        try await drop(root,anchor:original)
        guard try names(root) == [renamed,"测试文件夹",original],
              !FileManager.default.fileExists(atPath:sameName.path), !FileManager.default.fileExists(atPath:folder.path),
              let rootFolder = try vault.materialTree(root)[root]?.folder,
              try Data(contentsOf:rootFolder.appendingPathComponent("测试文件夹/文件.txt")) == Data("nested".utf8)
        else { throw failure("External move did not preserve order or file contents") }
        let copy = incoming.appendingPathComponent("外部副本.txt")
        try Data("copy".utf8).write(to:copy)
        board.clearContents()
        guard board.setString("https://example.test/",forType:.URL),MaterialDrop.format(board) == nil else {
            throw failure("Web link intercepted as a file")
        }
        board.clearContents()
        guard board.setString(copy.absoluteString,forType:.URL) else { throw failure("Cannot write file link") }
        drag.draggingSourceOperationMask = .copy
        try await drop(root,anchor:renamed,after:true)
        guard try names(root) == [renamed,"外部副本.txt","测试文件夹",original],
              FileManager.default.fileExists(atPath:copy.path) else { throw failure("Copy-only drop did not preserve the original and position") }
        drag.draggingSourceOperationMask = .move
        try await move(task,renamed,to:root,anchor:original,after:true)
        guard try names(task).isEmpty, try names(root).last == "验收清单 2 2.md" else { throw failure("Wrong order after moving from the task back to the parent") }
        print("PASS: capture focus interruption, workspace reordering, file URLs outside the window, and external drops")
    }

    // Drive the same main-window selection and profile path across three app processes.
    private func testRestart() async throws -> Bool {
        func runUI(_ code:String) async throws {
            let _:Any? = try await withCheckedThrowingContinuation { continuation in
                ui.callAsyncJavaScript(code,arguments:["originURL":testOrigin],in:nil,in:.page) { continuation.resume(with:$0) }
            }
        }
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
        func expect(_ title:String) async throws {
            for _ in 0..<100 {
                if let box = current, !box.view.loading, box.view.pageTitle == title,
                   box.kind != .mail || box.id == UserDefaults.standard.string(forKey:"lastMail").flatMap(UUID.init(uuidString:)) {
                    print("OK", title)
                    return
                }
                try await Task.sleep(for:.milliseconds(80))
            }
            print("Expected", title, "got", current?.view.pageTitle ?? "empty",
                  "loading", current?.view.loading ?? false, "kind", current?.kind.rawValue ?? "none",
                  "matches last mailbox", current?.id == UserDefaults.standard.string(forKey:"lastMail").flatMap(UUID.init(uuidString:)))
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
        func checkBoardDrag() async throws {
            // AppKit also sends these optional messages without a pending file drag.
            let pasteboard = NSPasteboard.withUniqueName()
            defer { pasteboard.releaseGlobally() }
            ui.draggingEnded(TestFileDrag(board:pasteboard))
            _ = ui.wantsPeriodicDraggingUpdates()

            func point(_ selector:String) async throws -> NSPoint {
                let coords = try await ui.callAsyncJavaScript("""
                    const r=document.querySelector(selector).getBoundingClientRect()
                    return [r.left+r.width/2,r.top+r.height/2]
                    """,arguments:["selector":selector],in:nil,contentWorld:.page)
                guard let xy = coords as? [CGFloat] else { throw failure("Missing board point") }
                return ui.convert(NSPoint(x:xy[0],y:ui.isFlipped ? xy[1] : ui.bounds.height-xy[1]),to:nil)
            }
            let start = try await point(".wg-lane[data-flow=pending] .wg-note")
            let target = try await point(".wg-lane[data-flow=doing] .wg-note")
            let outside = try await point(".wg-board .wg-bar")
            guard let surface = window.contentView?.hitTest(start), surface.isDescendant(of:ui)
            else { throw failure("Board is not in the workspace") }
            // Deliver mouse events to the hit view, even in a non-key test window.
            for end in [NSPoint(x:start.x+18,y:start.y),outside,target] {
                surface.mouseDown(with:mouseEvent(.leftMouseDown,start))
                surface.mouseDragged(with:mouseEvent(.leftMouseDragged,end))
                try await runUI("""
                    for(let i=0;i<40&&!$('.wg-floating');i++)await new Promise(r=>setTimeout(r,20))
                    if(!$('.wg-floating')||!$('.wg-note.is-moving'))throw Error('No floating board card')
                    """)
                if end == target {
                    try await runUI("if(!$('.wg-lane[data-flow=doing].is-target'))throw Error('Missing destination highlight')")
                    try await workspaceSnapshot("dashboard-drag")
                }
                surface.mouseUp(with:mouseEvent(.leftMouseUp,end))
                try await runUI("""
                    await new Promise(r=>setTimeout(r,100))
                    for(let i=0;i<60&&busy;i++)await new Promise(r=>setTimeout(r,25))
                    if(busy||!$('.wg-board')||$('.wg-floating,.wg-note.is-moving,.wg-lane.is-target'))
                      throw Error('Mouse release did not finish board move')
                    """)
                if end != target {
                    try await runUI("if(db.todos[2].status!=='pending')throw Error('Canceled move changed status')")
                }
            }
            guard let saved = try vault.read(),
                  let model = try JSONSerialization.jsonObject(with:Data(saved.utf8)) as? [String:Any],
                  let tasks = model["todos"] as? [[String:Any]], tasks.count == 9,
                  tasks[2]["status"] as? String == "doing" else { throw failure("Board move was not persisted") }
            surface.mouseDown(with:mouseEvent(.leftMouseDown,start))
            surface.mouseUp(with:mouseEvent(.leftMouseUp,start))
            try await runUI("""
                await new Promise(r=>setTimeout(r,100))
                if(section!=='todo'||current()!==db.todos[3]||todoStatus)throw Error('Click after drag did not open task')
                await run('dashboard')
                $('[data-section=todo]').click()
                """)
            print("PASS: native drag completion, canceled moves, saved cross-column board move and normal click")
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
        case "memo-search":
            try await testMemoMigration()
            try testFileIndexMigration()
            try await testFileSearch()
            let store = try vault.memoStorage()
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at:folder) }
            let parts = [
                "word/document.xml":#"<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>车辆保</w:t></w:r><w:r><w:t>险合同与理赔材料</w:t></w:r></w:p></w:body></w:document>"#,
                "xl/sharedStrings.xml":"<sst><si><t>商业保险</t></si><si><t>未使用的单元格</t></si></sst>",
                "xl/worksheets/sheet1.xml":#"<worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>2100</v></c></row></sheetData></worksheet>"#,
                "ppt/slides/slide1.xml":#"<a:sld xmlns:a="urn:a"><a:p><a:r><a:t>保险业务培训</a:t></a:r></a:p></a:sld>"#
            ]
            for (name,text) in parts {
                let file = folder.appendingPathComponent(name)
                try FileManager.default.createDirectory(at:file.deletingLastPathComponent(),withIntermediateDirectories:true)
                try Data(text.utf8).write(to:file)
            }
            let zip = Process()
            zip.executableURL = URL(fileURLWithPath:"/usr/bin/zip")
            zip.currentDirectoryURL = folder
            zip.arguments = ["-q","-r","fixture.zip","word","xl","ppt"]
            try zip.run()
            zip.waitUntilExit()
            let office = try Data(contentsOf:folder.appendingPathComponent("fixture.zip")).base64EncodedString()
            window.setContentSize(NSSize(width:1190,height:800))
            try await runUI("""
                await run('note')
                const root=$('#memoHost').shadowRoot,q=s=>root.querySelector(s)
                const check=(ok,msg)=>{if(!ok)throw Error(msg)}
                const files=new DataTransfer()
                const bytes=Uint8Array.from(atob('\(office)'),c=>c.charCodeAt(0))
                for(const name of ['条款.docx','年度支出.xlsx','分享会.pptx'])files.items.add(new File([bytes],name))
                const lines=Array.from({length:65},(_,i)=>'记录 '+i)
                lines[8]='';lines[31]='跨页保';lines[32]='险情记录'
                lines[46]='备注，保险单号 ＡＢ１２３４'
                lines[47]='备注，项目①号'
                lines[48]='前'.repeat(5600)+'项目 ⑩ 号'
                files.items.add(new File([lines.join('\\r\\n')],'记录.txt'))
                q('#quickTitle').value='车辆资料归档'
                q('#quickTitle').dispatchEvent(new Event('input'))
                q('#files').files=files.files
                q('#files').dispatchEvent(new Event('change'))
                const wait=async fn=>{for(let i=0;i<200&&!fn();i++)await new Promise(r=>setTimeout(r,40))}
                await wait(()=>q('.memoAttachment')&&!q('#record').disabled)
                await memoWorkspace.finish()
                const id=q('[data-attachment-id]').dataset.attachmentId
                const read=()=>native('memoCloud','filePrepare',{file:id})
                check((await read()).error==='file','draft was indexed')
                q('#record').click()
                await wait(()=>!q('.draftImage')&&q('.strip'))
                await memoWorkspace.finish()
                await wait(()=>memoWorkspace.recognition.counts().files===4)
                check(memoWorkspace.recognition.counts().files===4,'file indexing '+JSON.stringify(await native('memoCloud','fileList')))
                const state=JSON.parse(await native('memoLoad'))
                check(!state.notes[0].body.some(v=>v?.recognition),'documents entered recognition')
                q('[data-place=documents]').click()
                check(root.querySelectorAll('.fileResult').length===4&&!q('#legacyMedia'),'file library')
                const search=t=>{q('#keyword').value=t;q('#keyword').dispatchEvent(new Event('input'))}
                for(const [term,original,line] of [['项目1号','项目①号',48],['项目10号','项目 ⑩ 号',49]]){
                 search(term)
                 await wait(()=>q('.documentHit mark')?.textContent===original)
                 check(q('.documentHit mark')?.textContent===original&&q('.documentHit b').textContent==='第 '+line+' 行','original character and line '+term)
                }
                search('保险')
                await wait(()=>root.querySelectorAll('.documentHit mark').length===4)
                check(q('#asFiles').textContent==='文件 4'&&q('#asNotes').textContent==='记录 1','hits by file')
                check(root.querySelectorAll('.documentHit mark').length===4,'missing excerpts '+q('main').textContent)
                check([...root.querySelectorAll('.documentHit')].some(el=>el.querySelector('b').textContent==='第 47 行'&&el.querySelector('mark')?.textContent==='保险'),'grouped line label and highlight')
                check(!q('main').textContent.includes('未使用的单元格'),'unused sheet string')
                """)
            try await workspaceSnapshot("memo-document-hits")
            try await runUI("""
                const root=$('#memoHost').shadowRoot,q=s=>root.querySelector(s)
                const check=(ok,msg)=>{if(!ok)throw Error(msg)}
                const search=t=>{q('#keyword').value=t;q('#keyword').dispatchEvent(new Event('input'))}
                search('条款')
                check(q('.fileInfo b').textContent==='条款.docx','name match')
                """)
            try await Task.sleep(for:.milliseconds(250))
            try await workspaceSnapshot("memo-search")
            try await runUI("""
                const root=$('#memoHost').shadowRoot,q=s=>root.querySelector(s)
                if(q('#extraTags,#resultContent,#readAgain,[data-read-file],.fileSnippet'))throw Error('document recognition controls')
                if(!q('.fileName[data-open-file]'))throw Error('filename must open attachment')
                q('.fileOrigin').click()
                if(!q('.memoAttachment'))throw Error('source link')
                if(q('[data-file-result]'))throw Error('obsolete file tag control')
                """)
            let caches = try FileManager.default.contentsOfDirectory(at:store.root,includingPropertiesForKeys:nil)
                .filter { $0.lastPathComponent.hasPrefix("text-v1-file-") }
            precondition(caches.isEmpty)
            print("PASS: memo migration, office and text snippets, mixed PDF cache, scope and deletion")
            return true
        case "memo-cloud":
            let blankPhoto = Data(#"{"result":{"layoutParsingResults":[{"markdown":{"text":""}}]}}"#.utf8)
            let missingPage = Data(#"{"result":{"layoutParsingResults":[]}}"#.utf8)
            let missingText = Data(#"{"result":{"layoutParsingResults":[{"markdown":{}}]}}"#.utf8)
            let noText = try MemoCloud.pages(blankPhoto)
            precondition(noText.isEmpty)
            precondition((try? MemoCloud.pages(missingPage)) == nil)
            precondition((try? MemoCloud.pages(missingText)) == nil)
            let legacyStore = try vault.memoStorage()
            try legacyStore.write(Data(#"{"glm":"mock-legacy","siliconflow":"mock-siliconflow","siliconflow35":"mock-obsolete","imageModel":"siliconflow35","paddle":"mock-paddle"}"#.utf8),
                                  as:"recognition-keys")
            await memos.cloud.simulate { request in
                let url = request.url!,auth = request.value(forHTTPHeaderField:"Authorization")
                if url.host=="api.siliconflow.cn" || url.host=="open.bigmodel.cn" {
                    let json = try JSONSerialization.jsonObject(with:request.httpBody!) as! [String:Any]
                    if url.path=="/v1/embeddings" {
                        precondition(url.host=="api.siliconflow.cn" && auth=="Bearer mock-siliconflow")
                        let inputs=json["input"] as! [String]
                        precondition(inputs==["车头受损 保险杠 理赔"] || inputs==["交通碰撞"])
                        if json["model"] as? String=="BAAI/bge-m3" { return (Data(),503) }
                        precondition(json["model"] as? String=="BAAI/bge-large-zh-v1.5")
                        let vector=[Float](repeating:0.0625,count:1024)
                        return (try JSONSerialization.data(withJSONObject:["data":[["index":0,"embedding":vector]]]),200)
                    }
                    let messages = json["messages"] as? [[String:Any]]
                    let parts = messages?.first?["content"] as? [[String:Any]]
                    let image = (parts?.first?["image_url"] as? [String:String])?["url"] ?? ""
                    precondition(image.hasPrefix("data:image/"))
                    let sample = image.hasPrefix("data:image/png;")
                    if url.host=="open.bigmodel.cn" {
                        precondition(json["model"] as? String=="glm-4.6v-flash" && auth=="Bearer mock-legacy")
                        precondition((json["thinking"] as? [String:String])?["type"]=="disabled")
                        if !sample { return (Data(#"{"error":{"code":"1305"}}"#.utf8),429) }
                    } else {
                        precondition(json["enable_thinking"] as? Bool==false && auth=="Bearer mock-siliconflow")
                        if json["model"] as? String=="Qwen/Qwen3.5-4B" {
                            if !sample { return (Data(),429) }
                        } else {
                            precondition(json["model"] as? String=="Qwen/Qwen3.5-35B-A3B" && !sample)
                        }
                    }
                    let answer = #"{"description":"车头受损","objects":["保险杠"],"relatedKeywords":["理赔"]}"#
                    let data = try JSONSerialization.data(withJSONObject:["choices":[["message":["content":answer]]]])
                    return (data,200)
                }
                if url.host=="result.bcebos.com" {
                    precondition(auth==nil)
                    return (Data(#"{"result":{"layoutParsingResults":[{"markdown":{"text":"事故记录"}}]}}"#.utf8),200)
                }
                precondition(auth=="Bearer mock-paddle-edit" && url.host=="paddleocr.aistudio-app.com")
                if request.httpMethod=="POST" {
                    precondition(request.httpBody!.range(of:Data("PaddleOCR-VL-1.8".utf8)) != nil)
                    return (Data(#"{"data":{"jobId":"test-job"}}"#.utf8),200)
                }
                precondition(url.lastPathComponent=="test-job")
                return (Data(#"{"data":{"state":"done","resultUrl":{"jsonUrl":"https://result.bcebos.com/sample"}}}"#.utf8),200)
            }
            precondition(!MemoCloud.allowedResult(URL(string:"https://bcebos.com.invalid/sample")!))
            precondition(!MemoCloud.allowedResult(URL(string:"http://result.bcebos.com/sample")!))
            window.setContentSize(NSSize(width:1190,height:800))
            try await runUI("""
                await run('settings')
                await run('recognitionSettings')
                const form=$('#dialog.recognitionDialog')
                if(!form||form.querySelector('[type=submit]').disabled||!form.querySelector('#documentModels')||!form.querySelector('#imageModels'))throw Error('Missing recognition settings')
                if(form.textContent.includes('识别统计'))throw Error('Unexpected recognition statistics')
                """)
            try await Task.sleep(for:.milliseconds(450))
            try await workspaceSnapshot("memo-cloud-settings")
            let sample = NSTextField(labelWithString:"LocalPolicyNumber")
            sample.frame = NSRect(x:0,y:0,width:360,height:80)
            let pdf = sample.dataWithPDF(inside:sample.bounds).base64EncodedString()
            try await runUI("""
                const check=(v,msg)=>{if(!v)throw Error(msg)}
                const wait=async test=>{for(let i=0;i<430;i++){if(test())return;await new Promise(r=>setTimeout(r,60))}throw Error('timeout')}
                const legacy=await native('memoCloud','status')
                check(legacy.paddle&&legacy.siliconflow&&legacy.storedGlm&&!legacy.glm&&!legacy.siliconflow35,'legacy keys')
                const row=model=>$('[data-service="'+model+'"]')
                const input=(model,value)=>{
                 const field=row(model).querySelector('input')
                 check(!field.hidden&&!field.disabled,'hidden '+model)
                 field.value=value
                 field.dispatchEvent(new Event('input'))
                }
                const submit=async()=>{
                 $('#dialog [type=submit]').click()
                 await wait(()=>$('.settingsUpdate'))
                 await run('recognitionSettings')
                }
                for(const service of ['paddle','siliconflow']){
                 const el=row(service)
                 check(!el.hidden&&el.querySelector('input').hidden,'saved key should collapse')
                 el.querySelector('.recognitionEdit').click()
                 input(service,'mock-cancel')
                 el.querySelector('.recognitionEdit').click()
                 check(el.querySelector('input').hidden&&!el.querySelector('input').value,'cancel edit')
                }
                check(!row('siliconflow35')&&row('glm').hidden&&$('#recognitionPicker').hidden,'model list')
                $('#imageModels .recognitionAdd').click()
                check(!$('#recognitionPicker').hidden,'missing picker')
                $('.recognitionChoice').click()
                check(!row('glm').hidden&&row('glm').querySelector('input').hidden,'missing saved GLM')
                row('paddle').querySelector('.recognitionEdit').click()
                input('paddle','mock-paddle-edit')
                for(const service of ['paddle','siliconflow','glm']){
                 const el=row(service)
                 el.querySelector('.recognitionTest').click()
                 await wait(()=>el.querySelector('small').textContent.includes('连接成功'))
                }
                await submit()
                const status=await native('memoCloud','status')
                check(status.paddle&&status.siliconflow&&status.glm&&!JSON.stringify(status).includes('mock'),'activation or credential leak')
                check(!row('glm').hidden&&$('.recognitionAdd').hidden,'GLM not restored')
                for(const service of ['paddle','siliconflow','glm']){
                 if(service!=='glm')row(service).querySelector('.recognitionEdit').click()
                 row(service).querySelector('.recognitionRemove').click()
                }
                await submit()
                check(!row('paddle').querySelector('input').hidden&&!row('siliconflow').querySelector('input').hidden&&row('glm').hidden,'first use fields')
                check(!(await native('memoCloud','status')).siliconflow,'stale 35B key')
                """)
            try await Task.sleep(for:.milliseconds(250))
            try await workspaceSnapshot("memo-cloud-first")
            try await runUI("""
                const check=(v,msg)=>{if(!v)throw Error(msg)}
                const wait=async test=>{for(let i=0;i<430;i++){if(test())return;await new Promise(r=>setTimeout(r,60))}throw Error('timeout')}
                $('.recognitionAdd').click()
                $('.recognitionChoice').click()
                for(const [model,key] of Object.entries({glm:'mock-legacy',siliconflow:'mock-siliconflow',paddle:'mock-paddle-edit'})){
                 const field=$('[data-service="'+model+'"] input')
                 check(!field.hidden&&!field.disabled,'missing input')
                 field.value=key
                 field.dispatchEvent(new Event('input'))
                }
                $('#dialog [type=submit]').click()
                await wait(()=>$('.settingsUpdate'))
                await run('recognitionSettings')
                check(!$('.recognitionService:not([hidden]) input:not([hidden])'),'saved input visible')
                """)
            try await Task.sleep(for:.milliseconds(250))
            try await workspaceSnapshot("memo-cloud-added")
            try await runUI("""
                const check=(v,msg)=>{if(!v)throw Error(msg)}
                const wait=async test=>{for(let i=0;i<430;i++){if(test())return;await new Promise(r=>setTimeout(r,60))}throw Error('timeout')}
                await run('close')
                await run('note')
                const root=$('#memoHost').shadowRoot,q=s=>root.querySelector(s)
                const canvas=document.createElement('canvas')
                canvas.width=960;canvas.height=300
                const ctx=canvas.getContext('2d')
                ctx.fillStyle='white';ctx.fillRect(0,0,960,300)
                ctx.fillStyle='black';ctx.font='bold 68px Arial';ctx.fillText('WorkNook 2026',60,165)
                const files=new DataTransfer()
                files.items.add(new File([await new Promise(r=>canvas.toBlob(r))],'demo.png',{type:'image/png'}))
                const pdf=Uint8Array.from(atob('\(pdf)'),c=>c.charCodeAt(0))
                files.items.add(new File([pdf],'sample.pdf',{type:'application/pdf'}))
                q('#files').files=files.files
                q('#files').dispatchEvent(new Event('change'))
                await wait(()=>q('.draftImage')&&!q('#record').disabled)
                q('#record').click()
                await wait(()=>memoWorkspace.recognition.counts().photos===1)
                await memoWorkspace.finish()
                const json=await native('memoLoad'),item=JSON.parse(json).notes[0].body.find(i=>i?.file)
                check(!json.includes('mock')&&item.ocr.length&&item.recognition.glm.provider==='siliconflow35'&&item.recognition.paddle.text==='事故记录','fallback result missing')
                q('[data-place=documents]').click()
                q('#keyword').value='LocalPolicyNumber';q('#keyword').dispatchEvent(new Event('input'))
                await wait(()=>q('.documentHit mark')?.textContent==='LocalPolicyNumber')
                check(q('.documentHit mark')&&!json.includes('LocalPolicyNumber'),'local PDF hit without embedded text')
                const attachment=JSON.parse(json).notes[0].body.find(i=>i?.kind==='file')
                check(attachment&&!attachment.recognition,'PDF queued')
                check((await native('memoCloud','read',{file:attachment.file,pdf:true,service:'paddle'})).error==='file','PDF allowed')
                q('#asNotes').click()
                for(const term of ['理赔','保险杠','事故记录','WorkNook']){
                  q('#keyword').value=term;q('#keyword').dispatchEvent(new Event('input'))
                  check(q('.matchInfo mark')?.textContent===term,'search error '+term)
                }
                q('.matchInfo').click()
                q('#readImage').click()
                check(!q('#extraTags')&&!q('#sheet').textContent.includes('自定义检索词'),'obsolete photo tags')
                check(q('#resultContent').textContent.includes('保险杠')&&q('#resultContent').textContent.includes('Qwen3.5-35B-A3B'),'model or result missing')
                """)
            try await Task.sleep(for:.milliseconds(250))
            try await workspaceSnapshot("memo-cloud-results")
            try await runUI("""
                const root=$('#memoHost').shadowRoot,q=s=>root.querySelector(s)
                q('#readDone').click()
                q('#origin').click()
                if(!q('figure .frame')||!q('figure .remove')||q('figcaption,figure .prompt,.imageResult'))throw Error('image editor actions')
                """)
            try await Task.sleep(for:.milliseconds(250))
            try await workspaceSnapshot("memo-image-editor")
            try await runUI("""
                const root=$('#memoHost').shadowRoot,q=s=>root.querySelector(s)
                q('#return').click()
                q('#keyword').value='交通碰撞'
                q('#keyword').dispatchEvent(new Event('input'))
                if(q('.picture,#searchPhotos')||!q('#asPhotos[aria-busy=true]')||!q('.semanticStatus'))throw Error('automatic search did not start')
                """)
            try await workspaceSnapshot("memo-vectors-loading")
            try await runUI("""
                const root=$('#memoHost').shadowRoot,q=s=>root.querySelector(s)
                const deadline=Date.now()+12000
                while(!q('.picture')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,60))
                if(q('.semanticMatches .picture img')?.alt!=='demo.png'||q('.semanticTitle')?.textContent!=='其他相关内容')
                 throw Error('missing semantic photo: '+q('main').textContent.slice(0,180))
                if(!q('#asNotes[aria-pressed=true]')||q('#asPhotos[aria-busy=true],.semanticStatus'))throw Error('record search did not finish')
                if(q('#asFiles').textContent!=='文件 0'||q('#asNotes').textContent!=='记录 0')throw Error('vector leaked to notes')
                """)
            try await workspaceSnapshot("memo-vectors")
            let store = try vault.memoStorage()
            let vectorFile = try Data(contentsOf:store.root.appendingPathComponent(MemoPhotoDB.filename))
            precondition(vectorFile.starts(with:Data("SQLite format 3".utf8)))
            precondition(vectorFile.range(of:Data("车头受损".utf8)) == nil)
            let sampleVector = [Float](repeating:0.0625,count:1024).withUnsafeBytes { Data($0) }
            precondition(vectorFile.range(of:sampleVector.prefix(128)) != nil && vectorFile.range(of:Data("USING vec0".utf8)) != nil)
            let saved = try JSONSerialization.jsonObject(with:Data(store.index().utf8)) as! [String:Any]
            let row = (saved["notes"] as! [[String:Any]])[0]
            let id = (row["body"] as! [Any]).compactMap { ($0 as? [String:Any])?["file"] as? String }.first!
            let reopen = try MemoPhotoDB(storage:store,photos:[id:"车头受损 保险杠 理赔"])
            let fallback = try reopen.search(sampleVector,model:MemoPhotoDB.models[1],scope:[id])
            let primary = try reopen.search(sampleVector,model:MemoPhotoDB.models[0])
            precondition(fallback.first?["file"] as? String==id && primary.isEmpty)
            try reopen.retire([id])
            let removed = try reopen.search(sampleVector,model:MemoPhotoDB.models[1])
            precondition(removed.isEmpty)
            let encrypted = try Data(contentsOf:store.root.appendingPathComponent("recognition-keys"))
            precondition(encrypted.range(of:Data("mock-".utf8))==nil)
            print("PASS: smart recognition settings, encrypted credentials, automatic model fallback, search and results")
            return true
        case "memo-attachment-drag":
            try await runUI("""
                await run('note')
                const root=$('#memoHost').shadowRoot
                const files=new DataTransfer()
                files.items.add(new File(['拖出测试内容'],'演示文稿.pptx',{type:'application/vnd.openxmlformats-officedocument.presentationml.presentation'}))
                files.items.add(new File(['第二份资料'],'清单.txt',{type:'text/plain'}))
                const picker=root.querySelector('#files')
                picker.files=files.files
                picker.dispatchEvent(new Event('change'))
                for(let i=0;i<100&&!root.querySelector('[data-open-file]');i++)await new Promise(resolve=>setTimeout(resolve,30))
                const cards=root.querySelectorAll('.memoAttachment')
                if(cards.length!==2||cards[0].parentElement!==cards[1].parentElement||cards[0].nextElementSibling!==cards[1])
                    throw Error('Attachments must share a row without an editor block between them')
                root.querySelector('#expand').click()
                if(root.querySelector('.memoAttachments')?.children.length!==2)throw Error('Expanded editor lost the attachment group')
                """)
            var items:[NSDraggingItem] = []
            ui.materialDragSource.testItems = { items = $0 }
            defer {
                ui.materialDragSource.testItems = nil
                ui.materialDragSource.finishTestDrag()
                memos.cleanOpenedAttachments()
            }
            let result = try await ui.callAsyncJavaScript("""
                const rect=$('#memoHost').shadowRoot.querySelector('[data-open-file]').getBoundingClientRect()
                return [rect.x+rect.width/2,rect.y+rect.height/2]
                """,arguments:[:],in:nil,contentWorld:.page)
            guard let xy = result as? [CGFloat] else { throw failure("Missing memo attachment bounds") }
            let point = ui.convert(NSPoint(x:xy[0],y:ui.isFlipped ? xy[1] : ui.bounds.height-xy[1]),to:nil)
            _ = ui.materialDragSource.track(mouseEvent(.leftMouseDown,point),in:self)
            _ = ui.materialDragSource.track(mouseEvent(.leftMouseDragged,NSPoint(x:point.x+12,y:point.y)),in:self)
            for _ in 0..<40 where items.isEmpty { try await Task.sleep(for:.milliseconds(30)) }
            let board = NSPasteboard.withUniqueName()
            defer { board.releaseGlobally() }
            let writers = items.compactMap { $0.item as? NSPasteboardWriting }
            guard writers.count == 1,board.writeObjects(writers) else { throw failure("Missing file on memo drag pasteboard") }
            let urls = ProjectFiles.files(from:board)
            guard let file = urls.first,file.lastPathComponent == "演示文稿.pptx",
                  try String(contentsOf:file,encoding:.utf8) == "拖出测试内容" else {
                throw failure("Memo drag did not produce an intact attachment copy")
            }
            try await runUI("""
                const root=$('#memoHost').shadowRoot
                if(root.querySelectorAll('.memoAttachment').length!==2)throw Error('Drag removed a source attachment')
                if(!await memoWorkspace.finish())throw Error('Could not save the draft')
                """)
            print("PASS: grouped attachments in both editors and native memo attachment drag file URL")
            return false
        case "memo-input":
            window.setContentSize(NSSize(width:1190,height:800))
            window.ignoresMouseEvents = false
            window.alphaValue = 1
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps:true)
            window.focusWorkspace()
            try await runUI("await run('note')")
            func memoClick(_ selector:String) async throws {
                let result = try await ui.callAsyncJavaScript("""
                    const button=$('#memoHost').shadowRoot.querySelector(selector)
                    const rect=button.getBoundingClientRect()
                    window.memoTestClick=new Promise(resolve=>{
                        const timer=setTimeout(()=>resolve(false),1200)
                        button.addEventListener('click',()=>{clearTimeout(timer);resolve(true)},{once:true})
                    })
                    return [rect.x+rect.width/2,rect.y+rect.height/2]
                    """,arguments:["selector":selector],in:nil,contentWorld:.page)
                guard let xy = result as? [CGFloat] else { throw failure("Missing memo control") }
                let point = ui.convert(NSPoint(x:xy[0],y:ui.isFlipped ? xy[1] : ui.bounds.height-xy[1]),to:nil)
                for type in [NSEvent.EventType.mouseMoved,.leftMouseDown,.leftMouseUp] {
                    NSApp.sendEvent(mouseEvent(type,point))
                    try await Task.sleep(for:.milliseconds(35))
                }
                try await runUI("if(!await window.memoTestClick)throw Error('Memo click was not delivered to \(selector)')")
            }
            func compose(_ text:String, candidate:Bool = false) async throws {
                guard let client = window.firstResponder as? NSTextInputClient else { throw failure("Missing memo input client") }
                let unspecified = NSRange(location:NSNotFound,length:0)
                client.setMarkedText("han",selectedRange:NSRange(location:3,length:0),replacementRange:unspecified)
                try await Task.sleep(for:.milliseconds(80))
                if candidate {
                    client.insertText(text,replacementRange:unspecified)
                } else {
                    client.setMarkedText(text,selectedRange:NSRange(location:text.utf16.count,length:0),replacementRange:unspecified)
                    try await Task.sleep(for:.milliseconds(80))
                    client.unmarkText()
                }
                try await Task.sleep(for:.milliseconds(100))
            }
            try await runUI("$('#memoHost').shadowRoot.querySelector('[data-place=all]').click()")
            for candidate in [false,true] {
                try await runUI("$('#memoHost').shadowRoot.querySelector('#keyword').focus()")
                try await Task.sleep(for:.milliseconds(100))
                try await compose("汽车",candidate:candidate)
                try await runUI("""
                    const q=s=>$('#memoHost').shadowRoot.querySelector(s)
                    if(q('#keyword').value!=='汽车'||q('#clear').hidden||!q('#asNotes')||!q('.results').textContent.includes('汽车'))
                        throw Error('IME commit did not start search: '+q('#keyword').value+' / '+q('main h1').textContent)
                    q('#clear').click()
                    if(!q('[data-place=all][aria-pressed=true]'))throw Error('Clearing search lost the original view')
                    """)
            }
            try await runUI("$('#memoHost').shadowRoot.querySelector('[data-place=day]').click()")
            try await Task.sleep(for:.milliseconds(250))
            for editor in ["#thought",".prose"] {
                if editor == ".prose" { try await memoClick("#expand") }
                try await memoClick(editor)
                for (command,text,candidate) in [("bold","甲",false),("italic","乙",false),("italic","丙",true),("bold","丁",false)] {
                    try await memoClick("#format")
                    try await memoClick("[data-cmd=\(command)]")
                    try await runUI("if(!$('#memoHost').shadowRoot.querySelector('#floating').hidden)throw Error('Format popup stayed open')")
                    try await compose(text,candidate:candidate)
                }
                try await compose("戊",candidate:true)
                try await runUI("""
                    const el=$('#memoHost').shadowRoot.querySelector('\(editor)')
                    const actual=memoParagraphs(el.innerHTML).flatMap(p=>p.runs||[]).flatMap(run=>
                        [...run.text].map(char=>[char,run.flags.includes('b'),run.flags.includes('i')]))
                    const expected=[['甲',true,false],['乙',true,true],['丙',true,false],['丁',false,false],['戊',false,false]]
                    if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error('IME typing formats '+el.innerHTML)
                    el.textContent=''
                    el.dispatchEvent(new Event('input',{bubbles:true}))
                    """)
            }
            print("PASS: native Chinese IME search, marked text and commits in both editors")
            return false
        case "memo","memo-reopen":
            let initial = ProcessInfo.processInfo.environment["NOOK_PHASE"] == "memo"
            let destination = URL(fileURLWithPath:".build/memo-output-"+profileRun!.uuidString,isDirectory:true)
            try FileManager.default.createDirectory(at:destination,withIntermediateDirectories:true)
            testOpenPanel = { panel in
                precondition(panel.canChooseDirectories && !panel.canChooseFiles)
                return [destination]
            }
            let attachmentCopy = destination.appendingPathComponent("attachment-copy.txt")
            testSavePanel = { panel in
                precondition(panel.nameFieldStringValue == "访谈提纲.txt")
                return attachmentCopy
            }
            var openedAttachments:[URL] = []
            testOpenExternal = { file in
                precondition(file.lastPathComponent == "访谈提纲.txt")
                precondition(file.deletingLastPathComponent().lastPathComponent.hasPrefix("WorkNook-attachment-"))
                precondition((try? String(contentsOf:file,encoding:.utf8)) == "测试附件内容")
                openedAttachments.append(file)
                return true
            }
            let source = Bundle.main.url(forResource:"test",withExtension:"js")!
            let code = try String(contentsOf:source,encoding:.utf8)
            let phases = initial ? ["memo","memo-all","memo-small","memo-batch","memo-export"] : ["memo-reopen"]
            for stage in phases {
                window.setContentSize(stage=="memo-small" ? NSSize(width:940,height:620) : NSSize(width:1290,height:836))
                try await runUI("const stage='\(stage)'\n" + code)
                print("PASS", stage)
                if stage != "memo-export" {
                    try await Task.sleep(for:.milliseconds(350))
                    try await workspaceSnapshot(stage)
                }
            }
            let store = try vault.memoStorage()
            precondition(openedAttachments.count == 1)
            memos.cleanOpenedAttachments()
            precondition(!FileManager.default.fileExists(atPath:openedAttachments[0].path))
            let bytes = try Data(contentsOf:store.content.appendingPathComponent("records"))
            precondition(bytes.range(of:Data("工作室常用链接".utf8)) != nil)
            let limit = MemoDocument.height*2/5
            precondition(!MemoDocument.needsPage(remaining:limit))
            precondition(MemoDocument.needsPage(remaining:limit-0.01))
            if initial {
                try await runUI("""
                    const root=$('#memoHost').shadowRoot
                    const title=root.querySelector('.article h1')
                    title.textContent='关闭窗口时自动保存'
                    title.dispatchEvent(new Event('input',{bubbles:true}))
                    """)
                window.performClose(nil)
                for _ in 0..<100 where window.isVisible { try await Task.sleep(for:.milliseconds(50)) }
                guard !window.isVisible else { throw failure("Memo close blocked by a save prompt") }
                let saved = try Data(contentsOf:store.content.appendingPathComponent("records"))
                guard saved.range(of:Data("关闭窗口时自动保存".utf8)) != nil else { throw failure("Window closed before saving") }
                print("PASS memo window close and automatic save")
                guard let word = testMaterialOp?.1.first,word.lastPathComponent=="工作日志 (2).docx" else {
                    throw failure("Missing the second Word export")
                }
                let unzip = Process(), output = Pipe()
                unzip.executableURL = URL(fileURLWithPath:"/usr/bin/unzip")
                unzip.arguments = ["-p",word.path,"word/document.xml"]
                unzip.standardOutput = output
                try unzip.run()
                let xml = output.fileHandleForReading.readDataToEndOfFile()
                unzip.waitUntilExit()
                guard unzip.terminationStatus == 0 else { throw failure("Could not read the Word export") }
                let document = try XMLDocument(data:xml)
                let breaks = try document.nodes(forXPath:"//w:br | //w:body/w:p[not(w:r or w:pPr/w:pageBreakBefore)]")
                let paragraphs = try document.nodes(forXPath:"//w:body/w:p/w:r/w:t").compactMap(\.stringValue).joined()
                let cells = try document.nodes(forXPath:"//w:tc/w:p").map { $0.stringValue ?? "" }
                let longText = String(repeating:"新版先把搜索做顺手。输入关键词后，直接显示匹配的那一行。",count:5)
                guard breaks.isEmpty,paragraphs.contains(longText),paragraphs.contains("表格后的正文"),
                      cells == [String(repeating:"会议记录。",count:16),""] else {
                    throw failure("Word export inserted a layout break or lost paragraph or table content")
                }
                let copied = try String(contentsOf:attachmentCopy,encoding:.utf8)
                precondition(copied == "测试附件内容")
                let attachments = try FileManager.default.contentsOfDirectory(at:store.content,includingPropertiesForKeys:nil)
                    .filter { $0.lastPathComponent.hasPrefix("file-") }
                precondition(attachments.count == 1)
                let attachment = try Data(contentsOf:attachments[0])
                precondition(attachment == Data(copied.utf8))
            } else {
                vault.cleanup()
            }
            return true
        case "dashboard":
            let file = Bundle.main.url(forResource:"test",withExtension:"js")!
            let code = try String(contentsOf:file,encoding:.utf8)
            for (stage,width,height) in [("dashboard",952,630),("dashboard-hover",952,630),("dashboard-wide",1450,820),
                                         ("dashboard-board",940,620),("dashboard-projects",1280,778),
                                         ("dashboard-links",940,620)] {
                window.setContentSize(NSSize(width:width,height:height))
                try await runUI("const stage='\(stage)'\n" + code)
                try await Task.sleep(for:.milliseconds(320))
                try await workspaceSnapshot(stage)
                if stage == "dashboard-board" { try await checkBoardDrag() }
            }
            print("PASS: dashboard counts, project links, status previews, shortcuts and navigation")
            return false
        case "mailbox-add", "duplicate-add":
            let file = Bundle.main.url(forResource:"test",withExtension:"js")!
            let code = try String(contentsOf:file,encoding:.utf8)
            let stage = ProcessInfo.processInfo.environment["NOOK_PHASE"]!
            try await runUI("const stage='\(stage)'\n" + code)
            if stage == "mailbox-add" {
                print("PASS: provider matching, saving without a login URL, and adding the URL later")
            } else {
                print("PASS: duplicate mailbox and account cancellation preserves the form; continuing saves a separate record")
            }
            return false
        case "account":
            let file = Bundle.main.url(forResource:"test",withExtension:"js")!
            let code = try String(contentsOf:file,encoding:.utf8)
            for (stage,width,height) in [("account",940,620),("account-mail-edit",940,620),("account-mail-detail",940,620),
                                         ("mail-accounts",1280,778),("account-mail-login",940,620)] {
                window.setContentSize(NSSize(width:width,height:height))
                try await Task.sleep(for:.milliseconds(150))
                try await runUI("const stage='\(stage)'\n" + code)
                try await workspaceSnapshot(stage)
            }
            print("PASS: account fields, mailbox links, isolated credentials and preserved legacy data")
            return false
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
        case "todos", "tree-paste":
            let fixture = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
            try FileManager.default.createDirectory(at:fixture,withIntermediateDirectories:false)
            defer { try? FileManager.default.removeItem(at:fixture) }
            let attachment = fixture.appendingPathComponent("验收清单.md")
            try Data("test".utf8).write(to:attachment)
            testMaterialSelection = [attachment]
            try ProjectFiles.copy([attachment],to:materialClipboard)
            defer { materialClipboard.releaseGlobally() }
            let file = Bundle.main.url(forResource:"test",withExtension:"js")!
            let code = try String(contentsOf:file,encoding:.utf8)
            let stages = [("todos",1280,778),("todo-group-menu",1280,778),("todo-group-status",1280,778),("todo-filter",940,620),("todo-edit",940,620),("todo-finish",1280,778),("todo-project-owner",940,620),("todo-project-tree",1280,778),("todo-tree-materials",940,620),
                ("todo-material-overview",1280,778),("todo-material-compact",940,620),("todo-material-move",940,620),
                ("todo-bulk-menu",1280,778),("todo-bulk-transfer",940,620),("todo-bulk-finish",1280,778),("todo-picker-match",940,620),("todo-unlinked-menu",940,620),("todo-status-row-menu",1280,778),("todo-unlinked-delete",940,620),("todo-project-cascade",940,620),("todo-project-cascade-finish",1280,778),
                ("todo-nested-projects",940,620),("todo-material-paste",1280,778)]
            let pasteOnly = ProcessInfo.processInfo.environment["NOOK_PHASE"] == "tree-paste"
            for (stage,width,height) in pasteOnly ? [("todo-material-paste",1280,778)] : stages {
                window.setContentSize(NSSize(width:width,height:height))
                try await Task.sleep(for:.milliseconds(150))
                if stage == "todo-material-paste" { try ProjectFiles.copy([attachment],to:materialClipboard) }
                try await runUI("const stage='\(stage)'\n" + code)
                if stage == "todo-tree-materials" {
                    let task = ui.materialProject
                    guard task.hasPrefix("todo:") else { throw VaultFailure.invalid }
                    try await dropOnMaterialPanel(materialClipboard,operation:.copy)
                    let files = try vault.materialFiles(task)
                    guard try files.entries().count == 2, FileManager.default.fileExists(atPath:attachment.path)
                    else { throw VaultFailure.invalid }
                    let duplicate = files.folder.appendingPathComponent("验收清单 2.md")
                    try FileManager.default.moveItem(at:duplicate,to:fixture.appendingPathComponent("待办副本.md"))
                }
                if stage == "todo-material-move" { try await checkTreeDrag(in:fixture) }
                try await workspaceSnapshot(stage)
                if stage == "todos" {
                    let root = FileManager.default.temporaryDirectory.appendingPathComponent("local.nook.test." + profileRun!.uuidString + ".materials")
                    let names = try FileManager.default.contentsOfDirectory(atPath:root.path)
                    guard Set(names) == ["日志管理助手","AI 工作台","网上留言簿"] else { throw VaultFailure.invalid }
                }
                if stage == "todo-material-overview" {
                    func failure(_ step:String) -> NSError {
                        NSError(domain:"Material tree selection test",code:1,userInfo:[NSLocalizedDescriptionKey:step])
                    }
                    guard ui.materialTarget != nil, ui.materialTree, testMaterialOp == nil else {
                        throw failure("Single-click in the material tree should select without opening")
                    }
                    try await shortcut("c",8)
                    let copied = ProjectFiles.files(from:materialClipboard)
                    guard copied.count == 1, let file = copied.first, file.lastPathComponent == attachment.lastPathComponent,
                          file.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent.hasSuffix(".todo-materials")
                    else { throw failure("Command-C should copy only the selected task attachment") }
                    try ProjectFiles.copy([attachment],to:materialClipboard)
                    try await runUI("""
                        const file=$('.treeFile[aria-pressed=true]')
                        file.querySelector('bdi').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}))
                        """)
                    try await Task.sleep(for:.milliseconds(100))
                    guard testMaterialOp?.0 == "open",
                          testMaterialOp?.1.first?.resolvingSymlinksInPath().path == file.resolvingSymlinksInPath().path else {
                        throw failure("Double-click should open the selected task attachment")
                    }
                    try await runUI("""
                        $('.treeFile[aria-pressed=true]').closest('[data-branch]').querySelector('.treeToggle').click()
                        """)
                }
                if stage == "todo-project-cascade-finish" {
                    let tasks = FileManager.default.temporaryDirectory.appendingPathComponent("local.nook.test." + profileRun!.uuidString + ".todo-materials")
                    let taskTrash = try FileManager.default.contentsOfDirectory(atPath:tasks.appendingPathComponent("test-trash").path)
                    // Moving the last attachment away leaves the direct task's empty folder to trash on deletion.
                    guard taskTrash.count == 3, FileManager.default.fileExists(atPath:attachment.path) else { throw VaultFailure.invalid }

                    let root = FileManager.default.temporaryDirectory.appendingPathComponent("local.nook.test." + profileRun!.uuidString + ".materials")
                    let names = try FileManager.default.contentsOfDirectory(atPath:root.path)
                    let trashed = try FileManager.default.contentsOfDirectory(atPath:root.appendingPathComponent("test-trash").path)
                    guard Set(names).isDisjoint(with:["待移除父项目","待移除子项目甲","待移除子项目乙"]),
                          names.contains("运营端"),names.contains("门户端"),trashed.count == 4 else { throw VaultFailure.invalid }
                }
            }
            print(pasteOnly ? "PASS: targeted paste into projects, tasks and file gaps" :
                "PASS: todo editing, project folders, grouping, detail navigation and persistence")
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
            let board = NSPasteboard.withUniqueName()
            defer { board.releaseGlobally() }
            try ProjectFiles.copy([moved],to:board)
            try ProjectFiles.copy([subdir,slides],to:materialClipboard)
            try await runUI("""
                if($('.materialDrop .pickFiles')?.textContent.trim()!=='从磁盘选择导入'||$('.pasteFiles')||$('#dialog .primary').textContent!=='确认'||
                   !$('#dialog .primary').disabled)throw Error('batch dialog')
                await $('.materials').importFiles('paste')
                if($$('.pendingRow').length!==2||$('.materialRow'))throw Error('early paste')
                """)
            try await dropOnMaterialPanel(board,operation:.copy)
            guard ui.pendingFiles.count == 3, ui.pendingFiles.values.allSatisfy({ !$0.move }) else { throw VaultFailure.invalid }
            ui.materialDrop = try MaterialDrop(receivers:[TestMaterialPromise()])
            try await runUI("""
                await $('.materials').importFiles('drop')
                if($$('.pendingRow').length!==5||$('.pendingList').innerText.includes('移动'))throw Error('copy-only drop')
                """)
            guard let promised = ui.pendingFiles.values.first(where:{ $0.url.lastPathComponent == "聊天目录" })?.url,
                  try Data(contentsOf:promised.appendingPathComponent("内容.txt")) == Data("nested".utf8)
            else { throw VaultFailure.invalid }
            try await runUI("""
                $('#dialog .cancel').click()
                """)
            guard try files.entries().isEmpty, ui.pendingFiles.isEmpty, fm.fileExists(atPath:moved.path)
            else { throw VaultFailure.invalid }
            guard !fm.fileExists(atPath:promised.path) else { throw VaultFailure.invalid }
            try await runUI("""
                $('.addMaterials').click()
                await $('.pickFiles').onclick()
                if($$('.pendingRow').length!==2)throw Error('multiselect')
                $('.pendingRow:last-child button').click()
                await $('.materials').importFiles('paste')
                """)
            try await dropOnMaterialPanel(board,operation:.move)
            try await runUI("""
                if(!$('.pendingList').innerText.includes('移动'))throw Error('missing move notice')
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
            try ProjectFiles.copy([slides],to:board)
            try await dropOnMaterialPanel(board,operation:.move)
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
                for (item,url) in zip(items,urls) {
                    guard let preview = item.imageComponents?.first?.contents as? NSImage,
                          preview.accessibilityDescription == url.lastPathComponent, preview.size.width > 34
                    else { throw VaultFailure.invalid }
                }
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
            board.clearContents()
            guard board.setPropertyList([original.path,subdir.path],forType:MaterialDrop.filenames)
            else { throw VaultFailure.invalid }
            try await dropOnMaterialPanel(board,operation:.copy)
            guard try files.entries().count == 5, fm.fileExists(atPath:original.path),
                  try Data(contentsOf:files.folder.appendingPathComponent("项目文档/进度.txt")) == Data("changed".utf8),
                  fm.fileExists(atPath:child.path) else { throw VaultFailure.invalid }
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
            // Start with one mailbox, then add more mailboxes on
            // the same origin. Hinting must not request a page or open tabs.
            try await runUI("""
                db.items=[{id:uuid(),type:'mail',name:'Fixture 0',user:'fixture0',
                           url:originURL+'/connection-0?fixture=1#fragment'}]
                await native('save',JSON.stringify(db))
                await warmPages(await native('recentPages'))
                """)
            guard let first = environments.order.first.flatMap({environments.entries[$0]}),
                  siteConnections.count == 1, siteConnections.isPrepared(first.id) else {
                print("Expected the first mailbox hint, found",siteConnections.count,"offline",NetworkChanges.shared.offline)
                throw VaultFailure.invalid
            }
            siteConnections.recordDelay(3,entry:first)
            window.miniaturize(nil)
            if !window.isMiniaturized { window.orderOut(nil) }
            guard window.isMiniaturized || !window.isVisible else { throw VaultFailure.invalid }
            try await runUI("""
                for(let i=1;i<=9;i++)db.items.push({
                    id:uuid(),type:'mail',name:'Fixture '+i,user:'fixture'+i,restore:i!==9,
                    url:originURL+'/connection-'+i+'?fixture=1#fragment'
                })
                await native('save',JSON.stringify(db))
                await warmPages({mail:[],open:{}})
                if(db.items.some(r=>tabsFor(r.id).length))throw Error('unexpected tab')
                """)
            for _ in 0..<40 where siteConnections.count < 10 { try await Task.sleep(for:.milliseconds(50)) }
            for _ in 0..<40 where siteConnections.pool.standbyIDs.count < 5 { try await Task.sleep(for:.milliseconds(50)) }
            guard siteConnections.pool.standbyIDs.count >= 5,
                  profiles.isEmpty, siteConnections.count == 10,
                  siteConnections.isPrepared(environments.order[9]) else {
                print("Unexpected connection setup, hints",siteConnections.count,
                      "standby views",siteConnections.pool.standbyIDs.count,"open profiles",profiles.count)
                throw VaultFailure.invalid
            }
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.orderBack(nil)
            try await runUI("db.items[8].restore=false;await native('save',JSON.stringify(db))")
            guard siteConnections.count == 10 else { throw VaultFailure.invalid }
            try await runUI("const [r]=db.items.splice(7,1);await native('save',JSON.stringify(db));await native('remove',r.id)")
            guard siteConnections.count == 9 else { throw VaultFailure.invalid }
            guard let standby = siteConnections.pool.standby(first.store), standby.url == nil,
                  standby.backForwardList.currentItem == nil else { throw VaultFailure.invalid }
            _ = try await URLSession.shared.data(from:URL(string:testOrigin+"/before-open")!)
            try await runUI("await render(); await select(db.items[0].id); await run('open')")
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
            try await runUI("await run('closeActiveTab');await select(db.items[6].id);await run('open')")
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
            print("PASS: mailbox timing, no extra tabs, legacy settings, removal and memory pressure")
            return false
        case "site-timing":
            // Opt-in public timing test. No saved user data, accounts or form input.
            let id = UUID()
            let lead = max(0,min(180,Int(ProcessInfo.processInfo.environment["NOOK_LEAD_SECONDS"] ?? "12") ?? 12))
            siteConnections.suspend()
            try await runUI("""
                db.items=[{id:'\(id.uuidString.lowercased())',type:'mail',name:'Timing',url:'https://chatgpt.com/'}]
                await native('save',JSON.stringify(db))
                await warmPages(await native('recentPages'))
                """)
            if lead > 0, let entry = environments.entries[id] {
                // Give the test entry the same budget as a known slow site.
                siteConnections.recordDelay(10,entry:entry)
                siteConnections.resume()
            }
            try await Task.sleep(for:.seconds(lead))
            guard profiles[id] == nil else { throw VaultFailure.invalid }
            let age = siteConnections.hintAge(id)
            print("预热等待",lead,"秒，点击前有效提示",siteConnections.isPrepared(id),
                  "提示年龄（秒）",age ?? -1,"备用视图",siteConnections.pool.standbyIDs.count)
            try await runUI("await render()")
            let start = ProcessInfo.processInfo.systemUptime
            try await runUI("await run('open')")
            guard let page = current, page.kind == .mail, page.id == id,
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
        case "startup-setup":
            try await runUI("""
                for(const [type,count] of [['mail',11],['account',4],['project',3]]){
                    for(let i=0;i<count;i++)db.items.push({
                        id:uuid(),type,name:type+i,user:'个人',url:originURL+'/startup-'+type+i,
                        ...(type==='mail'&&i===5?{restore:false}:{})
                    })
                }
                await native('save',JSON.stringify(db))
                await render()
                for(const row of items().slice(0,10)){
                    await select(row.id)
                    await run('open')
                    if(row.name==='mail2')await run('details')
                    if(row.name==='mail6')await run('closeActiveTab')
                }
                await select(items()[0].id)
                await run('account')
                await select(items().find(r=>r.name==='account2').id)
                if(webID||!$('.accountDetail')||$('.tabName'))throw Error('expected account details')
                await run('mail')
                """)
            // Emulate saved account and project tabs from older versions.
            var savedTabs = UserDefaults.standard.dictionary(forKey:"openSites") as? [String:Bool] ?? [:]
            for entry in environments.entries.values where entry.kind != .mail {
                savedTabs[entry.id.uuidString.lowercased()] = true
            }
            UserDefaults.standard.set(savedTabs,forKey:"openSites")
            try await expect("startup-mail0")
            return true
        case "startup-timing":
            // Every response takes one second independently. Compare the actual
            // load events across web processes without delaying the first page.
            try await expect("startup-mail0")
            let pages = profiles.values.compactMap(\.browser)
            guard pages.count == 9 else { throw VaultFailure.invalid }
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
            print("9 pages with 1s response delay, first to last load event (ms):", times.max()! - times.min()!)
            return true
        case "startup-restore":
            // Keep the foreground and the first background mailbox waiting
            // for response headers until every other page is ready.
            let started = Date()
            for _ in 0..<80 {
                let ready = profiles.values.compactMap(\.browser).filter {
                    !$0.view.loading && $0.view.pageTitle == $0.home.lastPathComponent
                }
                if ready.count == 7 { break }
                try await Task.sleep(for:.milliseconds(100))
            }
            let pages = profiles.values.compactMap(\.browser)
            let waiting = pages.filter { $0.view.loading }.map { $0.home.lastPathComponent }.sorted()
            print("Startup pages",pages.count,"waiting",waiting,"after",Date().timeIntervalSince(started),"seconds from check")
            guard pages.count == 9, waiting == ["startup-mail0","startup-mail1"],
                  current?.home.lastPathComponent == "startup-mail0" else { throw VaultFailure.invalid }
            _ = try await URLSession.shared.data(from:URL(string:testOrigin+"/release-startup")!)
            try await expect("startup-mail0")
            for _ in 0..<50 {
                if pages.allSatisfy({ !$0.view.loading }) { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            try await runUI("""
                await run('account')
                if(current()?.name!=='account2'||webID||!$('.accountDetail')||$('.tabName')||
                   items().some(row=>tabsFor(row.id).length))
                    throw Error('expected last account details without restored tabs')
                await run('project')
                if(webID||!$('.projectDetail')||$('.tabStrip')||items().some(row=>tabsFor(row.id).length))
                    throw Error('expected project details without restored tabs')
                """)
            for page in pages {
                guard let web = page.view.subviews.first as? WKWebView, web.title == page.home.lastPathComponent,
                      !page.view.loading else { throw VaultFailure.invalid }
                _ = try await web.evaluateJavaScript("window.loadedBeforeSwitch=true")
                try await runUI("""
                    await run('\(page.kind.rawValue)')
                    await select('\(page.id.uuidString.lowercased())')
                    if(current().name==='mail2'){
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
                for(const row of items().filter(row=>['mail6','mail10'].includes(row.name))){
                    await select(row.id)
                    if(webID||!$('.mailDetail')||$('.tabStrip'))throw Error('unexpected mailbox reopen')
                }
                """)
            guard current == nil, profiles.count == 9 else { throw VaultFailure.invalid }
            print("PASS: 9 mailboxes loaded, last account detail restored, legacy account and project tabs excluded")
            return false
        case "memory":
            let accountID = UUID().uuidString.lowercased()
            let projectID = UUID().uuidString.lowercased()
            let preloadedID = UUID().uuidString.lowercased()
            UserDefaults.standard.set([accountID:false,projectID:true,preloadedID:true],forKey:"openSites")
            try await runUI("""
                db.items=Array.from({length:5},(_,i)=>({id:uuid(),type:'mail',name:'Mail '+i,url:originURL+'/'}))
                db.items.push({id:'\(preloadedID)',type:'mail',name:'Preloaded mailbox',url:originURL+'/'})
                for(const [type,id] of [['account','\(accountID)'],['project','\(projectID)']]){
                    db.items.push({id,type,name:type,user:'个人',url:originURL+'/'})
                }
                await native('save',JSON.stringify(db))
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
                  profiles[UUID(uuidString:accountID)!] == nil,
                  profiles[UUID(uuidString:projectID)!] == nil,
                  let preloaded = profiles[UUID(uuidString:preloadedID)!]?.browser,
                  preloaded.view.pageTitle == "signed out"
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
            try await runUI("""
                await run('account')
                if(webID||!$('.accountDetail')||$('.tabName'))throw Error('expected account details')
                await run('project')
                if(webID||!$('.projectDetail')||$('.tabName'))throw Error('expected project details')
                await run('mail')
                await select('\(preloadedID)')
                """)
            guard current === preloaded, current?.view.loading == false else { throw VaultFailure.invalid }
            pages.append(preloaded)
            for _ in 0..<2 {
                try await runUI("await openBrowser(current(),true,originURL+'/')")
                try await expect("signed out")
                pages.append(current!)
            }
            guard pages.count == 8, pages.allSatisfy({ $0.view.subviews.first is WKWebView }) else { throw VaultFailure.invalid }
            let old = ProcessInfo.processInfo.systemUptime - 3600
            first.hiddenSince = old-1
            pages[4].hiddenSince = old
            handleMemoryPressure(.warning)
            try await Task.sleep(for:.milliseconds(200))
            guard pages.allSatisfy({ $0.view.subviews.first is WKWebView }) else { throw VaultFailure.invalid }
            print("PASS: 8 mailbox pages retained at warning pressure. Mailbox preload reused")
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
            try await runUI("await select(items()[4].id)")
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
                const account={id:uuid(),type:'account',name:'测试账号',user:'demo@example.test',
                               pass:'test-only',url:originURL+'/account-should-not-load'}
                db.items=[account]
                await native('save',JSON.stringify(db))
                await run('account')
                await run('newTab')
                if(webID||!$('.accountDetail')||$('.tabStrip')||loginSummary())
                    throw Error('account must remain on details')
                for(const kind of ['account','project','preview']){
                    for(const action of ['browse','warmPage']){
                        let rejected=false
                        try{await native(action,account.id,{kind,url:account.url,tab:account.id})}
                        catch{rejected=true}
                        if(!rejected)throw Error('native account navigation was accepted')
                    }
                }
                """)
            guard current == nil, profiles.isEmpty,
                  environments.entries.values.filter({ $0.kind == .account }).allSatisfy({
                      !siteConnections.isPrepared($0.id) && siteConnections.pool.standby($0.store) == nil
                  }) else { throw VaultFailure.invalid }
            var openedURLs:[URL] = []
            testOpenExternal = { openedURLs.append($0); return true }
            let projectID = UUID().uuidString.lowercased()
            UserDefaults.standard.set([projectID:true],forKey:"openSites")
            try await runUI("""
                db.items.push({id:'\(projectID)',type:'project',name:'项目 B',user:'个人',url:originURL+'/project-should-not-load'})
                await native('save',JSON.stringify(db))
                await warmPages(await native('recentPages'))
                await native('preconnect','',{ids:['\(projectID)']})
                await native('anticipate','\(projectID)')
                await run('project')
                await run('new')
                $('#name').value='项目 A'
                $('#url').value=originURL+'/project-should-not-load?view=full#details'
                await submit(formItem)
                const project=current(), detail=$('.projectDetail')
                if(project.url!==originURL+'/project-should-not-load?view=full#details'||!$('.materials'))
                    throw Error('expected saved HTTP project and materials')
                for(const action of ['browse','warmPage']){
                    let rejected=false
                    try{await native(action,project.id,{kind:'project',url:project.url,tab:project.id})}
                    catch{rejected=true}
                    if(!rejected)throw Error('native project navigation was accepted')
                }
                const links=$$('.projectDetail [data-act=open]')
                if(links.length!==2)throw Error('expected project website button and link')
                for(const link of links)await run(link.dataset.act,link)
                await run('newTab')
                if(webID||current()!==project||$('.projectDetail')!==detail||$('.tabStrip')||
                   items().some(row=>tabsFor(row.id).length))
                    throw Error('project opening must keep the details in WorkNook')
                """)
            testOpenExternal = nil
            guard openedURLs.map(\.absoluteString) == Array(repeating:testOrigin+"/project-should-not-load?view=full#details",count:2),
                  current == nil, profiles.isEmpty, siteConnections.count == 0,
                  environments.entries.values.filter({ $0.kind == .project }).allSatisfy({
                      !siteConnections.isPrepared($0.id) && siteConnections.pool.standby($0.store) == nil
                  }) else { throw VaultFailure.invalid }
            print("PASS: project website opens externally from both controls, legacy tabs and embedded routes ignored")
            try await runUI("""
                const url=originURL.replace('127.0.0.1','localhost')+'/signin-both'
                for(const name of ['Mailbox A','Mailbox B']){
                    db.items.push({id:uuid(),type:'mail',name,url})
                }
                await native('save',JSON.stringify(db))
                await run('mail')
                await select(items()[0].id)
                await run('open')
                """)
            try await expect("combined")
            guard let mailbox = current, mailbox.kind == .mail, mailbox.loginOrigin == nil,
                  let original = mailbox.view.subviews.first as? WKWebView else { throw VaultFailure.invalid }
            _ = try await original.evaluateJavaScript("localStorage.tabFixture='first'; document.title='草稿'")
            try await runUI("await select(items()[1].id); await run('open')")
            try await expect("combined")
            guard let other = current, other.id != mailbox.id,
                  let otherWeb = other.view.subviews.first as? WKWebView,
                  try await otherWeb.evaluateJavaScript("localStorage.tabFixture || 'empty'") as? String == "empty"
            else { throw VaultFailure.invalid }
            try await runUI("""
                if($$('.tabName').length!==1||$('.tabStrip').textContent.includes('草稿'))throw Error('other tabs leaked')
                await select(items()[0].id)
                await run('newTab')
                if($$('.accountTab').length!==2||$$('.accountTab.active').length!==1)throw Error('tab count')
                if($('.tabURL').value||document.activeElement!==$('.tabURL')||$('.accountTab.active').textContent.trim()!=='新标签页')
                    throw Error('expected empty address')
                """)
            guard current?.blank == true, current?.view.address == nil, current?.view.subviews.isEmpty == true,
                  current?.view.loading == false else { throw VaultFailure.invalid }
            try await runUI("await run('home')")
            try await expect("combined")
            guard let second = current, second !== mailbox, second.id == mailbox.id, second.tab != mailbox.tab,
                  let secondWeb = second.view.subviews.first as? WKWebView,
                  try await secondWeb.evaluateJavaScript("localStorage.tabFixture") as? String == "first"
            else { throw VaultFailure.invalid }
            _ = try await secondWeb.evaluateJavaScript("document.title='收件箱'")
            try await runUI("""
                await run('details')
                await select(items()[1].id)
                await select(items()[0].id)
                if(webID||!$('.mailDetail')||$$('.tabName').length!==2)throw Error('expected details with both tabs retained')
                await run('switchTab',$$('.tabName')[1])
                """)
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
                        throw Error('mailbox controls misaligned')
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
            guard current === mailbox, second.view.superview == nil else { throw VaultFailure.invalid }
            _ = try await original.evaluateJavaScript("""
                const link=document.createElement('a')
                link.href='/signin-password'
                link.target='_blank'
                document.body.append(link)
                link.click()
                """)
            try await expect("password")
            guard current !== mailbox, current?.id == mailbox.id else { throw VaultFailure.invalid }
            try await runUI("await run('closeActiveTab')")
            try await expect("草稿")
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
            guard current === mailbox, mailbox.view.subviews.count == 1 else { throw VaultFailure.invalid }
            print("PASS: opening, concurrent preload, connection failure, same-tab retry and warm return")
            try await runUI("""
                await run('closeActiveTab')
                if(webID||!$('.mailDetail')||$('.tabStrip'))throw Error('last tab')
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
                await run('editAddress')
                input.value=originURL+'/signin-password'
                input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))
                """)
            try await expect("password")
            try await runUI("""
                await run('details')
                while($('.tabStrip'))await run('closeTab',$('[data-act=closeTab]'))
                if(webID||$('.detailBody')||!$('.mailDetail'))throw Error('close from details')
                """)
            guard profiles[mailbox.id] == nil else { throw VaultFailure.invalid }
            try await runUI("""
                await run('open')
                if($('.tabDetails').textContent!=='邮箱详情'||$$('.tabName').length!==1)throw Error('mail tabs')
                await run('newTab')
                if(!lastTab(webID).blank||$('.tabURL').value||$$('.tabName').length!==2)throw Error('mail blank tab')
                await run('project')
                if(webID||!$('.projectDetail')||$('.tabStrip'))throw Error('expected project details without tabs')
                await run('mail')
                if($$('.tabName').length!==2||!lastTab(webID).blank)throw Error('mail tab not preserved')
                await run('closeActiveTab')
                """)
            try await expect("combined")
            print("PASS: account browser blocked, mailbox tab overflow, address editing and tab preservation")
            try await runUI("""
                const origin=originURL.replace('127.0.0.1','localhost')
                await run('new')
                await run('provider',$('.provider.custom'))
                $('#user').value='fixture@example.test'
                $('#pass').value='fixture-only'
                $('#url').value=origin+'/signin-both'
                await saveMailbox()
                """)
            try await expect("combined")
            guard current?.kind == .mail, current?.home.host == "localhost", current?.loginTarget == nil else {
                throw VaultFailure.invalid
            }
            let linkedInbox = current
            try await runUI("""
                const mail=current()
                await run('account')
                await run('edit')
                $('.accountPicker .pickerButton').click()
                $('#accountMailMenu [data-key="'+mail.id+'"]').click()
                await submit(formItem)
                if(current().user!==mail.user||current().mailId!==mail.id)throw Error('mailbox as login')
                await run('openAccountMail',$('[data-act=openAccountMail]'))
                if(webID!==mail.id||tabsFor(mail.id).length!==1)throw Error('expected existing inbox tab')
                await run('details')
                if(webID||current()!==mail||!$('.mailDetail')||!$('.tabStrip'))throw Error('expected details with existing tab')
                await run('mailAccount',$('[data-act=mailAccount]'))
                await run('openAccountMail',$('[data-act=openAccountMail]'))
                if(webID!==mail.id||loginSummary().user!==mail.user||tabsFor(mail.id).length!==1)
                    throw Error('expected linked inbox and its own login')
                """)
            guard current === linkedInbox else { throw VaultFailure.invalid }
            try await runUI("""
                const previous=current()
                await run('edit')
                const url=new URL('/signin-password',previous.url).href
                $('#url').value=url
                await submit(formItem)
                $('#confirmBox').checked=true
                await submit(formItem)
                if(current().url!==url||current().id===previous.id||current().pass)throw Error('HTTP mailbox URL edit')
                if(linkedAccounts(current())[0]?.pass!=='test-only')throw Error('link lost on profile replacement')
                await run('open')
                """)
            try await expect("password")
            guard current?.loginTarget == nil else { throw VaultFailure.invalid }
            print("PASS: custom HTTP mailbox creation and address changes, credentials stayed out of the page")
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
        let http = webURL("http://webmail:2076/login")!
        precondition(LoginDestination.origin(home:http,page:http) == nil)
        precondition(LoginTarget(url:http,frame:nil) == nil)
        precondition(webURL("http://[2001:db8::1]:2076/login") != nil)
        precondition(webURL("http://example.org:65536/") == nil && webURL("ftp://example.org/") == nil)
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


// Simulate a v1 installation without opening the user's library.
private func testMemoMigration() async throws {
    let fm = FileManager.default
    let url = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try fm.createDirectory(at:url,withIntermediateDirectories:true)
    defer { try? fm.removeItem(at:url) }
    let store = MemoStorage(root:url,secret:SymmetricKey(size:.bits256))
    let image=UUID(),file=UUID(),key="file-"+file.uuidString
    let data=Data("测试附件原件".utf8),photo=Data([137,80,78,71])
    let item:[String:Any] = ["kind":"file","name":"测试.pdf","file":file.uuidString,"searchTags":["存档"],
                             "recognition":["paddle":["text":"旧识别文字"]]]
    let pic:[String:Any] = ["file":image.uuidString,"searchTags":["图像标记"],"caption":"原有说明","recognition":["glm":["description":"车辆"]]]
    let record:[String:Any] = ["version":1,"books":["工作"],"notes":[["body":["正文",item,pic]]],
                               "drafts":[["body":[item]]],"bin":[["body":[item]]]]
    let legacy=try JSONSerialization.data(withJSONObject:record)
    for (name,bytes) in ["records":legacy,key:data,image.uuidString:photo,"text-v1-"+key:data,"recognition-keys":Data("mock-key".utf8)] {
        try store.seal(bytes,as:name).write(to:url.appendingPathComponent(name))
    }
    let index=MemoIndex()
    try Data([0]).write(to:url.appendingPathComponent(key))
    do {
        _ = try await index.load(store)
        preconditionFailure("corrupt v1 must not commit")
    } catch {}
    precondition(!fm.fileExists(atPath:store.content.path) && fm.fileExists(atPath:url.appendingPathComponent("records").path))
    try store.seal(data,as:key).write(to:url.appendingPathComponent(key))
    let model=MemoPhotoDB.models[0]
    let vector=[Float](repeating:0.25,count:1024).withUnsafeBytes { Data($0) }
    let bytes=try store.seal(vector,as:"photo-embedding-v1/"+image.uuidString+"/"+model+"/车辆")
    let hex=bytes.map{String(format:"%02x",$0)}.joined()
    var db:OpaquePointer?
    precondition(sqlite3_open(url.appendingPathComponent(MemoPhotoDB.filename).path,&db)==SQLITE_OK)
    precondition(sqlite3_exec(db,"CREATE TABLE photos(file TEXT,model TEXT,sealed BLOB); INSERT INTO photos VALUES ('\(image.uuidString)','\(model)',X'\(hex)')",nil,nil,nil)==SQLITE_OK)
    sqlite3_close(db)
    let migrated=try await index.load(store)
    precondition(!migrated.contains("存档") && !migrated.contains("图像标记") && migrated.contains("原有说明") && migrated.contains("车辆") && !migrated.contains("旧识别文字"))
    try await index.save(String(decoding:legacy,as:UTF8.self),discarded:[],to:store)
    let second=try await index.load(store)
    precondition(!second.contains("存档") && !second.contains("图像标记") && second.contains("原有说明") && !second.contains("旧识别文字") && !fm.fileExists(atPath:url.appendingPathComponent("text-v1-"+key).path))
    try store.write(legacy,as:"records")
    let restored=try await index.load(store)
    let onDisk=try store.index()
    precondition(restored==onDisk && !onDisk.contains("存档") && !onDisk.contains("旧识别文字") && !onDisk.contains("图像标记") && onDisk.contains("原有说明"))
    let raw=try Data(contentsOf:store.content.appendingPathComponent(key))
    let photoBytes=try Data(contentsOf:store.content.appendingPathComponent(image.uuidString))
    let api=try Data(contentsOf:url.appendingPathComponent("recognition-keys"))
    let secret=try store.read("recognition-keys")
    precondition(raw==data && photoBytes==photo && api != secret && secret==Data("mock-key".utf8))
    let vectors=try MemoPhotoDB(storage:store,photos:[image.uuidString:"车辆"])
    let result=try vectors.search(vector,model:model,scope:[image.uuidString])
    precondition(result.first?["file"] as? String==image.uuidString)
    let changed=try MemoPhotoDB(storage:store,photos:[image.uuidString:"新描述"])
    precondition(changed.ready[model]?.isEmpty != false)
}

private func testFileSearch() async throws {
    let longLine=String(repeating:"模拟正文",count:3000)+"商业 保 险条款"
    let snippet=MemoFileParser.preview(longLine,term:"保险")
    precondition(snippet.hasSuffix("商业 保 险条款") && snippet.count<256)
    let url=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at:url) }
    let store=MemoStorage(root:url,secret:SymmetricKey(size:.bits256)),cloud=MemoCloud()
    let index=MemoIndex()
    _=try await index.load(store)
    let output=NSMutableData()
    var media=CGRect(x:0,y:0,width:400,height:180)
    let context=CGContext(consumer:CGDataConsumer(data:output)!,mediaBox:&media,nil)!
    context.beginPDFPage(nil)
    context.textPosition=CGPoint(x:24,y:100)
    CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string:"商业保险合同",attributes:[.font:NSFont.systemFont(ofSize:18)])),context)
    context.endPDFPage()
    context.beginPDFPage(nil)
    context.fill(CGRect(x:25,y:30,width:100,height:20))
    context.endPDFPage()
    context.beginPDFPage(nil)
    context.endPDFPage()
    context.closePDF()
    let id=try store.importAttachment((output as Data).base64EncodedString()).uuidString
    func state(_ mode:String) -> String {
        let item=#"{"kind":"file","file":"\#(id)","name":"混合.pdf"}"#
        let row=#"{"body":[\#(item)]}"#
        return #"{"version":1,"books":["工作"],"drafts":[],"notes":[\#(mode=="notes" ? row:"")],"bin":[\#(mode=="bin" ? row:"")]}"#
    }
    func call(_ index:MemoIndex,_ op:String,_ params:[String:Any]=[:]) async throws -> [String:Any] {
        try await index.documentAction(op,params.merging(["file":id]){$1},in:store,cloud:cloud) as! [String:Any]
    }
    try await index.save(state("notes"),discarded:[],to:store)
    let local=try await call(index,"filePrepare")
    precondition(local["state"] as? String=="ocr")
    let waiting=try await call(index,"fileOCR")
    precondition(waiting["error"] as? String=="missing")
    try store.write(Data(#"{"paddle":"test-key"}"#.utf8),as:"recognition-keys")
    await cloud.simulate { request in
        if request.httpMethod=="POST" {
            precondition(request.httpBody!.range(of:Data("input.jpg".utf8)) != nil)
            return (Data(#"{"data":{"jobId":"scan-single"}}"#.utf8),200)
        }
        if request.url?.host=="result.bcebos.com" {
            precondition(request.value(forHTTPHeaderField:"Authorization")==nil)
            return (Data(#"{"result":{"layoutParsingResults":[{"markdown":{"text":"扫描保险批单"}}]}}"#.utf8),200)
        }
        precondition(request.url?.lastPathComponent=="scan-single")
        return (Data(#"{"data":{"state":"done","resultUrl":{"jsonUrl":"https://result.bcebos.com/sample"}}}"#.utf8),200)
    }
    let submitted=try await call(index,"fileOCR")
    precondition(submitted["poll"] as? Bool==true)
    let reopen=MemoIndex()
    _=try await reopen.load(store)
    let second=try await call(reopen,"fileOCR")
    precondition(second["updated"] as? Bool==true)
    // A blank trailing page is skipped even if the key has been removed.
    try store.write(Data("{}".utf8),as:"recognition-keys")
    let finished=try await call(reopen,"fileOCR")
    precondition(finished["state"] as? String=="ready")
    let query=["terms":["商业","批单","保障","保险"]]
    let matches=try await call(reopen,"fileQuery",query)["hits"] as! [[String:String]]
    precondition(matches.count==3)
    let bytes=try Data(contentsOf:url.appendingPathComponent(MemoFileDB.filename))
    precondition(bytes.range(of:Data("商业保险合同".utf8))==nil && bytes.range(of:Data("扫描保险批单".utf8)) != nil)
    for term in ["商业","批单"] {
        let part=matches.first{$0["term"]==term}!
        let snippet=try await call(reopen,"fileSnippet",part)
        precondition((snippet["text"] as? String)?.contains(term)==true)
    }
    try await reopen.save(state("bin"),discarded:[],to:store)
    let hidden=try await call(reopen,"fileQuery",query)["hits"] as! [[String:String]]
    precondition(hidden.isEmpty)
    try await reopen.save(state("notes"),discarded:[],to:store)
    let restored=try await call(reopen,"fileQuery",query)["hits"] as! [[String:String]]
    precondition(restored.count==3)
    try await reopen.save(state(""),discarded:[],to:store)
    let db=try MemoFileDB(store)
    let remaining=try db.states()
    precondition(remaining.isEmpty)
}

private func testFileIndexMigration() throws {
    let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer {try? FileManager.default.removeItem(at:root)}
    let store=MemoStorage(root:root,secret:SymmetricKey(size:.bits256))
    let pdf=UUID().uuidString
    var lines=(1...99).map{"记录 \($0)"}
    lines[0]="🌳 🌲";lines[9]="";lines[13]="车辆保";lines[14]="险情"
    lines[31]="山川";lines[32]="河流";lines[63]="空格 分开";lines[64]="前保险杠"
    lines[97]="末尾 ＷＮ８０６２"
    let data=Data(lines.joined(separator:"\r\n").utf8)
    let text=try store.importAttachment(data.base64EncodedString()).uuidString
    func legacy() throws {
        let old=try MemoSQLite(storage:store,filename:MemoFileDB.filename)
        try old.exec("""
            CREATE TABLE documents(file TEXT PRIMARY KEY,name TEXT NOT NULL,state TEXT NOT NULL);
            CREATE TABLE parts(id INTEGER PRIMARY KEY AUTOINCREMENT,file TEXT NOT NULL,position TEXT NOT NULL,page INTEGER NOT NULL,ocr TEXT,job TEXT,started INTEGER);
            CREATE INDEX by_file ON parts(file,page);
            CREATE VIRTUAL TABLE terms USING fts5(tokens,tokenize='ascii',content='');
            """)
        try old.run("INSERT INTO documents VALUES(?,'扫描.pdf','ocr'),(?,'回归.txt','ready')",[pdf,text])
        try old.run("INSERT INTO parts(file,position,page,ocr) VALUES(?,'第 1 页',1,'扫描合同'),(?,'第 2 页',2,'')",[pdf,pdf])
        try old.run("INSERT INTO terms(rowid,tokens) VALUES(1,?)",[MemoFileDB.tokens("扫描合同")])
        try old.run("INSERT INTO parts(file,position,page,job,started) VALUES(?,'第 3 页',3,'test-job',strftime('%s','now'))",[pdf])
        for part in try MemoFileParser.read(data,name:"回归.txt") {
            try old.run("INSERT INTO parts(file,position,page) VALUES(?,?,0)",[text,part.position])
            let id=String(sqlite3_last_insert_rowid(old.db))
            try old.run("INSERT INTO terms(rowid,tokens) VALUES(?,?)",[id,MemoFileDB.tokens(part.text)])
        }
    }
    try legacy()
    let enabled=[text:"回归.txt",pdf:"扫描.pdf"]
    for pass in 1...2 {
        let db=try MemoFileDB(store)
        let scans=try db.search(["扫描合同"],enabled:enabled)
        let cached=try db.part("1",file:pdf),empty=try db.part("2",file:pdf),job=try db.pending(pdf)
        precondition(scans.first?["position"]=="第 1 页" && cached.1=="扫描合同" && empty.1=="")
        precondition(job?.page==3 && job?.job=="test-job")
        let misses=try db.search(["车辆保险","山川河流"],enabled:enabled)
        precondition(misses.isEmpty)
        for (term,num) in [("保险",65),("wn8062",98),("空格分开",64),("河流",33),("险情",15)] {
            let result=try db.search([term],enabled:enabled)
            guard let id=result.first?["part"] else {throw VaultFailure.invalid}
            let raw=try db.part(id,file:text)
            guard let block=MemoFileLocation.block(raw.0,name:"回归.txt") else {throw VaultFailure.invalid}
            let match=try MemoFileParser.matchingLine(data,block:block,term:term)
            precondition(match?.position=="第 \(num) 行" && match?.text==lines[num-1] && raw.1==nil)
        }
        try db.statement("SELECT count(*),count(ocr),sum(typeof(file)='integer' AND typeof(position)='integer') FROM parts") { s in
            let row=try db.step(s)
            precondition(row && db.column(s,0)=="7" && db.column(s,1)=="2" && db.column(s,2)=="7")
        }
        if pass==2 {
            try db.sync(["file-"+pdf:"扫描.pdf"])
            let left=try db.search(["保险","扫描合同"],enabled:enabled)
            precondition(left.count==1 && left.first?["file"]==pdf)
        }
    }
    for label in ["工作表 3 · XFD1048576","工作表 1 · 单元格 7","工作表 9 · AA42"] {
        precondition(MemoFileLocation.label(MemoFileLocation.pack(label),name:"表.xlsx")==label)
    }
}
