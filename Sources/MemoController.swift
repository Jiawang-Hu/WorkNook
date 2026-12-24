import AppKit
import WebKit

@MainActor
final class MemoController: NSObject, WKURLSchemeHandler {
    private var storage:MemoStorage?
    var loaded:Bool { storage != nil }
    private let index = MemoIndex()
    let cloud = MemoCloud()
    private let ocr = MemoRecognition()
    private var loading:[ObjectIdentifier:Task<Void,Never>] = [:]
    private let exporter = MemoExport()
    private var openedAttachments = Set<URL>()

    func handle(_ action:String,value:String,data:[String:Any],app:App) async throws -> Any {
        if action == "memoCloud",value == "resume" { return ["resume":app.vault.hasMemoRecords] }
        if action == "memoLoad" {
            let files = try app.vault.memoStorage()
            let content = try await index.load(files)
            storage = files
            return content
        }
        guard let storage else { throw VaultFailure.notReady }
        switch action {
        case "memoCloud":
            if ["fileList","filePrepare","fileOCR","fileQuery","fileSnippet"].contains(value) {
                return try await index.documentAction(value,data,in:storage,cloud:cloud)
            }
            return try await cloud.handle(value,data,in:storage,index:index)
        case "memoSave":
            try await index.save(value,discarded:data["discarded"] as? [String] ?? [],to:storage)
            return true
        case "memoImage":
            return try await Task.detached(priority:.userInitiated) { try storage.importImage(value) }.value
        case "memoFile":
            let id = try await Task.detached(priority:.userInitiated) { try storage.importAttachment(value) }.value
            await index.trackAttachment(id,name:data["name"] as? String ?? "附件")
            return id.uuidString
        case "memoExport":
            return try await exporter.perform(value,data:data,app:app,storage:storage)
        default:
            guard let id = UUID(uuidString:value) else { throw VaultFailure.invalid }
            if action == "memoRecognize" { return try await ocr.read(id,in:storage) }
            if action == "memoSaveAttachment" {
                return try await saveAttachment(id,storage:storage,app:app)
            }
            if action == "memoOpenAttachment" {
                return try await openAttachment(id,storage:storage,app:app)
            }
            guard action == "memoCopy" else { throw VaultFailure.invalid }
            let bytes = try await Task.detached { try storage.image(id) }.value
            guard let image = NSImage(data:bytes) else { throw VaultFailure.invalid }
            #if TESTING
            let board = app.materialClipboard
            #else
            let board = NSPasteboard.general
            #endif
            board.clearContents()
            guard board.writeObjects([image]) else { throw MemoFailure("图片复制失败，请重试。") }
            return true
        }
    }

    private func saveAttachment(_ id:UUID,storage:MemoStorage,app:App) async throws -> Bool {
        guard app.window.attachedSheet == nil else { return false }
        let name = try await index.attachmentName(id,includingImports:true)
        let panel = NSSavePanel()
        panel.title = "另存备忘录附件"
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        #if TESTING
        let target:URL?
        if let choose = app.testSavePanel { target = choose(panel) }
        else { target = await panel.beginSheetModal(for:app.window) == .OK ? panel.url : nil }
        #else
        let target = await panel.beginSheetModal(for:app.window) == .OK ? panel.url : nil
        #endif
        guard let target else { return false }
        _ = try await index.attachmentName(id,includingImports:true)
        return try await Task.detached(priority:.userInitiated) {
            try storage.attachment(id).write(to:target,options:.atomic)
            return true
        }.value
    }

    private func openAttachment(_ id:UUID,storage:MemoStorage,app:App) async throws -> Bool {
        let file = try await stageAttachment(id,storage:storage)
        let opened:Bool
        #if TESTING
        if let open = app.testOpenExternal { opened = open(file) }
        else { opened = NSWorkspace.shared.open(file) }
        #else
        opened = NSWorkspace.shared.open(file)
        #endif
        guard opened else {
            discardAttachmentCopy(file)
            throw MemoFailure("无法打开附件，请检查系统是否已安装支持该文件类型的应用。")
        }
        return true
    }

    func stageAttachmentDrag(_ id:UUID) async throws -> URL {
        guard let storage else { throw VaultFailure.notReady }
        return try await stageAttachment(id,storage:storage)
    }

    private func stageAttachment(_ id:UUID,storage:MemoStorage) async throws -> URL {
        let name = try await index.attachmentName(id,includingImports:true)
        let file = try await Task.detached(priority:.userInitiated) {
            let bytes = try storage.attachment(id)
            let fm = FileManager.default
            let folder = fm.temporaryDirectory.appendingPathComponent("WorkNook-attachment-"+UUID().uuidString,isDirectory:true)
            try fm.createDirectory(at:folder,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
            let file = folder.appendingPathComponent(name)
            do {
                try bytes.write(to:file,options:.withoutOverwriting)
                try fm.setAttributes([.posixPermissions:0o600],ofItemAtPath:file.path)
                return file
            } catch {
                try? fm.removeItem(at:folder)
                throw error
            }
        }.value
        openedAttachments.insert(file.deletingLastPathComponent())
        return file
    }

    func discardAttachmentCopy(_ file:URL) {
        let folder = file.deletingLastPathComponent()
        guard openedAttachments.contains(folder) else { return }
        do {
            try FileManager.default.removeItem(at:folder)
            openedAttachments.remove(folder)
        } catch {}
    }

    func cleanOpenedAttachments() {
        for folder in openedAttachments { try? FileManager.default.removeItem(at:folder) }
        openedAttachments.removeAll()
    }

    // Only the local workspace configuration registers this scheme. The renderer
    // never receives the directory, a readable file: URL or the encryption key.
    func webView(_ webView:WKWebView,start task:WKURLSchemeTask) {
        guard let storage,let url = task.request.url, url.host == "image",
              let id = UUID(uuidString:url.lastPathComponent),url.path == "/"+id.uuidString else {
            task.didFailWithError(URLError(.badURL));return
        }
        let key = ObjectIdentifier(task)
        loading[key] = Task {
            defer { loading[key] = nil }
            do {
                let bytes = try await Task.detached { try storage.image(id) }.value
                guard !Task.isCancelled else { return }
                let mime = bytes.first == 0x89 ? "image/png" : "image/jpeg"
                task.didReceive(URLResponse(url:url,mimeType:mime,expectedContentLength:bytes.count,textEncodingName:nil))
                task.didReceive(bytes)
                task.didFinish()
            } catch { if !Task.isCancelled { task.didFailWithError(error) } }
        }
    }
    func webView(_ webView:WKWebView,stop task:WKURLSchemeTask) {
        loading.removeValue(forKey:ObjectIdentifier(task))?.cancel()
    }
}

private actor MemoRecognition {
    func read(_ id:UUID,in storage:MemoStorage) throws -> [[String:Any]] {
        try storage.recognize(id)
    }
}
