import Foundation

final class NodeDelayBatch: @unchecked Sendable {
    let id = UUID().uuidString
    let progress: Progress
    private let lock = NSLock()
    private var completed: [[String: Any]] = []
    private var results: [[String: Any]]?

    init(count: Int) {
        progress = Progress(totalUnitCount: Int64(count))
    }

    func record(_ rows: [[String: Any]]) {
        guard !rows.isEmpty else { return }
        lock.lock()
        defer { lock.unlock() }
        completed.append(contentsOf: rows)
    }

    func finish(_ rows: [[String: Any]]) {
        lock.lock()
        defer { lock.unlock() }
        results = rows
        completed.removeAll()
    }

    func snapshot() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        return ["pending": results == nil, "results": results ?? completed]
    }
}

// All requests stay on the service's private Unix socket. Each batch owns its
// handles, so stopping it cannot close a control request or the next batch.
final class CoreController {
    private static let initialized = curl_global_init(Int(CURL_GLOBAL_DEFAULT)) == CURLE_OK
    private let socket: String
    private let headers: UnsafeMutablePointer<curl_slist>

    init?(socket: String, secret: String) {
        guard Self.initialized, !secret.isEmpty,
              let auth = curl_slist_append(nil, "Authorization: Bearer " + secret) else { return nil }
        guard let headers = curl_slist_append(auth, "Content-Type: application/json") else {
            curl_slist_free_all(auth)
            return nil
        }
        self.socket = socket
        self.headers = headers
    }

    deinit { curl_slist_free_all(headers) }

    private final class Response {
        let limit: Int
        var data = Data()
        init(limit: Int) { self.limit = limit }
    }

    private func handle(_ path: String, _ response: Response, timeout: Int, method: String = "GET",
                        body: String? = nil) -> UnsafeMutableRawPointer? {
        controllerHandle(socket, "http://localhost" + path, headers, method, body, timeout, {
            bytes, size, count, context in
            guard let bytes, let context, size == 1 else { return 0 }
            let response = Unmanaged<Response>.fromOpaque(context).takeUnretainedValue()
            guard count <= response.limit - response.data.count else { return 0 }
            response.data.append(UnsafeRawPointer(bytes).assumingMemoryBound(to: UInt8.self), count: count)
            return count
        }, Unmanaged.passUnretained(response).toOpaque())
    }

    func request(_ path: String, method: String = "GET", body: String? = nil, timeout: TimeInterval) throws -> Data {
        // libcurl borrows the header list until its last easy handle closes.
        defer { withExtendedLifetime(self) {} }
        let response = Response(limit: 64 << 20)
        let failure = NetworkFailure.message("内核控制请求失败。")
        guard let easy = handle(path, response, timeout: Int(timeout * 1000), method: method, body: body) else { throw failure }
        defer { curl_easy_cleanup(easy) }
        guard curl_easy_perform(easy) == CURLE_OK, (200...299).contains(controllerHTTPStatus(easy)) else { throw failure }
        return response.data
    }

    func selectRelay(_ name: String) throws {
        let group = "静态IP机场中转".addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)!
        let payload = String(decoding: try JSONEncoder().encode(["name": name]), as: UTF8.self)
        _ = try request("/proxies/" + group, method: "PUT", body: payload, timeout: 2)
    }

    func delays(_ names: [String], batch: NodeDelayBatch) -> [[String: Any]] {
        defer { withExtendedLifetime(self) {} }
        var rows: [[String: Any]] = names.map { ["name": $0, "status": "error"] }
        guard let multi = curl_multi_init() else { return rows }
        var active: [UnsafeMutableRawPointer: (Int, Response)] = [:]
        defer {
            for easy in active.keys {
                curl_multi_remove_handle(multi, easy)
                curl_easy_cleanup(easy)
            }
            curl_multi_cleanup(multi)
        }
        // Only create a handle once a slot is free. Queued nodes keep their
        // entire five-second measurement window, even after a wave of timeouts.
        var next = 0
        while !batch.progress.isCancelled {
            while next < names.count && active.count < nodeDelayConcurrency && !batch.progress.isCancelled {
                let index = next
                next += 1
                let response = Response(limit: 65536)
                guard let easy = handle(nodeDelayPath(names[index]), response, timeout: nodeDelayTimeoutMilliseconds + 300) else { continue }
                guard curl_multi_add_handle(multi, easy) == CURLM_OK else { curl_easy_cleanup(easy); continue }
                active[easy] = (index, response)
            }
            guard !active.isEmpty, !batch.progress.isCancelled else { break }
            var running: Int32 = 0
            guard curl_multi_perform(multi, &running) == CURLM_OK else { break }
            var code: Int32 = 0
            var completed: [[String: Any]] = []
            while let easy = controllerCompleted(multi, &code) {
                if let (index, response) = active.removeValue(forKey: easy) {
                    let row = nodeDelayResult(name: names[index], data: response.data,
                                              httpStatus: controllerHTTPStatus(easy), exitCode: code)
                    rows[index] = row
                    completed.append(row)
                }
                curl_multi_remove_handle(multi, easy)
                curl_easy_cleanup(easy)
            }
            batch.record(completed)
            if next < names.count && active.count < nodeDelayConcurrency { continue }
            if active.isEmpty || curl_multi_poll(multi, nil, 0, 25, nil) != CURLM_OK { break }
        }
        return rows
    }
}
