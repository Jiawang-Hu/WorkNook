import Foundation
import CryptoKit
import Vision
import UniformTypeIdentifiers

struct MemoFailure: LocalizedError {
    let message:String
    init(_ message:String) { self.message = message }
    var errorDescription:String? { message }
}

// Credentials retain their original authenticated storage. Plain memo data
// lives in a separate directory so legacy ciphertext is never guessed by content.
struct MemoStorage: Sendable {
    let root:URL
    let secret:SymmetricKey
    var content:URL { root.appendingPathComponent("content-v2",isDirectory:true) }
    private let credentialFile = "recognition-keys"
    private func context(_ name:String) -> Data { Data("WorkNook-memos-v1/\(name)".utf8) }

    func read(_ name:String) throws -> Data? {
        let url = (name == credentialFile ? root : content).appendingPathComponent(name)
        let bytes:Data
        do {
            let props = try url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
            guard props.isRegularFile == true,props.isSymbolicLink != true else { throw VaultFailure.invalid }
            bytes = try Data(contentsOf:url)
        }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
        return name == credentialFile ? try unseal(bytes,as:name) : bytes
    }
    func unseal(_ bytes:Data,as name:String) throws -> Data {
        guard let box = try? AES.GCM.SealedBox(combined:bytes),
              let plain = try? AES.GCM.open(box,using:secret,authenticating:context(name)) else {
            throw VaultFailure.invalid
        }
        return plain
    }

    func seal(_ data:Data,as name:String) throws -> Data {
        try AES.GCM.seal(data,using:secret,authenticating:context(name)).combined!
    }
    func write(_ data:Data,as name:String) throws {
        let directory = name == credentialFile ? root : content
        try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let bytes = name == credentialFile ? try seal(data,as:name) : data
        try bytes.write(to:directory.appendingPathComponent(name),options:.atomic)
    }

    // Stage the complete plaintext generation alongside the encrypted one.
    // A single directory rename commits it. Failure leaves every source intact.
    func migrate(_ cleanRecords:(Data) throws -> Data) throws {
        let fm = FileManager.default
        try fm.createDirectory(at:root,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        func blob(_ name:String) -> Bool {
            let id = name.hasPrefix("file-") ? String(name.dropFirst(5)) : name
            return UUID(uuidString:id)?.uuidString == id
        }
        func obsolete(_ name:String) -> Bool {
            name.hasPrefix("text-v1-file-") && blob(String(name.dropFirst(8)))
        }
        let pending = content.appendingPathComponent(".retire-v1")
        if !fm.fileExists(atPath:content.path) {
            let staging = root.appendingPathComponent(".convert-"+UUID().uuidString)
            try fm.createDirectory(at:staging,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
            defer { try? fm.removeItem(at:staging) }
            for name in try fm.contentsOfDirectory(atPath:root.path) where name == "records" || name == "destination" || blob(name) {
                let source = root.appendingPathComponent(name)
                let props = try source.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
                guard props.isRegularFile == true,props.isSymbolicLink != true else { throw VaultFailure.invalid }
                let plain = try unseal(Data(contentsOf:source),as:name)
                let data = name == "records" ? try cleanRecords(plain) : plain
                try data.write(to:staging.appendingPathComponent(name),options:.atomic)
            }
            try Data().write(to:staging.appendingPathComponent(".retire-v1"))
            try fm.moveItem(at:staging,to:content)
        }
        guard try content.resourceValues(forKeys:[.isSymbolicLinkKey]).isSymbolicLink != true else { throw VaultFailure.invalid }
        if fm.fileExists(atPath:pending.path) {
            for name in try fm.contentsOfDirectory(atPath:root.path) {
                let copied = (name == "records" || name == "destination" || blob(name)) &&
                    fm.fileExists(atPath:content.appendingPathComponent(name).path)
                guard copied || obsolete(name) else { continue }
                let source = root.appendingPathComponent(name)
                if try source.resourceValues(forKeys:[.isRegularFileKey]).isRegularFile == true {
                    try fm.removeItem(at:source)
                }
            }
            try fm.removeItem(at:pending)
        }
    }

    func index() throws -> String {
        guard let bytes = try read("records") else { return "" }
        guard let json = String(data:bytes,encoding:.utf8) else { throw VaultFailure.invalid }
        return json
    }

    func image(_ id:UUID) throws -> Data {
        guard let bytes = try read(id.uuidString) else { throw MemoFailure("图片文件缺失。") }
        return bytes
    }

    func importAttachment(_ base64:String) throws -> UUID {
        let limit = 40*1024*1024
        guard base64.utf8.count <= 4*((limit+2)/3),
              let bytes = Data(base64Encoded:base64),bytes.count <= limit else {
            throw MemoFailure("无法读取附件，单个文件不能超过 40 MB。")
        }
        let id = UUID()
        try write(bytes,as:"file-"+id.uuidString)
        return id
    }

    func attachment(_ id:UUID) throws -> Data {
        guard let bytes = try read("file-"+id.uuidString) else { throw MemoFailure("附件文件缺失。") }
        return bytes
    }

    func importImage(_ base64:String) throws -> String {
        guard let data = Data(base64Encoded:base64), data.count <= 40*1024*1024,
              let source = CGImageSourceCreateWithData(data as CFData,nil),
              let kind = CGImageSourceGetType(source) as String?,
              let type = UTType(kind),type.conforms(to:.image),type != .svg,
              let attributes = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [String:Any],
              let w = attributes[kCGImagePropertyPixelWidth as String] as? Double,
              let h = attributes[kCGImagePropertyPixelHeight as String] as? Double,
              w*h <= 100_000_000, w>0, h>0,
              let image = Self.thumbnail(data,limit:4096) else { throw MemoFailure("无法读取该图片，请换用较小的 PNG 或 JPEG 图片。") }
        let result:Data
        if type == .jpeg || type == .png { result = data }
        else { result = try Self.encoded(image,type:.png) }
        let id = UUID().uuidString
        try write(result,as:id)
        return id
    }

    static func thumbnail(_ data:Data,limit:Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData,nil) else { return nil }
        let options:[CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
                                     kCGImageSourceCreateThumbnailWithTransform:true,
                                     kCGImageSourceThumbnailMaxPixelSize:limit]
        return CGImageSourceCreateThumbnailAtIndex(source,0,options as CFDictionary)
    }

    static func encoded(_ image:CGImage,type:UTType) throws -> Data {
        let bytes = NSMutableData()
        guard let target = CGImageDestinationCreateWithData(bytes,type.identifier as CFString,1,nil) else { throw VaultFailure.invalid }
        CGImageDestinationAddImage(target,image,[kCGImageDestinationLossyCompressionQuality:0.92] as CFDictionary)
        guard CGImageDestinationFinalize(target) else { throw VaultFailure.invalid }
        return bytes as Data
    }

    func recognize(_ id:UUID) throws -> [[String:Any]] {
        guard let image = Self.thumbnail(try self.image(id),limit:2600) else { throw VaultFailure.invalid }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans","zh-Hant","en-US"]
        request.usesLanguageCorrection = true
        try VNImageRequestHandler(cgImage:image,options:[:]).perform([request])
        return (request.results ?? []).compactMap { observation in
            guard let match = observation.topCandidates(1).first else { return nil }
            let rect = observation.boundingBox
            return ["text":match.string,"rect":[rect.minX*100,(1-rect.maxY)*100,rect.width*100,rect.height*100]]
        }
    }
}

// Index I/O is ordered across page reloads, and independent of slow OCR jobs.
actor MemoIndex {
    private var photoDB:MemoPhotoDB?
    var fileDB:MemoFileDB?
    var indexedFiles=[String:String]()
    var retainedFiles=[String:String]()
    var indexingFiles=Set<String>()
    private var photos = [String:String]()
    private var lastQuery:(model:String,text:String,vector:Data)?
    private var files:[String:String] = [:]
    private var searchable = Set<String>()
    func canRecognize(_ id:UUID) -> Bool { searchable.contains(id.uuidString) }
    private var importedAttachments:[String:String] = [:]

    func load(_ storage:MemoStorage) throws -> String {
        try storage.migrate { try references(in:$0).content }
        let bytes = try storage.read("records")
        let (known,eligible,images,enabled,content) = try bytes.map { try references(in:$0) } ?? ([:],[],[:],[:],Data())
        // An existing content-v2 library may still carry retired file metadata.
        if let bytes,bytes != content { try storage.write(content,as:"records") }
        updateFiles(enabled,known:known,in:storage)
        files = known
        searchable = eligible
        updatePhotos(images,in:storage)
        return String(decoding:content,as:UTF8.self)
    }

    func trackAttachment(_ id:UUID,name:String) {
        importedAttachments["file-"+id.uuidString] = name
    }

    func attachmentName(_ id:UUID,includingImports:Bool = false) throws -> String {
        let key = "file-"+id.uuidString
        guard let name = files[key] ?? (includingImports ? importedAttachments[key] : nil)
        else { throw MemoFailure("附件已移除。") }
        let invalid = CharacterSet(charactersIn:"/:\\").union(.controlCharacters)
        let clean = name.components(separatedBy:invalid).joined(separator:"-")
            .trimmingCharacters(in:.whitespaces.union(CharacterSet(charactersIn:".")))
        let ext = (clean as NSString).pathExtension
        let suffix = ext.utf8.count <= 20 && !ext.isEmpty ? "."+ext : ""
        var stem = suffix.isEmpty ? clean : (clean as NSString).deletingPathExtension
        while stem.utf8.count > 200 { stem.removeLast() }
        return (stem.isEmpty ? "附件" : stem)+suffix
    }

    private func references(in data:Data) throws -> (files:[String:String],images:Set<String>,sources:[String:String],enabled:[String:String],content:Data) {
        guard var state = try JSONSerialization.jsonObject(with:data) as? [String:Any],
              state["version"] as? Int == 1, state["books"] is [Any] else { throw VaultFailure.invalid }
        var cleaned = false
        var result:[String:String] = [:]
        var eligible = Set<String>()
        var images = [String:String](),enabled=[String:String]()
        for key in ["notes","bin","drafts"] {
            guard var records = state[key] as? [[String:Any]] else { throw VaultFailure.invalid }
            for i in records.indices {
                guard var body = records[i]["body"] as? [Any] else { throw VaultFailure.invalid }
                for j in body.indices where !(body[j] is String) {
                    guard var item = body[j] as? [String:Any],let file = item["file"] as? String,
                          let id = UUID(uuidString:file) else { throw VaultFailure.invalid }
                    let isFile = item["kind"] as? String == "file"
                    // Retire manual search terms while retaining OCR and model tags on images.
                    let retired = isFile ? ["recognition","ocr","pending","localUnavailable","searchTags","indexBody"] : ["searchTags"]
                    if retired.contains(where:{ item[$0] != nil }) {
                        for field in retired { item.removeValue(forKey:field) }
                        body[j] = item
                        cleaned = true
                    }
                    let blob = (isFile ? "file-" : "")+id.uuidString
                    let name = isFile ? item["name"] as? String : ""
                    guard let name else { throw VaultFailure.invalid }
                    // A draft or trash entry cannot override the type of a committed file.
                    if result[blob] == nil { result[blob] = name }
                    if key == "notes" && isFile && (MemoFileLocation.isText(name) ||
                        ["pdf","docx","pptx","xlsx"].contains((name as NSString).pathExtension.lowercased())) {
                        enabled[id.uuidString]=name
                    }
                    if key == "notes" && !isFile {
                        eligible.insert(blob)
                        if let text = MemoPhotoDB.source(item) { images[blob] = text }
                    }
                }
                if cleaned { records[i]["body"] = body }
            }
            if cleaned { state[key] = records }
        }
        return (result,eligible,images,enabled,cleaned ? try JSONSerialization.data(withJSONObject:state) : data)
    }

    func save(_ json:String,discarded:[String],to storage:MemoStorage) throws {
        let bytes = Data(json.utf8)
        let (current,eligible,images,enabled,clean) = try references(in:bytes)
        try storage.write(clean,as:"records")
        updatePhotos(images,in:storage)
        updateFiles(enabled,known:current,in:storage)
        // Never unlink an attachment until the new index is safely on disk.
        // Trash and drafts count as live references.
        var removed = Set(files.keys)
        for name in discarded {
            let prefix = name.hasPrefix("file-") ? "file-" : ""
            if let id = UUID(uuidString:String(name.dropFirst(prefix.count))) {
                removed.insert(prefix+id.uuidString)
            }
        }
        for name in removed where current[name] == nil {
            try? FileManager.default.removeItem(at:storage.content.appendingPathComponent(name))
        }
        importedAttachments = importedAttachments.filter { current[$0.key] == nil && !removed.contains($0.key) }
        searchable = eligible
        files = current
    }
}

extension MemoIndex {
    private func updatePhotos(_ next:[String:String],in storage:MemoStorage) {
        let prior = photos
        photos = next
        do {
            if let photoDB {
                try photoDB.retire(prior.keys.filter { prior[$0] != next[$0] })
            } else if FileManager.default.fileExists(atPath:storage.root.appendingPathComponent(MemoPhotoDB.filename).path) {
                photoDB = try MemoPhotoDB(storage:storage,photos:next)
            }
        } catch { photoDB = nil } // A rebuildable index cannot block saving notes.
    }
    func resetPhotoQuery() { lastQuery = nil }
    func photoVectors(_ op:String,model:String,query:String,scope:[String]?,cloud:MemoCloud,storage:MemoStorage) async throws -> [String:Any] {
        guard MemoPhotoDB.models.contains(model) else { throw VaultFailure.invalid }
        if photos.isEmpty { return ["more":false,"count":0,"hits":[]] }
        if photoDB == nil { photoDB = try MemoPhotoDB(storage:storage,photos:photos) }
        guard let db=photoDB else { throw VaultFailure.invalid }
        let ready = db.ready[model] ?? []
        if op=="photoQuery" {
            guard !query.isEmpty,query.utf16.count<=160 else { throw VaultFailure.invalid }
            if ready.isEmpty { return ["hits":[]] }
            if lastQuery?.model != model || lastQuery?.text != query {
                let values = try await cloud.embeddings([query],model:model,in:storage)
                lastQuery = (model,query,values[0])
            }
            guard let cached=lastQuery,photoDB === db else { throw VaultFailure.invalid }
            return ["hits":try db.search(cached.vector,model:model,scope:scope)]
        }
        // Never accept text or file references for indexing from the renderer.
        let batch = Array(photos.lazy.filter { !ready.contains($0.key) }.prefix(12))
        if !batch.isEmpty {
            let values = try await cloud.embeddings(batch.map(\.value),model:model,in:storage)
            guard photoDB === db else { throw VaultFailure.invalid }
            // A delete, edit or restore can race a network request.
            let rows = zip(batch,values).compactMap { entry,data in
                photos[entry.key]==entry.value ? (entry.key,entry.value,data) : nil
            }
            do { try db.put(rows,model:model) }
            catch { photoDB=nil; throw error }
        }
        let count = db.ready[model]?.count ?? 0
        return ["count":count,"more":count<photos.count]
    }
}
