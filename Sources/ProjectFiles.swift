import AppKit

// Managed items live in the project directory. Read existing bookmarks from
// the encrypted record for compatibility with previously linked originals.
struct ProjectFiles {
    enum Failure: LocalizedError {
        case unavailable, missing, clipboard, recursive, open, copying, overlap, alreadyStored, incomplete
        var errorDescription: String? {
            switch self {
            case .unavailable: return "无法访问该项目的资料。"
            case .missing: return "找不到原件，请检查文件位置或磁盘连接。"
            case .clipboard: return "请先在访达或项目资料中复制文件或文件夹。"
            case .recursive: return "无法将文件夹复制到它自身或其子目录。"
            case .open: return "无法打开资料，请尝试其他打开方式。"
            case .copying: return "正在导入资料，请稍后再试。"
            case .overlap: return "请勿同时移动文件夹和其中的资料。"
            case .alreadyStored: return "该资料已在此项目中。"
            case .incomplete: return "移动未全部完成，请检查原位置和项目资料。已移入的文件仍保存在项目中。"
            }
        }
    }

    let folder: URL
    let directory: ProjectDirectory
    let links: [[String:String]]

    private static func projects(in library:String) throws -> [[String:Any]] {
        guard let db = try JSONSerialization.jsonObject(with:Data(library.utf8)) as? [String:Any],
              let items = db["items"] as? [[String:Any]] else { throw Failure.unavailable }
        return items.filter { $0["type"] as? String == "project" && $0["sample"] as? Bool != true }
    }

    private static func folderKey(_ row:[String:Any]) -> UUID? {
        UUID(uuidString:row["materialFolder"] as? String ?? row["id"] as? String ?? "")
    }

    static func projectNames(_ json:String) throws -> [UUID:String] {
        var names:[UUID:String] = [:]
        for row in try projects(in:json) {
            guard let key = folderKey(row), names[key] == nil else { throw Failure.unavailable }
            names[key] = row["name"] as? String ?? ""
        }
        return names
    }

    init(library:String, project:String, root:URL) throws {
        let projects = try Self.projects(in:library)
        guard let row = projects.first(where:{ $0["id"] as? String == project }),
              let key = Self.folderKey(row),
              projects.filter({ Self.folderKey($0) == key }).count == 1
        else { throw Failure.unavailable }
        directory = ProjectDirectory(root:root,key:key,name:row["name"] as? String ?? "")
        folder = try directory.ensure()
        links = row["materials"] as? [[String:String]] ?? []
    }

    struct Entry {
        let id:String
        let url:URL?
        let name:String
        let linked:Bool

        func resolve() throws -> URL {
            guard let url, FileManager.default.fileExists(atPath:url.path) else { throw Failure.missing }
            return url
        }

        func metadata() -> [String:Any] {
            var row:[String:Any] = ["id":id,"name":name,"linked":linked]
            guard let url, let info = try? url.resourceValues(forKeys:[
                .contentModificationDateKey,.localizedTypeDescriptionKey,.isDirectoryKey,.isPackageKey
            ]) else {
                row["missing"] = true
                return row
            }
            row["path"] = url.path
            let kinds = ["md":"Markdown 文档","markdown":"Markdown 文档","pdf":"PDF 文档",
                         "ppt":"PPT 演示文稿","pptx":"PPT 演示文稿","doc":"Word 文档","docx":"Word 文档",
                         "xls":"Excel 表格","xlsx":"Excel 表格","png":"PNG 图片","jpeg":"JPEG 图片","jpg":"JPEG 图片"]
            row["kind"] = info.isDirectory == true && info.isPackage != true ? "文件夹" :
                kinds[url.pathExtension.lowercased()] ?? info.localizedTypeDescription ?? "文件"
            row["modified"] = info.contentModificationDate?.timeIntervalSince1970
            return row
        }
    }

    private func references() -> [Entry] {
        links.compactMap { link in
            guard let id = link["id"], let name = link["name"] else { return nil }
            var stale = false
            let resolved = link["bookmark"].flatMap { Data(base64Encoded:$0) }.flatMap {
                try? URL(resolvingBookmarkData:$0,options:[.withoutUI,.withoutMounting],bookmarkDataIsStale:&stale)
            }
            let url = resolved?.isFileURL == true ? resolved : nil
            return Entry(id:id,url:url,name:url?.lastPathComponent ?? name,linked:true)
        }
    }

    private func checkFolder() throws {
        try directory.validate(folder)
    }

    func entries() throws -> [Entry] {
        try checkFolder()
        let fm = FileManager.default
        var result = references()
        if fm.fileExists(atPath:folder.path) {
            let urls = try fm.contentsOfDirectory(at:folder,includingPropertiesForKeys:nil)
            for url in urls where url.lastPathComponent != ".DS_Store" {
                result.append(Entry(id:"copy-"+url.lastPathComponent,url:url,name:url.lastPathComponent,linked:false))
            }
        }
        return result
    }

    func selected(_ ids:[String]) throws -> [Entry] {
        let requested = Set(ids)
        let result = try entries().filter { requested.contains($0.id) }
        guard !ids.isEmpty, result.count == ids.count else { throw Failure.unavailable }
        return result
    }

    struct Import {
        let url:URL
        let move:Bool
        private let identity:FileIdentity?

        // The add dialog may remain open while files change in Finder. Never
        // move an unrelated replacement that appeared at the same path.
        private struct FileIdentity:Equatable {
            let volume:dev_t
            let inode:ino_t
            init?(_ url:URL) {
                var info = stat()
                guard lstat(url.path,&info) == 0 else { return nil }
                volume = info.st_dev
                inode = info.st_ino
            }
        }

        init(url:URL,move:Bool) {
            self.url = url
            self.move = move
            identity = move ? FileIdentity(url) : nil
        }

        func validateMove() throws {
            if move && (identity == nil || FileIdentity(url) != identity) { throw Failure.missing }
        }
    }

    private func availableTarget(_ url:URL, directory:Bool) -> URL {
        let ext = directory || url.pathExtension.isEmpty ? "" : "." + url.pathExtension
        let base = String(url.lastPathComponent.dropLast(ext.count))
        var target = folder.appendingPathComponent(url.lastPathComponent,isDirectory:directory)
        var n = 2
        while FileManager.default.fileExists(atPath:target.path) ||
                (try? FileManager.default.destinationOfSymbolicLink(atPath:target.path)) != nil {
            target = folder.appendingPathComponent(base + " \(n)" + ext,isDirectory:directory)
            n += 1
        }
        return target
    }

    func importItems(_ items:[Import]) throws {
        guard !items.isEmpty, items.allSatisfy({ $0.url.isFileURL }) else { throw Failure.clipboard }
        try checkFolder()
        let fm = FileManager.default
        let destination = folder.resolvingSymlinksInPath().pathComponents
        let root = folder.deletingLastPathComponent().resolvingSymlinksInPath().pathComponents
        let staging = directory.root.appendingPathComponent(UUID().uuidString+".partial",isDirectory:true)
        try fm.createDirectory(at:staging,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        // Only disposable copies ever enter this directory. A failed move
        // must never leave a user's original in temporary cleanup storage.
        defer { try? fm.removeItem(at:staging) }
        var prepared:[(source:URL,item:Import,isDirectory:Bool)] = []
        var moving = [[String]]()
        for (index,item) in items.enumerated() {
            let url = item.url
            let resolved = url.resolvingSymlinksInPath()
            guard !destination.starts(with:resolved.pathComponents) else { throw Failure.recursive }
            let isFolder = try resolved.resourceValues(forKeys:[.isDirectoryKey]).isDirectory == true
            if item.move {
                // Move a symbolic link itself, never its target. Exclude the
                // enclosing project directories from transfers between projects.
                let parent = url.deletingLastPathComponent().resolvingSymlinksInPath().pathComponents
                guard parent != destination else { throw Failure.alreadyStored }
                guard parent != root else { throw Failure.unavailable }
                let path = parent + [url.lastPathComponent]
                guard !moving.contains(where:{ path.starts(with:$0) || $0.starts(with:path) }) else { throw Failure.overlap }
                moving.append(path)
                prepared.append((url,item,isFolder))
            } else {
                let temp = staging.appendingPathComponent(String(index),isDirectory:isFolder)
                try fm.copyItem(at:resolved,to:temp)
                prepared.append((temp,item,isFolder))
            }
        }
        var published:[(source:URL,target:URL)] = []
        do {
            for (source,item,isFolder) in prepared {
                try checkFolder()
                try item.validateMove()
                let target = availableTarget(item.url,directory:isFolder)
                try fm.moveItem(at:source,to:target)
                published.append((source,target))
            }
        } catch {
            var incomplete = false
            for item in published.reversed() {
                do { try fm.moveItem(at:item.target,to:item.source) }
                catch { incomplete = true }
            }
            if incomplete { throw Failure.incomplete }
            throw error
        }
    }

    // Only the explicit removal of the final owner can retire this directory.
    // A website or profile change also retires an ID but keeps its files.
    func validateRemoval(from next:String) throws {
        guard try !Self.projects(in:next).contains(where:{ Self.folderKey($0) == directory.key })
        else { throw Failure.unavailable }
    }

    private func trash(_ url:URL) throws {
        #if TESTING
        // Never put test fixtures in the user's Trash.
        let trash = folder.deletingLastPathComponent().appendingPathComponent("test-trash")
        try FileManager.default.createDirectory(at:trash,withIntermediateDirectories:true)
        try FileManager.default.moveItem(at:url,to:trash.appendingPathComponent(UUID().uuidString))
        #else
        try FileManager.default.trashItem(at:url,resultingItemURL:nil)
        #endif
    }

    func trashManaged(_ ids:[String]) throws {
        let managed = try selected(ids).filter { !$0.linked }
        for item in managed { try trash(item.resolve()) }
    }

    func trashFolder() throws {
        try checkFolder()
        if FileManager.default.fileExists(atPath:folder.path) {
            try trash(folder)
        }
    }

    @MainActor static func files(from board:NSPasteboard) -> [URL] {
        board.readObjects(forClasses:[NSURL.self],options:[.urlReadingFileURLsOnly:true]) as? [URL] ?? []
    }

    @MainActor static func copy(_ urls:[URL], to board:NSPasteboard) throws {
        board.clearContents()
        guard board.writeObjects(urls as [NSURL]) else { throw Failure.clipboard }
    }
}
