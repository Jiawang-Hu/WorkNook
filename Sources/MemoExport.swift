import AppKit

private struct MemoFolder: Codable {
    let url:URL
    let device:UInt64
    let node:UInt64
    init?(_ folder:URL) {
        url = folder.resolvingSymlinksInPath().standardizedFileURL
        guard url.isFileURL,FileManager.default.isWritableFile(atPath:url.path),
              let values = try? FileManager.default.attributesOfItem(atPath:url.path),
              values[.type] as? FileAttributeType == .typeDirectory,
              let device = values[.systemNumber] as? NSNumber,
              let node = values[.systemFileNumber] as? NSNumber else { return nil }
        self.device = device.uint64Value
        self.node = node.uint64Value
    }
    var valid:Bool {
        guard let folder = MemoFolder(url) else { return false }
        return folder.device == device && folder.node == node && folder.url == url
    }
}

@MainActor
final class MemoExport {
    private var selected:MemoFolder?
    private var token = ""
    private var receipt = ""
    private var outputs:[URL] = []
    private var busy = false

    private func select(_ folder:MemoFolder) -> [String:Any] {
        selected = folder
        token = UUID().uuidString
        outputs = []
        return ["path":folder.url.path,"token":token]
    }

    func perform(_ command:String,data:[String:Any],app:App,storage:MemoStorage) async throws -> [String:Any] {
        guard !busy else { throw MemoFailure("正在导出，请稍候。") }
        busy = true
        defer { busy = false }
        switch command {
        case "restore":
            guard let bytes = try storage.read("destination") else { return [:] }
            let folder = try JSONDecoder().decode(MemoFolder.self,from:bytes)
            return folder.valid ? select(folder) : ["unavailable":true]
        case "choose":
            guard app.window.attachedSheet == nil else { return ["cancelled":true] }
            let panel = NSOpenPanel()
            panel.title = "选择备忘录导出位置"
            panel.prompt = "选取"
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.canCreateDirectories = true
            panel.directoryURL = selected?.url ?? FileManager.default.urls(for:.downloadsDirectory,in:.userDomainMask).first
            let url:URL?
            #if TESTING
            if let mock = app.testOpenPanel { url = mock(panel)?.first }
            else { url = await panel.beginSheetModal(for:app.window) == .OK ? panel.url : nil }
            #else
            url = await panel.beginSheetModal(for:app.window) == .OK ? panel.url : nil
            #endif
            guard let url else { return ["cancelled":true] }
            guard let folder = MemoFolder(url) else { throw MemoFailure("此文件夹不可写，请更换保存位置。") }
            return select(folder)
        case "reveal":
            guard data["token"] as? String == token,data["receipt"] as? String == receipt,
                  selected?.valid == true,!outputs.isEmpty,
                  outputs.allSatisfy({ url in
                      let attributes = try? url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
                      return attributes?.isRegularFile == true && attributes?.isSymbolicLink == false
                  }) else { throw MemoFailure("文件位置已变化，请在访达中检查。") }
            #if TESTING
            app.testMaterialOp = ("reveal",outputs)
            #else
            NSWorkspace.shared.activateFileViewerSelecting(outputs)
            #endif
            return ["ok":true]
        case "save":
            guard data["token"] as? String == token,let folder = selected,folder.valid else { return ["expired":true] }
            let payload = try JSONSerialization.data(withJSONObject:data)
            let files = try await Task.detached(priority:.userInitiated) {
                let request = try JSONDecoder().decode(MemoExportRequest.self,from:payload)
                return try request.write(to:folder,storage:storage)
            }.value
            outputs = files
            receipt = UUID().uuidString
            // A preferences error must not turn a completed export into a failed export.
            var response:[String:Any] = ["receipt":receipt,"files":files.map(\.lastPathComponent)]
            do { try storage.write(JSONEncoder().encode(folder),as:"destination") }
            catch { response["warning"] = "文档已导出，但未能记住保存位置。" }
            return response
        default:throw VaultFailure.invalid
        }
    }
}

struct MemoExportRequest:Decodable {
    enum Format:String,Decodable { case docx,pdf }
    struct Record:Decodable {
        struct Block:Decodable {
            struct Run:Decodable { let text:String;let flags:[String];let highlight:String? }
            let runs:[Run]?
            let cells:[String]?
            let image:UUID?
            let name:String?
            let caption:String?
        }
        let title:String
        let date:String
        let time:String
        let category:String
        let color:String
        let tags:[String]
        let body:[Block]
    }
    let format:Format
    let split:Bool
    let name:String
    let notes:[Record]

    private func filename(_ raw:String) -> String {
        var name = raw.components(separatedBy:CharacterSet(charactersIn:"/:\\?*<>|\"").union(.controlCharacters)).joined(separator:"-")
        name = name.trimmingCharacters(in:.whitespaces.union(CharacterSet(charactersIn:".")))
        while name.utf8.count > 188 { name.removeLast() }
        return name.isEmpty ? "备忘录" : name
    }

    fileprivate func write(to folder:MemoFolder,storage:MemoStorage) throws -> [URL] {
        guard !notes.isEmpty else { throw MemoFailure("请先选择要导出的记录。") }
        let fm = FileManager.default
        let tmp = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
        try fm.createDirectory(at:tmp,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        defer { try? fm.removeItem(at:tmp) }
        let batches = split ? notes.map { [$0] } : [notes]
        // Stage every file privately first. A bad image in the last record must not
        // leave half a batch or overwrite any pre-existing document.
        let prepared = try batches.enumerated().map { index,rows -> (URL,String) in
            try autoreleasepool {
                let row = rows[0]
                let suffix = row.title.isEmpty ? row.time.replacingOccurrences(of:":",with:"-") : row.title
                let stem = filename(split ? row.date+" "+suffix : name)
                let out = tmp.appendingPathComponent("\(index)."+format.rawValue)
                try MemoDocument(storage:storage).render(rows,format:format,to:out)
                return (out,stem)
            }
        }
        var outputs:[URL] = []
        do {
            for (file,stem) in prepared {
                guard folder.valid else { throw MemoFailure("文件夹已变化，请重新选择。") }
                var ordinal = 1
                while true {
                    let suffix = ordinal == 1 ? "" : " (\(ordinal))"
                    let destination = folder.url.appendingPathComponent(stem+suffix+"."+format.rawValue)
                    do {
                        try fm.copyItem(at:file,to:destination)
                        outputs.append(destination)
                        break
                    } catch let error as CocoaError where error.code == .fileWriteFileExists {
                        ordinal += 1
                    }
                }
            }
        } catch {
            if !outputs.isEmpty { throw MemoFailure("已导出 \(outputs.count) 个文件，其余未完成。请检查保存位置。") }
            throw error
        }
        return outputs
    }
}
