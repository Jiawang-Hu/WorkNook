import Foundation
import UniformTypeIdentifiers

// The UI sends file IDs. Only the native host can read stored API keys and
// construct authenticated requests. Never follow a redirect with a credential.
private final class MemoNoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session:URLSession, task:URLSessionTask,
                    willPerformHTTPRedirection response:HTTPURLResponse,
                    newRequest request:URLRequest,
                    completionHandler:@escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

actor MemoCloud {
    private static let session:URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 90
        return URLSession(configuration:config,delegate:MemoNoRedirect(),delegateQueue:nil)
    }()
    private let jobs = "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs"
    private let chat = "https://api.siliconflow.cn/v1/chat/completions"
    private let glmChat = "https://open.bigmodel.cn/api/paas/v4/chat/completions"
    private let keyFile = "recognition-keys"
    private let imageModels = ["glm":"glm-4.6v-flash","siliconflow":"Qwen/Qwen3.5-4B","siliconflow35":"Qwen/Qwen3.5-35B-A3B"]
    private struct ServiceError:Error {
        let kind:String
        var code:Int? = nil
        var status:Int? = nil
    }
    private func credentials(_ store:MemoStorage) throws -> [String:String] {
        guard let data = try store.read(keyFile) else { return [:] }
        var keys = try JSONDecoder().decode([String:String].self,from:data)
        // Older builds allowed a separate 35B key. Keep the 4B key when both exist.
        keys["siliconflow"] = keys["siliconflow"] ?? keys["siliconflow35"]
        keys["siliconflow35"] = nil
        keys["imageModel"] = nil
        return keys
    }
    private func status(_ keys:[String:String]) -> [String:Any] {
        ["paddle":keys["paddle"] != nil,"siliconflow":keys["siliconflow"] != nil,
         "glm":keys["glm"] != nil && keys["glmEnabled"] == "1","storedGlm":keys["glm"] != nil]
    }
    private func validate(_ key:String) throws {
        guard !key.isEmpty,key.utf8.count<=4096,key.utf8.allSatisfy({ (33...126).contains($0) }) else {
            throw MemoFailure("请检查密钥格式。")
        }
    }

    func handle(_ op:String, _ data:[String:Any], in store:MemoStorage, index:MemoIndex) async throws -> Any {
        var keys = try credentials(store)
        if op == "status" { return status(keys) }
        if op == "save" {
            guard let edits = data["edits"] as? [String:String] else { throw VaultFailure.invalid }
            // A dormant key from an earlier version requires adding GLM again.
            if data["useStoredGlm"] as? Bool == true {
                guard keys["glm"] != nil else { throw VaultFailure.invalid }
                keys["glmEnabled"] = "1"
            }
            for (service,key) in edits {
                guard ["paddle","glm","siliconflow"].contains(service) else { throw VaultFailure.invalid }
                if key.isEmpty { keys[service] = nil }
                else { try validate(key); keys[service] = key }
                if service == "glm" { keys["glmEnabled"] = key.isEmpty ? nil : "1" }
            }
            try store.write(JSONEncoder().encode(keys),as:keyFile)
            if edits["siliconflow"] != nil { await index.resetPhotoQuery() }
            return status(keys)
        }
        do {
            if op=="photoBatch" || op=="photoQuery" {
                guard keys["siliconflow"] != nil else { throw ServiceError(kind:"missing") }
                do {
                    return try await index.photoVectors(op,model:data["model"] as? String ?? "",
                        query:data["query"] as? String ?? "",scope:data["scope"] as? [String],cloud:self,storage:store)
                } catch let failure as ServiceError { throw failure }
                  catch is URLError { throw ServiceError(kind:"network") }
                  catch { throw ServiceError(kind:"storage") }
            }
            guard let service = data["service"] as? String,
                  service == "paddle" || imageModels[service] != nil else { throw VaultFailure.invalid }
            let test = op == "test"
            if service == "siliconflow35" && (test || data["fallback"] as? Bool != true) {
                throw ServiceError(kind:"permission")
            }
            var upload:Data?
            var ext = "jpg"
            if test {
                guard let sample = data["sample"] as? String,sample.count<100000,
                      let png = Data(base64Encoded:sample), png.starts(with:[137,80,78,71]) else { throw VaultFailure.invalid }
                upload = png
                ext = "png"
            } else {
                guard op == "read",let file = data["file"] as? String,let id = UUID(uuidString:file) else {
                    throw VaultFailure.invalid
                }
                guard data["pdf"] as? Bool != true,await index.canRecognize(id) else { throw VaultFailure.invalid }
                if data["job"] == nil {
                    guard let image = MemoStorage.thumbnail(try store.image(id),limit:service=="paddle" ? 3000 : 1280) else {
                        throw VaultFailure.invalid
                    }
                    upload = try MemoStorage.encoded(image,type:.jpeg)
                }
                keys = try credentials(store)
                if service == "glm",keys["glmEnabled"] != "1" { throw ServiceError(kind:"permission") }
            }
            let key = (test ? data["key"] as? String : nil) ?? keys[service == "siliconflow35" ? "siliconflow" : service] ?? ""
            if key.isEmpty { throw ServiceError(kind:"missing") }
            try validate(key)
            if let model = imageModels[service],let upload {
                let image = "data:image/\(ext=="png" ? "png" : "jpeg");base64,"+upload.base64EncodedString()
                let parts:[[String:Any]] = [
                    ["type":"image_url","image_url":["url":image]],
                    ["type":"text","text":String((data["prompt"] as? String ?? "").prefix(1200))]
                ]
                var body:[String:Any] = ["model":model,
                                         "max_tokens":1024,"messages":[["role":"user","content":parts]]]
                if service == "glm" { body["thinking"] = ["type":"disabled"] }
                else { body["enable_thinking"] = false; body["temperature"] = 0.2 }
                let json = try await request(service == "glm" ? glmChat : chat,key:key,body:JSONSerialization.data(withJSONObject:body))
                guard let first = (json["choices"] as? [[String:Any]])?.first,
                      let message = first["message"] as? [String:Any],let reply = message["content"] as? String,
                      !reply.isEmpty else { throw ServiceError(kind:"format") }
                return ["content":reply]
            }
            guard service == "paddle" else { throw VaultFailure.invalid }
            return try await paddle(key:key,upload:upload,ext:ext,job:data["job"] as? String)
        } catch let failure as ServiceError {
            var response:[String:Any] = ["error":failure.kind]
            if let code = failure.code { response["code"] = code }
            if let status = failure.status { response["status"] = status }
            return response
        }
          catch is URLError { return ["error":"network"] }
          catch { return ["error":"file"] }
    }
    func documentPage(_ jpeg:Data?,job:String?,in store:MemoStorage) async -> [String:Any] {
        do {
            guard let key=try credentials(store)["paddle"] else { return ["error":"missing"] }
            try validate(key)
            let result=try await paddle(key:key,upload:jpeg,ext:"jpg",job:job)
            guard try credentials(store)["paddle"]==key else { return ["error":"auth"] }
            return result
        } catch let error as ServiceError { return ["error":error.kind] }
          catch { return ["error":"network"] }
    }

    private func paddle(key:String,upload:Data?,ext:String,job:String?) async throws -> [String:Any] {
        if let upload {
            let boundary = UUID().uuidString
            var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nPaddleOCR-VL-1.8\r\n".utf8)
            let type = ext=="png" ? "image/png" : "image/jpeg"
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"input.\(ext)\"\r\nContent-Type: \(type)\r\n\r\n".utf8))
            body.append(upload)
            body.append(Data("\r\n--\(boundary)--\r\n".utf8))
            let json = try await request(jobs,key:key,body:body,type:"multipart/form-data; boundary="+boundary)
            guard let info = json["data"] as? [String:Any],let job = info["jobId"] as? String,
                  Self.validJob(job) else { throw ServiceError(kind:"format") }
            return ["job":job]
        }
        guard let job, Self.validJob(job) else { throw VaultFailure.invalid }
        let json = try await request(jobs+"/"+job,key:key)
        guard let info = json["data"] as? [String:Any],let state = info["state"] as? String else {
            throw ServiceError(kind:"format")
        }
        if state == "pending" || state == "running" { return ["job":job] }
        guard state == "done",let results = info["resultUrl"] as? [String:Any],
              let address = results["jsonUrl"] as? String,let url = URL(string:address),
              Self.allowedResult(url) else { throw ServiceError(kind:"expired") }
        // A signed result URL is fetched separately, without the API token.
        let (bytes,status) = try await send(URLRequest(url:url),limit:32*1024*1024)
        if let error = Self.responseError(nil,status:status) { throw error }
        return ["text":try Self.pages(bytes)]
    }

    func embeddings(_ texts:[String],model:String,in store:MemoStorage) async throws -> [Data] {
        guard MemoPhotoDB.models.contains(model), (1...12).contains(texts.count),
              let key = try credentials(store)["siliconflow"] else { throw ServiceError(kind:"missing") }
        try validate(key)
        let body = try JSONSerialization.data(withJSONObject:["model":model,"input":texts])
        let json = try await request("https://api.siliconflow.cn/v1/embeddings",key:key,body:body,timeout:15)
        guard try credentials(store)["siliconflow"]==key else { throw ServiceError(kind:"missing") }
        guard json["model"] == nil || json["model"] as? String == model,
              let rows=json["data"] as? [[String:Any]],rows.count==texts.count else { throw ServiceError(kind:"format") }
        var result = [Data](repeating:Data(),count:texts.count)
        for row in rows {
            guard let i=row["index"] as? Int,result.indices.contains(i),result[i].isEmpty,
                  let values=row["embedding"] as? [NSNumber],values.count==MemoPhotoDB.dimension,
                  values.allSatisfy({ CFGetTypeID($0) != CFBooleanGetTypeID() && $0.floatValue.isFinite }),
                  values.contains(where:{ $0.floatValue != 0 }) else { throw ServiceError(kind:"format") }
            result[i] = values.map(\.floatValue).withUnsafeBytes { Data($0) }
        }
        return result
    }

    private static func validJob(_ id:String) -> Bool {
        id.range(of:"^[a-zA-Z0-9_-]{1,160}$",options:.regularExpression) != nil
    }
    static func allowedResult(_ url:URL) -> Bool {
        guard url.scheme=="https",let host = url.host?.lowercased(),url.user==nil,url.password==nil,
              url.port==nil || url.port==443 else { return false }
        return ["bcebos.com","baidubce.com","aistudio-app.com","paddleocr.com","baidu.com","bdstatic.com"].contains {
            host==$0 || host.hasSuffix("."+$0)
        }
    }
    static func pages(_ bytes:Data) throws -> String {
        var result = ""
        var sawPage = false
        for line in bytes.split(separator:10) {
            guard let obj = try JSONSerialization.jsonObject(with:Data(line)) as? [String:Any],
                  let info = obj["result"] as? [String:Any],
                  let pages = info["layoutParsingResults"] as? [[String:Any]] else { throw ServiceError(kind:"format") }
            for page in pages {
                guard let md = page["markdown"] as? [String:Any],let text = md["text"] as? String else {
                    throw ServiceError(kind:"format")
                }
                sawPage = true
                if !result.isEmpty { result+="\n" }
                result+=text
            }
            if result.utf8.count>1000000 { break }
        }
        // A real page can have no text. Missing pages are still a malformed response.
        guard sawPage else { throw ServiceError(kind:"format") }
        return String(result.prefix(250000))
    }
    private func request(_ address:String,key:String,body:Data?=nil,type:String="application/json",timeout:TimeInterval?=nil) async throws -> [String:Any] {
        guard let url = URL(string:address) else { throw VaultFailure.invalid }
        var request = URLRequest(url:url)
        if let timeout { request.timeoutInterval = timeout }
        request.setValue("Bearer "+key,forHTTPHeaderField:"Authorization")
        if let body {
            request.httpMethod = "POST"
            request.setValue(type,forHTTPHeaderField:"Content-Type")
            request.httpBody = body
        }
        let (bytes,status) = try await send(request,limit:1024*1024)
        let json = (try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any]
        if let error = Self.responseError(json,status:status) { throw error }
        guard let json else {
            throw ServiceError(kind:"format")
        }
        return json
    }

    // Keep only numeric diagnostics, since remote error messages may include request data.
    private static func responseError(_ json:[String:Any]?,status:Int) -> ServiceError? {
        let value = json?["code"] ?? (json?["error"] as? [String:Any])?["code"]
        let parsed = (value as? Int) ?? (value as? String).flatMap(Int.init)
        let code = parsed.flatMap { (1...999999).contains($0) ? $0 : nil }
        let kind:String
        switch code {
        case 401: kind = "auth"
        case 1305: kind = "busy"
        case 1113: kind = "billing"
        case 1302,12002: kind = "rateLimit"
        case 12001: kind = "quota"
        default:
            switch status {
            case 200...299:
                guard code != nil else { return nil }
                kind = "service"
            case 401: kind = "auth"
            case 403: kind = "permission"
            case 402: kind = "billing"
            case 429: kind = "restricted"
            case 404,410: kind = "expired"
            case 400,413,422: kind = "file"
            default: kind = "service"
            }
        }
        let httpStatus = (100...599).contains(status) ? status : nil
        return ServiceError(kind:kind,code:code,status:httpStatus)
    }
    #if TESTING
    private var mock:(@Sendable (URLRequest) throws -> (Data,Int))?
    func simulate(_ handler:@escaping @Sendable (URLRequest) throws -> (Data,Int)) { mock=handler }
    #endif

    private func send(_ request:URLRequest,limit:Int) async throws -> (Data,Int) {
        #if TESTING
        guard let mock else { throw ServiceError(kind:"network") }
        let (bytes,code) = try mock(request)
        #else
        let (bytes,response) = try await Self.session.data(for:request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        #endif
        guard bytes.count<=limit else { throw ServiceError(kind:"file") }
        return (bytes,code)
    }
}
