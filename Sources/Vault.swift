import Foundation
import CryptoKit
import Security

enum VaultFailure: LocalizedError {
    case key(OSStatus), invalid, notReady
    var errorDescription: String? {
        switch self {
        case .key(let code): return "无法访问 macOS 钥匙串（\(code)），请检查钥匙串权限后重试。"
        case .invalid: return "本地数据无法解密或格式无效，原文件已保留。"
        case .notReady: return "本地资料尚未成功读取，无法保存。"
        }
    }
}

final class Vault {
    private let file: URL
    private let scope: String
    private var cached: SymmetricKey?
    private(set) var canSave = false
    init() {
        #if TESTING
        scope = (profileRun ?? UUID()).uuidString
        file = FileManager.default.temporaryDirectory.appendingPathComponent("local.nook.test." + scope)
        #else
        scope = ""
        file = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("Nook/Library.nook")
        #endif
    }
    private init(file: URL, scope: String) {
        self.file = file
        self.scope = scope
    }
    // The worker reads into its own vault while system authorization is pending.
    func makeReader() -> @Sendable () -> Vault {
        { [file,scope] in Vault(file:file,scope:scope) }
    }
    private func withKeys(_ action:(NookKeyProtocol)->Void) throws {
        let connection = NSXPCConnection(serviceName:NookSigning.service)
        connection.remoteObjectInterface = NSXPCInterface(with:NookKeyProtocol.self)
        connection.setCodeSigningRequirement(NookSigning.requirement(NookSigning.service))
        connection.resume()
        defer { connection.invalidate() }
        var failed = false
        guard let proxy = connection.synchronousRemoteObjectProxyWithErrorHandler({ _ in
            failed = true
        }) as? NookKeyProtocol else { throw VaultFailure.key(errSecNotAvailable) }
        action(proxy)
        if failed { throw VaultFailure.key(errSecNotAvailable) }
    }
    private func key(create: Bool) throws -> SymmetricKey {
        if let cached { return cached }
        var bytes:Data?
        var status = errSecNotAvailable
        try withKeys { proxy in
            proxy.open(scope,create:create) { bytes = $0; status = $1 }
        }
        guard status == errSecSuccess else { throw VaultFailure.key(status) }
        guard let bytes, bytes.count == 32 else { throw VaultFailure.invalid }
        let value = SymmetricKey(data:bytes)
        cached = value
        return value
    }
    // v1 was encrypted by the app itself. Keep its key and an encrypted backup
    // intact while moving the live file to a fresh, service-owned v2 key.
    private let header = Data("Nook-v2\0".utf8)
    private var backup:URL { file.appendingPathExtension("v1") }
    private var legacyQuery:[CFString:Any] {
        #if TESTING
        let service = "local.nook.test." + scope
        #else
        let service = "local.nook.workspace"
        #endif
        return [kSecClass:kSecClassGenericPassword,kSecAttrService:service,kSecAttrAccount:"Nook Local Library v1"]
    }
    private func legacyKey() throws -> SymmetricKey {
        var query = legacyQuery
        query[kSecReturnData] = true
        var result:CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary,&result)
        guard status == errSecSuccess else { throw VaultFailure.key(status) }
        guard let bytes = result as? Data, bytes.count == 32 else { throw VaultFailure.invalid }
        return SymmetricKey(data:bytes)
    }
    private func encode(_ plain:Data, create:Bool) throws -> Data {
        let value = try AES.GCM.seal(plain,using:key(create:create),authenticating:header)
        return header + value.combined!
    }
    private func decode(_ data:Data, legacy:Bool) throws -> Data {
        let secret = try legacy ? legacyKey() : key(create:false)
        let aad = legacy ? Data() : header
        guard let box = try? AES.GCM.SealedBox(combined:data.dropFirst(aad.count)),
              let plain = try? AES.GCM.open(box,using:secret,authenticating:aad) else { throw VaultFailure.invalid }
        return plain
    }
    func read() throws -> String? {
        canSave = false
        guard FileManager.default.fileExists(atPath:file.path) else { canSave = true; return nil }
        let bytes = try Data(contentsOf:file)
        let legacy = !bytes.starts(with:header)
        let plain = try decode(bytes,legacy:legacy)
        guard let json = String(data:plain,encoding:.utf8) else { throw VaultFailure.invalid }
        if legacy {
            let converted = try encode(plain,create:true)
            cached = nil
            guard try decode(converted,legacy:false) == plain,
                  try Data(contentsOf:file) == bytes else { throw VaultFailure.invalid }
            if !FileManager.default.fileExists(atPath:backup.path) {
                try FileManager.default.copyItem(at:file,to:backup)
            }
            try converted.write(to:file,options:.atomic)
        }
        canSave = true
        return json
    }
    // A login choice identifies a saved account. Resolve its current secret
    // only after checking the record and saved address.
    func accountCredentials(id:String,home:URL) throws -> (String,String)? {
        guard canSave, let json = try read(),
              let db = try JSONSerialization.jsonObject(with:Data(json.utf8)) as? [String:Any],
              let rows = db["items"] as? [[String:Any]],
              let row = rows.first(where: { $0["id"] as? String == id && $0["type"] as? String == "account" }),
              row["sample"] as? Bool != true,
              let raw = row["url"] as? String, URL(string:raw) == home,
              let user = row["user"] as? String, !user.isEmpty, user.count <= 240 else { return nil }
        let password = row["pass"] as? String ?? ""
        return password.count <= 2048 ? (user,password) : nil
    }
    func save(_ json:String) throws {
        guard canSave else { throw VaultFailure.notReady }
        let bytes = try encode(Data(json.utf8),create:!FileManager.default.fileExists(atPath:file.path))
        try FileManager.default.createDirectory(at:file.deletingLastPathComponent(),withIntermediateDirectories:true, attributes:[.posixPermissions:0o700])
        try bytes.write(to:file, options:.atomic)
    }
    private var memoRoot:URL { file.appendingPathExtension("memos") }
    var hasMemoRecords:Bool {
        ["content-v2/records","records"].contains { FileManager.default.fileExists(atPath:memoRoot.appendingPathComponent($0).path) }
    }
    func memoStorage() throws -> MemoStorage {
        guard canSave else { throw VaultFailure.notReady }
        let existing = FileManager.default.fileExists(atPath:file.path) ||
                       FileManager.default.fileExists(atPath:memoRoot.path)
        return try MemoStorage(root:memoRoot,secret:key(create:!existing))
    }

    private var materialRoot:URL { file.appendingPathExtension("materials") }
    private var todoRoot:URL { file.appendingPathExtension("todo-materials") }
    // Prepare new/renamed directories before acknowledging a project save.
    // A failed vault write must not remove any material added outside the app.
    func saveLibrary(_ json:String, importing:Set<UUID>) throws {
        guard canSave else { throw VaultFailure.notReady }
        let previous = try read().map(ProjectFiles.projectNames) ?? [:]
        let names = try ProjectFiles.projectNames(json)
        var changes:[(URL?,URL)] = []
        do {
            for (key,name) in names where previous[key] != name {
                let dir = ProjectDirectory(root:materialRoot,key:key,name:name)
                _ = try dir.ensure(rename:true,busy:importing) { changes.append(($0,$1)) }
            }
            try save(json)
        } catch {
            for (before,after) in changes.reversed() {
                if let before { try? FileManager.default.moveItem(at:after,to:before) }
                else { rmdir(after.path) } // Only succeeds on an empty directory.
            }
            throw error
        }
    }

    func projectFiles(_ id:String) throws -> ProjectFiles {
        guard canSave, let json = try read() else { throw VaultFailure.notReady }
        return try ProjectFiles(library:json,project:id,root:materialRoot,todoRoot:todoRoot)
    }
    func materialTree(_ id:String) throws -> [String:ProjectFiles] {
        guard canSave, let json = try read() else { throw VaultFailure.notReady }
        return try ProjectFiles.tree(library:json,project:id,root:materialRoot,todoRoot:todoRoot)
    }
    func materialFiles(_ owner:String) throws -> ProjectFiles {
        guard owner.hasPrefix("todo:") else { return try projectFiles(owner) }
        guard canSave, let json = try read(), let id = UUID(uuidString:String(owner.dropFirst(5))),
              try ProjectFiles.todoIDs(in:json).contains(id) else { throw ProjectFiles.Failure.unavailable }
        return ProjectFiles(todo:id,root:todoRoot,projectRoot:materialRoot)
    }
    func removingTodoFiles(_ ids:[String],from next:String,importing:Set<UUID>) throws -> [ProjectFiles] {
        guard !ids.isEmpty else { return [] }
        guard canSave, let json = try read() else { throw VaultFailure.notReady }
        let removed = Set(ids.compactMap(UUID.init(uuidString:)))
        guard removed.count == ids.count, try removed.isSubset(of:ProjectFiles.todoIDs(in:json)),
              try removed.isDisjoint(with:ProjectFiles.todoIDs(in:next)) else { throw ProjectFiles.Failure.unavailable }
        guard removed.isDisjoint(with:importing) else { throw ProjectFiles.Failure.copying }
        return try removed.compactMap { id in
            let files = ProjectFiles(todo:id,root:todoRoot,projectRoot:materialRoot)
            guard FileManager.default.fileExists(atPath:files.folder.path) else { return nil }
            try files.directory.validate(files.folder)
            return files
        }
    }
    private var locationsFile:URL { file.appendingPathExtension("locations") }
    private let locationHeader = Data("Nook-mail-locations-v1".utf8)
    func readLocations() -> [UUID:URL] {
        guard canSave, let cached, let bytes = try? Data(contentsOf:locationsFile),
              let box = try? AES.GCM.SealedBox(combined:bytes),
              let data = try? AES.GCM.open(box,using:cached,authenticating:locationHeader) else { return [:] }
        return (try? JSONDecoder().decode([UUID:URL].self,from:data)) ?? [:]
    }
    func saveLocations(_ locations:[UUID:URL]) throws {
        guard canSave, let cached else { return }
        let data = try JSONEncoder().encode(locations)
        let sealed = try AES.GCM.seal(data,using:cached,authenticating:locationHeader)
        try sealed.combined!.write(to:locationsFile,options:.atomic)
    }
    func forget() {
        canSave = false
        cached = nil
    }
    #if TESTING
    func cleanup() {
        try? FileManager.default.removeItem(at:file)
        try? FileManager.default.removeItem(at:locationsFile)
        try? FileManager.default.removeItem(at:memoRoot)
        try? FileManager.default.removeItem(at:materialRoot)
        try? FileManager.default.removeItem(at:todoRoot)
        var result = errSecNotAvailable
        try? withKeys { proxy in proxy.removeTestKey(scope) { result = $0 } }
        if result != errSecSuccess && result != errSecItemNotFound {
            print("Test key cleanup failed",result)
            exit(1)
        }
    }
    func verify() throws {
        let old = SymmetricKey(size:.bits256)
        var add = legacyQuery
        add[kSecValueData] = old.withUnsafeBytes { Data($0) }
        precondition(SecItemAdd(add as CFDictionary,nil) == errSecSuccess)
        defer {
            SecItemDelete(legacyQuery as CFDictionary)
            try? FileManager.default.removeItem(at:backup)
        }
        let original = try AES.GCM.seal(Data("legacy".utf8),using:old).combined!
        try original.write(to:file,options:.atomic)
        let migrated = try read()
        let originalCopy = try Data(contentsOf:backup)
        precondition(migrated == "legacy" && originalCopy == original)
        forget()
        let reopened = try read()
        precondition(reopened == migrated)
        print("Verified v1 migration, encrypted backup and v2 reopen")
        try save("sample:test")
        let disk = try Data(contentsOf:file)
        forget()
        let reread = try read()
        precondition(reread == "sample:test" && disk.range(of:Data("sample:test".utf8)) == nil)
        var damaged = disk
        damaged[0] ^= 1
        try damaged.write(to:file)
        do { _ = try read(); preconditionFailure("bad data accepted") } catch VaultFailure.invalid {}
        do { try save("bad"); preconditionFailure("overwrite accepted") } catch VaultFailure.notReady {}
        try FileManager.default.removeItem(at:file)
    }
    #endif
}
