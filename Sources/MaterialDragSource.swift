import AppKit
import WebKit

// Finder and other destinations need file URLs on the dragging pasteboard.
// The web view supplies only IDs, never a path or a command to start a drag.
@MainActor
final class MaterialDragSource: NSObject, NSDraggingSource {
    struct TreeItem {
        let root:String
        let owner:String
        let file:String
    }

    private struct WorkspaceDrag {
        let item:TreeItem
        let sequence:Int
    }

    private var press:NSEvent?
    private var latestMotion:NSEvent?
    private var requested = false
    private var memoPress = false
    private var workspaceDrag:WorkspaceDrag?
    private var workspaceSequence = 0
    private weak var dragView:Desktop?
    private var activeSession:NSDraggingSession?
    private var startingSession = false
    private var cancelAttachmentCopy:(()->Void)?
    private var releaseCheck:Timer?
    private var releasedAt:TimeInterval?
    private var recoveryEvent:NSEvent?
    private(set) var treeItem:TreeItem?
    func cancel() {
        press = nil
        memoPress = false
        latestMotion = nil
        if workspaceDrag != nil { finishDrag() }
    }
    #if TESTING
    var testItems:(([NSDraggingItem])->Void)?
    func finishTestDrag() { finishDrag() }
    #endif

    func track(_ event:NSEvent, in app:App) -> Bool {
        if event.type == .leftMouseUp {
            press = nil
            memoPress = false
            latestMotion = nil
            guard let drag = workspaceDrag, let view = dragView else { return false }
            workspaceDrag = nil
            view.finishWorkspaceTreeDrag(drag.item,sequence:drag.sequence,point:view.materialPoint(event))
            finishDrag()
            return true
        }
        let memo = app.canDragMemoAttachment
        guard let view = app.ui, app.current == nil, app.window.attachedSheet == nil,
              memo || (view.materialBatch.isEmpty && view.materialTarget != nil) else {
            cancel()
            return false
        }
        switch event.type {
        case .leftMouseDown:
            if dragView != nil { finishDrag() }
            requested = false
            let point = view.materialPoint(event)
            let overSource = memo ? view.bounds.contains(view.convert(event.locationInWindow,from:nil))
                                  : view.materialTarget?.contains(point) == true
            press = overSource && !event.modifierFlags.contains(.control) ? event : nil
            memoPress = press != nil && memo
        case .leftMouseDragged:
            if workspaceDrag != nil {
                updateWorkspaceDrag(with:event,in:app)
                return true
            }
            guard let down = press, memo == memoPress else { return false }
            latestMotion = event
            guard !requested else { return !memo && view.materialTree }
            let start = view.materialPoint(down), p = view.materialPoint(event)
            guard hypot(p.x-start.x,p.y-start.y) >= 4 else { return false }
            requested = true
            if memo {
                requestMemoDrag(down,start:start,in:app)
                return false
            }
            let project = view.materialProject, tree = view.materialTree
            view.callAsyncJavaScript("return document.querySelector(selector)?.dragAt(x,y)",
                                     arguments:["selector":tree ? ".materialTree" : ".materials","x":start.x,"y":start.y],
                                     in:nil,in:.page) { [weak self, weak app] result in
                guard let self, let app, self.press === down, app.current == nil,
                      app.window.attachedSheet == nil, view.materialProject == project,
                      view.materialTree == tree, view.materialBatch.isEmpty, view.materialTarget != nil else { return }
                let motion = self.latestMotion ?? event
                self.press = nil
                self.latestMotion = nil
                guard case .success(let value) = result else { return }
                do {
                    if tree {
                        guard let row = value as? [String:String], let owner = row["owner"], let id = row["file"] else { return }
                        let item = TreeItem(root:project,owner:owner,file:id)
                        self.workspaceSequence -= 1
                        self.workspaceDrag = WorkspaceDrag(item:item,sequence:self.workspaceSequence)
                        self.dragView = view
                        self.startReleaseCheck()
                        self.updateWorkspaceDrag(with:motion,in:app)
                        return
                    }
                    guard let ids = value as? [String], !ids.isEmpty else { return }
                    let files = try app.vault.materialFiles(project)
                    var selected = try files.selected(ids)
                    // Keep the item under the pointer at the front of the stack.
                    if let index = selected.firstIndex(where:{ $0.id == ids.first }) { selected.swapAt(0,index) }
                    let urls = try selected.map { try $0.resolve().absoluteURL }
                    self.begin(urls,with:event,in:view)
                } catch {
                    app.send("materialError",["message":error.localizedDescription])
                }
            }
            return tree
        default: break
        }
        return false
    }

    func cancelWorkspaceGesture(in view:Desktop) {
        if workspaceDrag != nil || memoPress || (view.materialTree && press != nil) { cancel() }
    }

    private func requestMemoDrag(_ down:NSEvent,start:NSPoint,in app:App) {
        guard let view = app.ui else { return }
        Task { @MainActor [weak self, weak app] in
            guard let self, let app else { return }
            do {
                let result = try await view.callAsyncJavaScript("return memoWorkspace?.attachmentAt(x,y)",
                    arguments:["x":start.x,"y":start.y],in:nil,contentWorld:.page)
                guard self.press === down, app.canDragMemoAttachment,
                      let value = result as? String, let id = UUID(uuidString:value) else { return }
                let file = try await app.memos.stageAttachmentDrag(id)
                guard self.press === down, app.canDragMemoAttachment, let motion = self.latestMotion else {
                    app.memos.discardAttachmentCopy(file)
                    return
                }
                self.press = nil
                self.memoPress = false
                self.latestMotion = nil
                if !self.begin([file],with:motion,in:view,onCancel:{ [weak app] in
                    app?.memos.discardAttachmentCopy(file)
                }) { app.memos.discardAttachmentCopy(file) }
            } catch {
                if self.press === down { app.send("memoAttachmentError",["message":error.localizedDescription]) }
            }
        }
    }

    private func updateWorkspaceDrag(with event:NSEvent, in app:App) {
        guard let drag = workspaceDrag, let view = dragView, view.acceptsWorkspaceTreeDrag(drag.item) else {
            finishDrag()
            return
        }
        let position = app.window.convertPoint(toScreen:event.locationInWindow)
        if app.window.frame.contains(position) {
            view.updateWorkspaceTreeDrag(drag.item,sequence:drag.sequence,point:view.materialPoint(event))
            return
        }
        // Keep the gesture in the workspace until the pointer actually leaves the window.
        // A screenshot utility can then interrupt a local move without taking over an AppKit drag session.
        finishDrag()
        do {
            guard let files = try app.vault.materialTree(drag.item.root)[drag.item.owner],
                  let entry = try files.selected([drag.item.file]).first, !entry.linked else { return }
            begin([try entry.resolve().absoluteURL],with:event,in:view,treeItem:drag.item)
        } catch { app.send("materialError",["message":error.localizedDescription]) }
    }

    @discardableResult
    private func begin(_ urls:[URL], with event:NSEvent, in view:Desktop, treeItem:TreeItem? = nil,
                       onCancel:(()->Void)? = nil) -> Bool {
        let point = view.convert(event.locationInWindow,from:nil)
        let items = urls.enumerated().map { index,url in
            let item = NSDraggingItem(pasteboardWriter:url as NSURL)
            let preview = filePreview(url)
            let offset = CGFloat(min(index,3))*3
            let origin = NSPoint(x:point.x-20+offset,y:point.y-preview.size.height/2+offset)
            item.setDraggingFrame(NSRect(origin:origin,size:preview.size),contents:preview)
            return item
        }
        #if TESTING
        if let testItems {
            self.treeItem = treeItem
            dragView = view
            testItems(items)
            return true
        }
        #endif
        guard NSEvent.pressedMouseButtons & 1 != 0 else { return false }
        self.treeItem = treeItem
        dragView = view
        cancelAttachmentCopy = onCancel
        startingSession = true
        let session = view.beginDraggingSession(with:items,event:event,source:self)
        startingSession = false
        activeSession = session
        session.draggingFormation = .stack
        startReleaseCheck()
        return true
    }

    private func startReleaseCheck() {
        #if TESTING
        if testItems != nil { return }
        #endif
        releaseCheck?.invalidate()
        let timer = Timer(timeInterval:0.15,target:self,selector:#selector(checkButtonReleaseFromTimer(_:)),userInfo:nil,repeats:true)
        releaseCheck = timer
        RunLoop.main.add(timer,forMode:.common)
    }

    private func filePreview(_ url:URL) -> NSImage {
        let name = url.lastPathComponent
        let icon = NSWorkspace.shared.icon(forFile:url.path)
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byTruncatingMiddle
        let label = NSAttributedString(string:name.components(separatedBy:.newlines).joined(separator:" "),
            attributes:[.font:NSFont.systemFont(ofSize:13,weight:.medium),
                        .foregroundColor:NSColor(srgbRed:0.10,green:0.15,blue:0.31,alpha:1),
                        .paragraphStyle:paragraph])
        let textSize = label.size()
        let labelWidth = min(ceil(textSize.width),290)
        let height:CGFloat = 34
        let labelRect = NSRect(x:38,y:floor((height-ceil(textSize.height))/2),width:labelWidth,height:ceil(textSize.height))
        let preview = NSImage(size:NSSize(width:labelRect.maxX+10,height:height),flipped:false) { rect in
            let row = NSBezierPath(roundedRect:rect.insetBy(dx:0.5,dy:0.5),xRadius:8,yRadius:8)
            NSColor(srgbRed:0.91,green:0.94,blue:1,alpha:1).setFill()
            row.fill()
            NSColor(srgbRed:0.68,green:0.75,blue:0.93,alpha:1).setStroke()
            row.lineWidth = 1
            row.stroke()
            icon.draw(in:NSRect(x:8,y:5,width:24,height:24))
            label.draw(with:labelRect,options:[.usesLineFragmentOrigin,.truncatesLastVisibleLine])
            return true
        }
        preview.accessibilityDescription = name
        return preview
    }

    func draggingSession(_ session:NSDraggingSession, sourceOperationMaskFor context:NSDraggingContext) -> NSDragOperation {
        guard startingSession || activeSession === session else { return [] }
        if context == .outsideApplication { return .copy }
        return treeItem == nil ? [] : .move
    }

    func draggingSession(_ session:NSDraggingSession, endedAt screenPoint:NSPoint, operation:NSDragOperation) {
        guard activeSession === session else { return }
        if operation.isEmpty { cancelAttachmentCopy?() }
        finishDrag()
    }

    @objc private func checkButtonReleaseFromTimer(_ timer:Timer) { checkButtonRelease() }

    func checkButtonRelease() {
        recoverReleasedDrag(buttonDown:NSEvent.pressedMouseButtons & 1 != 0,now:ProcessInfo.processInfo.systemUptime)
    }

    func recoverReleasedDrag(buttonDown:Bool, now:TimeInterval) {
        guard let view = dragView else { return }
        if buttonDown { releasedAt = nil; return }
        guard let releasedAt else { self.releasedAt = now; return }
        // System overlays such as Screenshot can take the mouse-up without
        // delivering the AppKit session's end callback. Give normal drops time to finish.
        guard now - releasedAt >= (workspaceDrag == nil ? 0.6 : 0.18) else { return }
        let abandoned = activeSession
        abandoned?.animatesToStartingPositionsOnCancelOrFail = false
        finishDrag()
        guard abandoned != nil, let window = view.window,
              let escape = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:[],timestamp:now,
                    windowNumber:window.windowNumber,context:nil,characters:"\u{1b}",charactersIgnoringModifiers:"\u{1b}",
                    isARepeat:false,keyCode:53) else { return }
        // Let AppKit's drag tracking consume the cancellation. If normal
        // dispatch receives it instead, the workspace monitor discards it.
        recoveryEvent = escape
        NSApp.postEvent(escape,atStart:true)
    }

    func consumesRecoveryEvent(_ event:NSEvent) -> Bool {
        guard let recoveryEvent, event.type == .keyDown, event.keyCode == recoveryEvent.keyCode,
              event.timestamp == recoveryEvent.timestamp, event.windowNumber == recoveryEvent.windowNumber else { return false }
        self.recoveryEvent = nil
        return true
    }

    private func finishDrag() {
        press = nil
        memoPress = false
        cancelAttachmentCopy = nil
        latestMotion = nil
        requested = false
        releaseCheck?.invalidate()
        releaseCheck = nil
        releasedAt = nil
        activeSession = nil
        treeItem = nil
        if let drag = workspaceDrag {
            dragView?.finishWorkspaceTreeDrag(drag.item,sequence:drag.sequence)
            workspaceDrag = nil
        }
        dragView?.finishLocalMaterialDrag()
        dragView = nil
    }
}
