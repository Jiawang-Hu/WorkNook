import AppKit
import WebKit
import UniformTypeIdentifiers

struct MaterialTreeDropZone {
    let rect:NSRect
    let to:String
    let anchor:String?
    let middle:CGFloat?

    init?(_ data:[String:Any]) {
        guard let bounds = data["rect"] as? [CGFloat], bounds.count == 4,
              let to = data["to"] as? String else { return nil }
        rect = NSRect(x:bounds[0],y:bounds[1],width:bounds[2],height:bounds[3])
        self.to = to
        anchor = data["anchor"] as? String
        middle = data["middle"] as? CGFloat
    }
}

final class Desktop: WKWebView {
    override func willOpenMenu(_ menu:NSMenu, with event:NSEvent) { menu.removeAllItems() }

    // WebKit stops updating :hover when an external viewer becomes key.
    // Track only the material panel and never activate the window on hover.
    private var materialTracking:NSTrackingArea?
    var materialTarget:NSRect? {
        didSet {
            guard materialTarget != oldValue else { return }
            if !materialTree || materialTarget == nil { materialDragSource.cancel() }
            if let materialTracking { removeTrackingArea(materialTracking) }
            materialTracking = nil
            guard var rect = materialTarget else { return }
            if !isFlipped { rect.origin.y = bounds.height - rect.maxY }
            let area = NSTrackingArea(rect:rect,options:[.activeAlways,.mouseMoved,.mouseEnteredAndExited],owner:self,userInfo:nil)
            addTrackingArea(area)
            materialTracking = area
        }
    }
    let materialDragSource = MaterialDragSource()
    func materialPoint(_ event:NSEvent) -> NSPoint {
        let p = convert(event.locationInWindow,from:nil)
        return NSPoint(x:p.x,y:isFlipped ? p.y : bounds.height-p.y)
    }
    private func updateMaterialHover(_ event:NSEvent) {
        guard !materialTree, let materialTarget, materialBatch.isEmpty else { return }
        let point = materialPoint(event)
        guard materialTarget.contains(point) else { return }
        callAsyncJavaScript("document.querySelector('.materials')?.hoverAt(x,y)",
                            arguments:["x":point.x,"y":point.y],in:nil,in:.page,completionHandler:nil)
    }
    override func mouseEntered(with event:NSEvent) {
        if event.trackingArea === materialTracking, materialTracking != nil { updateMaterialHover(event) }
        else { super.mouseEntered(with:event) }
    }
    override func mouseExited(with event:NSEvent) {
        if event.trackingArea === materialTracking, materialTracking != nil {
            callAsyncJavaScript("document.querySelector('.materials')?.hoverAt(-1,-1)",arguments:[:],in:nil,in:.page,completionHandler:nil)
        } else { super.mouseExited(with:event) }
    }
    override func mouseMoved(with event:NSEvent) {
        if window?.isKeyWindow != true { updateMaterialHover(event) }
        super.mouseMoved(with:event)
    }

    var materialProject = "" {
        didSet { if oldValue != materialProject { materialDragSource.cancel(); droppedFiles = []; materialBatch = "" } }
    }
    // The add dialog owns temporary URL handles. No copies are created until
    // confirmation, and neither a dismissed dialog nor another project can reuse them.
    var materialBatch = "" {
        didSet { if oldValue != materialBatch { pendingFiles.removeAll() } }
    }
    var pendingFiles:[String:ProjectFiles.Import] = [:]
    func stageMaterials(_ urls:[URL], move:Bool) -> [[String:Any]] {
        urls.map { url in
            let id = UUID().uuidString
            pendingFiles[id] = .init(url:url,move:move)
            return ["id":id,"name":url.lastPathComponent,"path":url.path,"move":move]
        }
    }
    var materialKeys = false
    var materialTree = false
    var materialTreeWriting = false
    var materialTreeZones:[MaterialTreeDropZone] = []
    var onMaterialDrag:((_ state:String)->Void)?
    var onMaterialTreeDrag:(([String:Any])->Void)?
    var onMaterialTreeDrop:((String,MaterialDragSource.TreeItem?,[ProjectFiles.Import],MaterialTreeDropZone,Bool)->Void)?
    var droppedFiles:[URL] = []
    private struct FileDrag {
        let sequence:Int
        let treeProject:String?
        let isLocal:Bool
    }
    private var fileDrag:FileDrag?
    private var inside = false {
        didSet { if oldValue != inside { onMaterialDrag?(inside ? "enter" : "exit") } }
    }

    // Keep real file URLs, including directories, on the AppKit side. Forward
    // unrelated drags to WebKit (text fields and the authenticator QR area).
    private func dragPoint(_ sender:NSDraggingInfo) -> NSPoint {
        let point = convert(sender.draggingLocation,from:nil)
        return NSPoint(x:point.x,y:isFlipped ? point.y : bounds.height-point.y)
    }

    private func isLocalMaterialDrag(_ sender:NSDraggingInfo) -> Bool {
        (sender.draggingSource as? MaterialDragSource) === materialDragSource
    }

    private func beginFileDrag(_ sender:NSDraggingInfo) -> FileDrag? {
        guard materialTarget != nil else { return nil }
        let tree = materialTree && materialBatch.isEmpty
        let local = isLocalMaterialDrag(sender)
        if local {
            guard tree, materialDragSource.treeItem?.root == materialProject else { return nil }
        } else if sender.draggingPasteboard.types?.contains(.fileURL) != true { return nil }
        return FileDrag(sequence:sender.draggingSequenceNumber,treeProject:tree ? materialProject : nil,isLocal:local)
    }

    private func treeDragIsAvailable(_ drag:FileDrag) -> Bool {
        materialTree && !materialTreeWriting && materialBatch.isEmpty && drag.treeProject == materialProject &&
            (!drag.isLocal || materialDragSource.treeItem?.root == materialProject)
    }

    func acceptsWorkspaceTreeDrag(_ source:MaterialDragSource.TreeItem) -> Bool {
        materialTree && !materialTreeWriting && materialBatch.isEmpty && materialTarget != nil && source.root == materialProject
    }

    private func treeZone(at point:NSPoint, source:MaterialDragSource.TreeItem?) -> MaterialTreeDropZone? {
        guard materialTarget?.contains(point) == true else { return nil }
        return materialTreeZones.first { zone in
            zone.rect.contains(point) && (zone.to != source?.owner || (zone.anchor != nil && zone.anchor != source?.file))
        }
    }

    private func treeZone(at point:NSPoint, drag:FileDrag) -> MaterialTreeDropZone? {
        guard treeDragIsAvailable(drag) else { return nil }
        return treeZone(at:point,source:drag.isLocal ? materialDragSource.treeItem : nil)
    }

    func updateWorkspaceTreeDrag(_ source:MaterialDragSource.TreeItem, sequence:Int, point:NSPoint) {
        var data:[String:Any] = ["id":source.root,"sequence":sequence,"active":true,"x":point.x,"y":point.y,
                                "sourceOwner":source.owner,"sourceFile":source.file]
        if let zone = treeZone(at:point,source:source) {
            data["to"] = zone.to
            if let anchor = zone.anchor { data["anchor"] = anchor }
            data["after"] = zone.middle.map { point.y >= $0 } ?? false
        }
        onMaterialTreeDrag?(data)
    }

    func finishWorkspaceTreeDrag(_ source:MaterialDragSource.TreeItem, sequence:Int, point:NSPoint? = nil) {
        onMaterialTreeDrag?(["id":source.root,"sequence":sequence,"active":false])
        guard let point, acceptsWorkspaceTreeDrag(source), let zone = treeZone(at:point,source:source),
              let onMaterialTreeDrop else { return }
        materialTreeWriting = true
        onMaterialTreeDrop(source.root,source,[],zone,zone.middle.map { point.y >= $0 } ?? false)
    }

    private func treeOperation(_ sender:NSDraggingInfo) -> NSDragOperation {
        let mask = sender.draggingSourceOperationMask
        if mask.contains(.move) { return .move }
        if mask.contains(.generic) { return .generic }
        return mask.intersection(.copy)
    }

    private func finishFileDrag() {
        if let drag = fileDrag, let root = drag.treeProject {
            onMaterialTreeDrag?(["id":root,"sequence":drag.sequence,"active":false])
        }
        fileDrag = nil
        inside = false
    }

    func finishLocalMaterialDrag() {
        if fileDrag?.isLocal == true { finishFileDrag() }
    }

    override func draggingEntered(_ sender:NSDraggingInfo) -> NSDragOperation {
        finishFileDrag()
        fileDrag = beginFileDrag(sender)
        guard fileDrag != nil else { return isLocalMaterialDrag(sender) ? [] : super.draggingEntered(sender) }
        return draggingUpdated(sender)
    }
    override func draggingUpdated(_ sender:NSDraggingInfo) -> NSDragOperation {
        if fileDrag == nil, materialTree, materialBatch.isEmpty { fileDrag = beginFileDrag(sender) }
        guard let drag = fileDrag else { return isLocalMaterialDrag(sender) ? [] : super.draggingUpdated(sender) }
        guard drag.sequence == sender.draggingSequenceNumber else { return [] }
        let point = dragPoint(sender)
        if let root = drag.treeProject {
            let operation = treeOperation(sender), zone = treeZone(at:point,drag:drag)
            let active = !operation.isEmpty && treeDragIsAvailable(drag)
            var data:[String:Any] = ["id":root,"sequence":drag.sequence,"active":active,"x":point.x,"y":point.y]
            if let zone, !operation.isEmpty {
                data["to"] = zone.to
                if let anchor = zone.anchor { data["anchor"] = anchor }
                data["after"] = zone.middle.map { point.y >= $0 } ?? false
            }
            onMaterialTreeDrag?(data)
            return zone == nil ? [] : operation
        }
        inside = materialTarget?.contains(point) == true
        guard inside else { return [] }
        // For staged drops the source must leave the item untouched until
        // confirmation. WorkNook carries out the move itself in both cases.
        let mask = sender.draggingSourceOperationMask
        if !materialBatch.isEmpty && mask.contains(.generic) { return .generic }
        if mask.contains(.move) { return .move }
        return mask.intersection(.generic)
    }
    override func draggingExited(_ sender:NSDraggingInfo?) {
        guard let drag = fileDrag else { super.draggingExited(sender); return }
        if sender == nil || sender?.draggingSequenceNumber == drag.sequence { finishFileDrag() }
    }
    // These optional NSDraggingDestination callbacks have no WKWebView
    // implementation to forward to. AppKit can end a drag after exit or drop.
    override func draggingEnded(_ sender:NSDraggingInfo) {
        if fileDrag?.sequence == sender.draggingSequenceNumber { finishFileDrag() }
    }
    override func wantsPeriodicDraggingUpdates() -> Bool {
        fileDrag?.treeProject != nil
    }
    override func prepareForDragOperation(_ sender:NSDraggingInfo) -> Bool {
        guard let drag = fileDrag else { return isLocalMaterialDrag(sender) ? false : super.prepareForDragOperation(sender) }
        guard drag.sequence == sender.draggingSequenceNumber else { return false }
        let point = dragPoint(sender)
        if drag.treeProject != nil {
            return !treeOperation(sender).isEmpty && treeZone(at:point,drag:drag) != nil
        }
        return materialTarget?.contains(point) == true
    }
    override func performDragOperation(_ sender:NSDraggingInfo) -> Bool {
        guard let drag = fileDrag else { return isLocalMaterialDrag(sender) ? false : super.performDragOperation(sender) }
        guard drag.sequence == sender.draggingSequenceNumber else { return false }
        defer { finishFileDrag() }
        let point = dragPoint(sender)
        if let root = drag.treeProject {
            let operation = treeOperation(sender), source = drag.isLocal ? materialDragSource.treeItem : nil
            guard !operation.isEmpty, let zone = treeZone(at:point,drag:drag), let onMaterialTreeDrop else { return false }
            let urls = source == nil ? ProjectFiles.files(from:sender.draggingPasteboard) : []
            guard source != nil || !urls.isEmpty else { return false }
            let items = urls.map { ProjectFiles.Import(url:$0,move:operation != .copy) }
            materialTreeWriting = true
            onMaterialTreeDrop(root,source,items,zone,zone.middle.map { point.y >= $0 } ?? false)
            return true
        }
        guard materialTarget?.contains(point) == true else { return false }
        droppedFiles = ProjectFiles.files(from:sender.draggingPasteboard)
        onMaterialDrag?("drop")
        return !droppedFiles.isEmpty
    }
}

extension App {
    private func materialIcon(_ url:URL) -> String? {
        let image = NSWorkspace.shared.icon(forFile:url.path)
        let size = NSSize(width:64,height:64)
        let small = NSImage(size:size)
        small.lockFocus()
        image.draw(in:NSRect(origin:.zero,size:size))
        small.unlockFocus()
        guard let tiff = small.tiffRepresentation else { return nil }
        return NSBitmapImageRep(data:tiff)?.representation(using:.png,properties:[:])?.base64EncodedString()
    }

    private func writeMaterials(_ keys:Set<UUID>, perform:@escaping @Sendable () throws -> Void) async throws {
        guard importingProjects.isDisjoint(with:keys) else { throw ProjectFiles.Failure.copying }
        importingProjects.formUnion(keys)
        defer { importingProjects.subtract(keys) }
        try await Task.detached(priority:.userInitiated,operation:perform).value
    }

    func dropMaterialTree(_ project:String, source:MaterialDragSource.TreeItem?, items:[ProjectFiles.Import],
                          zone:MaterialTreeDropZone, after:Bool) async {
        send("materialTreeDropStart",["id":project])
        var result:[String:Any] = ["id":project,"to":zone.to]
        defer { send("materialTreeDropFinish",result) }
        do {
            guard current == nil, ui.materialTree, ui.materialProject == project, ui.materialBatch.isEmpty
            else { throw ProjectFiles.Failure.unavailable }
            let owners = try vault.materialTree(project)
            guard let destination = owners[zone.to] else { throw ProjectFiles.Failure.unavailable }
            if let source {
                guard source.root == project, let from = owners[source.owner],
                      (source.owner == zone.to) == (from.folder == destination.folder) else { throw ProjectFiles.Failure.unavailable }
                try await writeMaterials([from.directory.key,destination.directory.key]) {
                    try destination.placeInTree(source.file,from:from,anchor:zone.anchor,after:after)
                }
                result["message"] = source.owner == zone.to ? "已调整资料顺序" : "已移动资料"
            } else {
                try await writeMaterials([destination.directory.key]) {
                    try destination.importInTree(items,anchor:zone.anchor,after:after)
                }
                result["message"] = (items.allSatisfy(\.move) ? "已移动 " : "已复制 ") + "\(items.count) 项资料"
            }
        } catch { result["error"] = error.localizedDescription }
    }

    func materialAction(_ project:String,_ data:[String:Any]) async throws -> Any? {
        guard current == nil, let op = data["op"] as? String else { throw ProjectFiles.Failure.unavailable }
        if op == "tree" {
            let owners = try vault.materialTree(project)
            // The overview only needs names and file metadata, not a rendered
            // Finder icon for every attachment across all tasks.
            return await Task.detached(priority:.userInitiated) {
                owners.compactMapValues { files in try? files.treeEntries().map { $0.metadata() } }
            }.value
        }
        if op == "pasteInTree" {
            guard ui.materialTree, ui.materialProject == project, ui.materialBatch.isEmpty,
                  let to = data["to"] as? String, let destination = try vault.materialTree(project)[to]
            else { throw ProjectFiles.Failure.unavailable }
            let urls = ProjectFiles.files(from:materialClipboard)
            guard !urls.isEmpty else { throw ProjectFiles.Failure.clipboard }
            let items = urls.map { ProjectFiles.Import(url:$0,move:false) }
            let anchor = data["anchor"] as? String
            try await writeMaterials([destination.directory.key]) {
                try destination.importInTree(items,anchor:anchor,after:false)
            }
            return true
        }
        let ids = data["ids"] as? [String] ?? []
        let files = try vault.materialFiles(project)
        let batch = data["batch"] as? String ?? ""
        switch op {
        case "list":
            let rows = try await Task.detached(priority:.userInitiated) {
                try files.entries().map { $0.metadata() }
            }.value
            return rows.map { row in
                var result = row
                if let path = row["path"] as? String {
                    result["icon"] = materialIcon(URL(fileURLWithPath:path))
                }
                return result
            }
        case "choose","drop","paste":
            guard ui.materialProject == project, batch == ui.materialBatch else { throw ProjectFiles.Failure.unavailable }
            let urls:[URL]
            if op == "choose" {
                guard !batch.isEmpty else { throw ProjectFiles.Failure.unavailable }
                #if TESTING
                if let selection = testMaterialSelection { return ui.stageMaterials(selection,move:false) }
                #endif
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = true
                panel.allowsMultipleSelection = true
                panel.prompt = "选择"
                panel.message = "可多选文件和文件夹。确认后会复制到资料文件夹，原件保留在原位置。"
                guard await panel.beginSheetModal(for:window) == .OK else { return nil }
                guard ui.materialProject == project, ui.materialBatch == batch else { return nil }
                urls = panel.urls
            } else {
                urls = op == "paste" ? ProjectFiles.files(from:materialClipboard) : ui.droppedFiles
                if op == "drop" { ui.droppedFiles = [] }
                guard !urls.isEmpty else { throw ProjectFiles.Failure.clipboard }
            }
            if !batch.isEmpty { return ui.stageMaterials(urls,move:op == "drop") }
            let items = urls.map { ProjectFiles.Import(url:$0,move:op == "drop") }
            try await writeMaterials([files.directory.key]) { try files.importItems(items) }
        case "confirm":
            guard ui.materialProject == project, !batch.isEmpty, batch == ui.materialBatch,
                  !ids.isEmpty, Set(ids).count == ids.count else { throw ProjectFiles.Failure.unavailable }
            let items = ids.compactMap { ui.pendingFiles[$0] }
            guard items.count == ids.count else { throw ProjectFiles.Failure.unavailable }
            try await writeMaterials([files.directory.key]) { try files.importItems(items) }
            if ui.materialBatch == batch { ui.pendingFiles.removeAll() }
        case "delete":
            guard !importingProjects.contains(files.directory.key) else { throw ProjectFiles.Failure.copying }
            try files.trashManaged(ids)
        case "copy":
            try ProjectFiles.copy(files.selected(ids).map { try $0.resolve() },to:materialClipboard)
        case "menu","open":
            let entries = try files.selected(ids)
            let urls = try? entries.map { try $0.resolve().absoluteURL }
            let action:MaterialMenu.Action
            if op == "menu" {
                guard ui.materialProject == project, ui.materialBatch.isEmpty,
                      let x = data["x"] as? CGFloat, let y = data["y"] as? CGFloat,
                      ui.materialTarget?.contains(NSPoint(x:x,y:y)) == true else { throw ProjectFiles.Failure.unavailable }
                let popup = MaterialMenu(urls:urls ?? [])
                let point = ui.convert(NSPoint(x:x,y:ui.isFlipped ? y : ui.bounds.height-y),to:nil)
                #if TESTING
                if let testMaterialMenu {
                    testMaterialMenu(popup.menu)
                    guard popup.choice != nil else { return nil }
                }
                #endif
                if popup.choice == nil {
                    popup.menu.popUp(positioning:nil,at:window.convertPoint(toScreen:point),in:nil)
                }
                guard let choice = popup.choice, current == nil, ui.materialProject == project else { return nil }
                if case .delete = choice { return "delete" }
                action = choice
            } else { action = .open }
            guard let urls else { throw ProjectFiles.Failure.missing }
            try await openMaterials(urls,action:action)
        default: throw ProjectFiles.Failure.unavailable
        }
        return true
    }

    private func openMaterialFolder(_ url:URL) throws {
        let workspace = NSWorkspace.shared
        // On macOS 26, opening a deep path in column view can leave the
        // horizontal scroller at the far left. Selecting the folder explicitly
        // scrolls its contents into view. In list/icon views enter it instead.
        if UserDefaults(suiteName:"com.apple.finder")?.string(forKey:"FXPreferredViewStyle") == "clmv" {
            workspace.activateFileViewerSelecting([url])
        } else if !workspace.selectFile(nil,inFileViewerRootedAtPath:url.path) {
            throw ProjectFiles.Failure.open
        }
    }

    private func openMaterials(_ urls:[URL], action:MaterialMenu.Action) async throws {
        let workspace = NSWorkspace.shared
        switch action {
        case .open:
            for url in urls {
                let info = try url.resourceValues(forKeys:[.isDirectoryKey,.isPackageKey])
                let folder = info.isDirectory == true && info.isPackage != true
                #if TESTING
                if testMaterialSelection != nil {
                    testMaterialOp = (folder ? "folder" : "open",[url])
                    continue
                }
                #endif
                if folder {
                    try openMaterialFolder(url)
                } else if !workspace.open(url) { throw ProjectFiles.Failure.open }
            }
        case .reveal:
            #if TESTING
            if testMaterialSelection != nil { testMaterialOp = ("reveal",urls); return }
            #endif
            workspace.activateFileViewerSelecting(urls)
        case .openWith(let selected):
            #if TESTING
            if testMaterialSelection != nil { testMaterialOp = (selected == nil ? "other" : "with",urls); return }
            #endif
            let app:URL
            if let selected {
                // This URL comes exclusively from the native Launch Services menu.
                app = selected
            } else {
                let panel = NSOpenPanel()
                panel.allowedContentTypes = [.applicationBundle]
                panel.directoryURL = URL(fileURLWithPath:"/Applications")
                panel.prompt = "打开"
                guard await panel.beginSheetModal(for:window) == .OK, let choice = panel.url else { return }
                app = choice
            }
            if Bundle(url:app)?.bundleIdentifier == "com.apple.finder",
               urls.allSatisfy({ $0.hasDirectoryPath && (try? $0.resourceValues(forKeys:[.isPackageKey]).isPackage) == false }) {
                for url in urls { try openMaterialFolder(url) }
            } else {
                _ = try await workspace.open(urls,withApplicationAt:app,configuration:.init())
            }
        case .store:
            var search = URLComponents()
            search.scheme = "macappstore"
            search.host = "apps.apple.com"
            search.path = "/search"
            search.queryItems = [URLQueryItem(name:"term",value:urls[0].pathExtension)]
            guard let url = search.url, workspace.open(url) else { throw ProjectFiles.Failure.open }
        case .delete: break // Deletion always goes through the workspace confirmation.
        }
    }
}
