import Foundation

// Keep the stable project ID on the directory, independent of its display
// name. No paths sent from the web view are used to locate existing folders.
struct ProjectDirectory {
    let root:URL
    let key:UUID
    let name:String

    private static let ownerAttribute = "com.worknook.project-id"
    private static let fm = FileManager.default

    init(root:URL,key:UUID,name:String) {
        self.root = root
        self.key = key
        // Only a single non-hidden path component may be derived from a title.
        var safe = name.replacingOccurrences(of:"/",with:"／")
            .replacingOccurrences(of:":",with:"：").replacingOccurrences(of:"\0",with:"")
            .trimmingCharacters(in:.whitespacesAndNewlines)
        if safe.hasPrefix(".") { safe = "．" + safe.dropFirst() }
        while safe.utf8.count > 230 { safe.removeLast() }
        self.name = safe.isEmpty ? "未命名项目" : safe
    }

    private func owner(_ url:URL) throws -> UUID? {
        var bytes = [UInt8](repeating:0,count:36)
        let count = getxattr(url.path,Self.ownerAttribute,&bytes,bytes.count,0,XATTR_NOFOLLOW)
        if count == -1 && errno == ENOATTR { return nil }
        guard count == 36, let id = UUID(uuidString:String(decoding:bytes,as:UTF8.self)) else {
            throw ProjectFiles.Failure.unavailable
        }
        return id
    }

    private func tag(_ url:URL) throws {
        let id = key.uuidString
        guard setxattr(url.path,Self.ownerAttribute,id,id.utf8.count,0,XATTR_NOFOLLOW | XATTR_CREATE) == 0
        else { throw ProjectFiles.Failure.unavailable }
    }

    static func checkDirectory(_ dir:URL) throws {
        let info = try dir.resourceValues(forKeys:[.isSymbolicLinkKey,.isDirectoryKey])
        guard info.isDirectory == true, info.isSymbolicLink != true else { throw ProjectFiles.Failure.unavailable }
    }

    func validate(_ url:URL) throws {
        try Self.checkDirectory(root)
        try Self.checkDirectory(url)
        guard try owner(url) == key else { throw ProjectFiles.Failure.unavailable }
    }

    // A UUID-named folder without an owner attribute is the previous layout.
    // Tag it before renaming so an interrupted migration can still find it.
    func ensure(rename:Bool = false, busy:Set<UUID> = [], changed:(URL?,URL)->Void = { _,_ in }) throws -> URL {
        let fm = Self.fm
        try fm.createDirectory(at:root,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        try Self.checkDirectory(root)
        let preferred = root.appendingPathComponent(name,isDirectory:true)
        if fm.fileExists(atPath:preferred.path), try owner(preferred) == key {
            try Self.checkDirectory(preferred)
            if !rename { return preferred }
        }
        var existing:URL?
        let dirs = try fm.contentsOfDirectory(at:root,includingPropertiesForKeys:[.isDirectoryKey,.isSymbolicLinkKey])
        for url in dirs {
            let info = try url.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
            guard info.isDirectory == true, info.isSymbolicLink != true else { continue }
            let id = try owner(url)
            if id == key || (id == nil && url.lastPathComponent == key.uuidString) {
                guard existing == nil else { throw ProjectFiles.Failure.unavailable }
                existing = url
                if id == key && !rename { return url }
            }
        }
        if busy.contains(key) { throw ProjectFiles.Failure.copying }
        if let existing, try owner(existing) == nil { try tag(existing) }
        var target = preferred
        var suffix = 2
        while fm.fileExists(atPath:target.path) || (try? fm.destinationOfSymbolicLink(atPath:target.path)) != nil {
            if let existing, existing.lastPathComponent.caseInsensitiveCompare(target.lastPathComponent) == .orderedSame,
               try owner(target) == key { break }
            target = root.appendingPathComponent(name+" "+String(suffix),isDirectory:true)
            suffix += 1
        }
        if let existing {
            if existing.lastPathComponent != target.lastPathComponent {
                try fm.moveItem(at:existing,to:target)
                changed(existing,target)
            }
        } else {
            try fm.createDirectory(at:target,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
            do { try tag(target) }
            catch { rmdir(target.path); throw error }
            changed(nil,target)
        }
        return target
    }
}
