import AppKit

// Managed items live in the project directory. Read existing bookmarks from
// the encrypted record for compatibility with previously linked originals.
struct ProjectFiles {
    enum Failure: LocalizedError {
        case unavailable, missing, drop, clipboard, recursive, open, copying, overlap, alreadyStored, incomplete, order
        var errorDescription: String? {
            switch self {
            case .unavailable: return "无法访问该条目的资料。"
            case .missing: return "找不到原件，请检查文件位置或磁盘连接。"
            case .drop: return "未能接收文件，请确认文件已下载后重试。"
            case .clipboard: return "请先在访达或资料列表中复制文件或文件夹。"
            case .recursive: return "无法将文件夹复制到它自身或其子目录。"
            case .open: return "无法打开资料，请尝试其他打开方式。"
            case .copying: return "正在导入资料，请稍后再试。"
            case .overlap: return "请勿同时移动文件夹和其中的资料。"
            case .alreadyStored: return "该资料已在此文件夹中。"
            case .incomplete: return "移动未全部完成，请检查原位置和资料列表。已移入的文件仍保存在资料文件夹中。"
            case .order: return "无法保存资料顺序。"
            }
        }
    }

    let folder: URL
    let directory: ProjectDirectory
    let links: [[String:String]]
    private let isTodo:Bool
    private let managedRoots:[URL]

    private static func records(_ json:String) throws -> [String:Any] {
        guard let db = try JSONSerialization.jsonObject(with:Data(json.utf8)) as? [String:Any]
        else { throw Failure.unavailable }
        return db
    }

    private static func todos(in db:[String:Any]) throws -> [UUID:(id:String,projectKey:String?)] {
        guard let value = db["todos"] else { return [:] }
        guard let rows = value as? [[String:Any]] else { throw Failure.unavailable }
        var tasks:[UUID:(id:String,projectKey:String?)] = [:]
        for row in rows {
            guard let id = row["id"] as? String, let key = UUID(uuidString:id), tasks[key] == nil
            else { throw Failure.unavailable }
            tasks[key] = (id,row["projectKey"] as? String)
        }
        return tasks
    }

    static func todoIDs(in json:String) throws -> Set<UUID> {
        try Set(todos(in:records(json)).keys)
    }

    // An address edit replaces the browser ID. Relationships and folders
    // keep the original key, including its spelling in older libraries.
    private struct Project {
        let id:String
        let key:String
        let folder:UUID
        let parentKey:String?
        let name:String
        let links:[[String:String]]
    }

    private static func projects(in db:[String:Any]) throws -> [Project] {
        guard let items = db["items"] as? [[String:Any]] else { throw Failure.unavailable }
        var folders = Set<UUID>(), ids = Set<String>()
        var result:[Project] = []
        for row in items where row["type"] as? String == "project" && row["sample"] as? Bool != true {
            guard let id = row["id"] as? String, ids.insert(id).inserted else { throw Failure.unavailable }
            let key = row["materialFolder"] as? String ?? id
            guard let folder = UUID(uuidString:key), folders.insert(folder).inserted else { throw Failure.unavailable }
            result.append(Project(id:id,key:key,folder:folder,parentKey:row["parentKey"] as? String,
                                  name:row["name"] as? String ?? "",links:row["materials"] as? [[String:String]] ?? []))
        }
        return result
    }

    static func projectNames(_ json:String) throws -> [UUID:String] {
        try Dictionary(uniqueKeysWithValues:projects(in:records(json)).map { ($0.folder,$0.name) })
    }

    init(library:String, project:String, root:URL, todoRoot:URL? = nil) throws {
        let projects = try Self.projects(in:Self.records(library))
        guard let row = projects.first(where:{ $0.id == project }) else { throw Failure.unavailable }
        try self.init(row:row,root:root,todoRoot:todoRoot)
    }

    private init(row:Project,root:URL,todoRoot:URL?) throws {
        isTodo = false
        managedRoots = [root,todoRoot].compactMap { $0 }
        directory = ProjectDirectory(root:root,key:row.folder,name:row.name)
        folder = try directory.ensure()
        links = row.links
    }

    // A task keeps its own folder even if moved to another project or unlinked.
    // Only create the folder on the first import, not while browsing the list.
    init(todo:UUID,root:URL,projectRoot:URL) {
        isTodo = true
        managedRoots = [root,projectRoot]
        directory = ProjectDirectory(root:root,key:todo,name:todo.uuidString)
        folder = root.appendingPathComponent(todo.uuidString,isDirectory:true)
        links = []
    }

    // Resolve one saved hierarchy from a single vault snapshot. Missing owners
    // in the result denote inaccessible folders, distinct from empty folders.
    static func tree(library:String,project:String,root:URL,todoRoot:URL) throws -> [String:ProjectFiles] {
        let db = try records(library)
        let rows = try projects(in:db)
        guard let parent = rows.first(where:{ $0.id == project }) else { throw Failure.unavailable }
        let children = Dictionary(grouping:rows,by:\.parentKey)
        var branch = [parent], keys = Set([parent.key])
        var index = 0
        while index < branch.count {
            let key = branch[index].key
            branch.append(contentsOf:(children[key] ?? []).filter { keys.insert($0.key).inserted })
            index += 1
        }
        guard branch.count > 1 else { throw Failure.unavailable }
        let tasks = try todos(in:db)
        var result:[String:ProjectFiles] = [:]
        for row in branch {
            result[row.id] = try? ProjectFiles(row:row,root:root,todoRoot:todoRoot)
        }
        for (key,task) in tasks {
            guard let owner = task.projectKey, keys.contains(owner) else { continue }
            result["todo:" + task.id] = ProjectFiles(todo:key,root:todoRoot,projectRoot:root)
        }
        return result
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
        if isTodo && !FileManager.default.fileExists(atPath:folder.path) { return [] }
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

    private static let orderAttribute = "com.worknook.material-order"

    private func storedOrder() throws -> [String] {
        let size = getxattr(folder.path,Self.orderAttribute,nil,0,0,XATTR_NOFOLLOW)
        if size == -1 && errno == ENOATTR { return [] }
        guard size >= 0 else { throw Failure.unavailable }
        var data = Data(count:size)
        let count = data.withUnsafeMutableBytes {
            getxattr(folder.path,Self.orderAttribute,$0.baseAddress,size,0,XATTR_NOFOLLOW)
        }
        guard count == size else { throw Failure.unavailable }
        return (try? JSONDecoder().decode([String].self,from:data)) ?? []
    }

    private func saveOrder(_ ids:[String]) throws {
        try checkFolder()
        let data = try JSONEncoder().encode(ids)
        let result = data.withUnsafeBytes {
            setxattr(folder.path,Self.orderAttribute,$0.baseAddress,data.count,0,XATTR_NOFOLLOW)
        }
        guard result == 0 else { throw Failure.order }
    }

    func treeEntries() throws -> [Entry] {
        let rows = try entries()
        guard !rows.isEmpty else { return rows }
        let ranks = try Dictionary(storedOrder().enumerated().map { ($0.element,$0.offset) },uniquingKeysWith:min)
        let locale = Locale(identifier:"zh_CN")
        return rows.sorted { first,second in
            let a = ranks[first.id] ?? Int.max, b = ranks[second.id] ?? Int.max
            if a != b { return a < b }
            let name = first.name.compare(second.name,options:[.numeric,.caseInsensitive,.diacriticInsensitive],locale:locale)
            return name == .orderedSame ? first.id < second.id : name == .orderedAscending
        }
    }

    func placeInTree(_ id:String, from source:ProjectFiles, anchor:String?, after:Bool) throws {
        let sameFolder = source.folder == folder
        guard !sameFolder || (anchor != nil && anchor != id),
              let entry = try source.selected([id]).first, !entry.linked else { throw Failure.unavailable }
        let existing = try treeEntries().map(\.id)
        var order = sameFolder ? existing.filter { $0 != id } : existing
        let insertion = try insertionIndex(in:order,anchor:anchor,after:after)
        if sameFolder {
            _ = try entry.resolve()
            order.insert(id,at:insertion)
            if order != existing { try saveOrder(order) }
            return
        }

        let previousSourceOrder = try source.storedOrder()
        let sourceOrder = previousSourceOrder.filter { $0 != id }
        try importItems([.init(url:try entry.resolve(),move:true)]) { urls in
            guard let url = urls.first else { throw Failure.missing }
            order.insert("copy-" + url.lastPathComponent,at:insertion)
            if sourceOrder != previousSourceOrder { try source.saveOrder(sourceOrder) }
            do { try saveOrder(order) }
            catch {
                if sourceOrder != previousSourceOrder { try? source.saveOrder(previousSourceOrder) }
                throw error
            }
        }
    }

    func importInTree(_ items:[Import], anchor:String?, after:Bool) throws {
        var order = try treeEntries().map(\.id)
        let insertion = try insertionIndex(in:order,anchor:anchor,after:after)
        try importItems(items) { urls in
            order.insert(contentsOf:urls.map { "copy-" + $0.lastPathComponent },at:insertion)
            try saveOrder(order)
        }
    }

    private func insertionIndex(in order:[String], anchor:String?, after:Bool) throws -> Int {
        guard let anchor else { return order.count }
        guard let index = order.firstIndex(of:anchor) else { throw Failure.unavailable }
        return index + (after ? 1 : 0)
    }

    struct Import {
        let url:URL
        let move:Bool
        private let identity:FileIdentity?
        private let temporary:MaterialDropFolder?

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

        init(url:URL,move:Bool,temporary:MaterialDropFolder? = nil) {
            self.temporary = temporary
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

    func importItems(_ items:[Import], finish:([URL]) throws -> Void = { _ in }) throws {
        guard !items.isEmpty, items.allSatisfy({ $0.url.isFileURL }) else { throw Failure.clipboard }
        if isTodo && !FileManager.default.fileExists(atPath:folder.path) {
            guard try directory.ensure() == folder else { throw Failure.unavailable }
        }
        try checkFolder()
        let fm = FileManager.default
        let destination = folder.resolvingSymlinksInPath().pathComponents
        let roots = managedRoots.map { $0.resolvingSymlinksInPath().pathComponents }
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
                // A drop may move a file across owners, never an entire
                // managed directory or the root that contains it.
                let parent = url.deletingLastPathComponent().resolvingSymlinksInPath().pathComponents
                guard parent != destination else { throw Failure.alreadyStored }
                let path = parent + [url.lastPathComponent]
                guard !roots.contains(parent), !roots.contains(path) else { throw Failure.unavailable }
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
            try finish(published.map { $0.target })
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
        guard try !Self.projects(in:Self.records(next)).contains(where:{ $0.folder == directory.key })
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
