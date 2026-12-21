import AppKit
import UniformTypeIdentifiers

private struct StaticExitFailure: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

// One exchange at a time. The Go process exits and stops Mihomo when its
// input pipe closes, including when the WorkNook process exits unexpectedly.
private final class StaticExitWorker: @unchecked Sendable {
    let process = Process()
    let input = Pipe()
    let output = Pipe()

    init(tool: URL, core: String?, cache: URL, state: URL) throws {
        process.executableURL = tool
        process.arguments = ["-cache", cache.path, "-state", state.path] + (core.map { ["-core", $0] } ?? [])
        process.standardInput = input
        process.standardOutput = output
        _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        do { try ExitNetworkService.launch(process) }
        catch { throw StaticExitFailure("无法启动静态出口组件。") }
    }

    func exchange(_ request: Data) throws -> Data {
        let failure = StaticExitFailure("静态出口组件已停止，请重试。")
        do { try input.fileHandleForWriting.write(contentsOf: request) }
        catch { throw failure }
        var response = Data()
        while response.count <= 64 * 1024 * 1024 {
            let chunk = output.fileHandleForReading.availableData
            guard !chunk.isEmpty else { throw failure }
            if let newline = chunk.firstIndex(of: 0x0a) {
                response.append(contentsOf: chunk[..<newline])
                return response
            }
            response.append(chunk)
        }
        throw failure
    }

    func close() { try? input.fileHandleForWriting.close() }
    deinit { close() }
}

@MainActor
final class StaticExitBridge {
    private var worker: StaticExitWorker?
    private var working = false
    private var waiters = [CheckedContinuation<Void, Never>]()
    private let stateDirectory: URL = {
        #if TESTING
        let scope = (profileRun ?? UUID()).uuidString
        return FileManager.default.temporaryDirectory.appendingPathComponent("local.nook.test." + scope + ".static-exit", isDirectory: true)
        #else
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Nook/StaticExit", isDirectory: true)
        #endif
    }()
    private var core: String? {
        guard let resource = Bundle.main.url(forResource: "mihomo", withExtension: nil),
              FileManager.default.isExecutableFile(atPath: resource.path) else { return nil }
        return resource.path
    }

    func perform(_ action: String, data: [String: Any], window: NSWindow) async throws -> Any {
        // Background preflight and UI actions share a single request/reply pipe.
        if working {
            await withCheckedContinuation { waiters.append($0) }
        } else {
            working = true
        }
        defer {
            if waiters.isEmpty { working = false }
            else { waiters.removeFirst().resume() }
        }
        try Task.checkCancellation()
        if action == "installNetworkService" {
            let message = await Task.detached { ExitNetworkService.install() }.value
            if !message.isEmpty { throw StaticExitFailure(message) }
            return ["serviceInstalled":true, "serviceNeedsUpdate":false]
        }
        if action == "chooseBypassApplication" {
            let picker = NSOpenPanel()
            picker.title = "选择直连的应用"
            picker.message = "选择在系统级 TUN 模式下始终直连的应用。"
            picker.directoryURL = URL(fileURLWithPath: "/Applications", isDirectory: true)
            picker.allowedContentTypes = [.applicationBundle]
            picker.canChooseFiles = true
            picker.canChooseDirectories = false
            picker.allowsMultipleSelection = true
            picker.treatsFilePackagesAsDirectories = false
            guard await picker.beginSheetModal(for:window) == .OK else { return [String:String]() }
            let urls = picker.urls.map { $0.resolvingSymlinksInPath() }
            return ["paths":urls.filter { $0.pathExtension.lowercased() == "app" }.map(\.path)]
        }
        if action == "status", worker == nil, !hasBackup("chrome-language.json"), !hasBackup("timezone.json") {
            return ["serviceInstalled":ExitNetworkService.installed, "serviceNeedsUpdate":ExitNetworkService.needsUpdate, "state": "disconnected", "coreReady": core != nil, "chromeLanguage": "off"] as [String: Any]
        }
        if action == "disconnect", worker == nil, !hasBackup("timezone.json"), !hasBackup("chrome-language.json") {
            return ["serviceInstalled":ExitNetworkService.installed, "serviceNeedsUpdate":ExitNetworkService.needsUpdate, "state": "disconnected", "coreReady": core != nil] as [String: Any]
        }
        let statusActions = ["status", "recoverSettings", "timezone", "chromeLanguage", "connect", "disconnect", "verify"]
        guard (statusActions + ["prewarm", "subscription", "subscriptionUsage", "importVerge", "csv", "validateExit", "validateBypass", "normalizeBypass", "latency", "startLatency", "cancelLatency", "latencyResult"]).contains(action),
              let tool = Bundle.main.url(forAuxiliaryExecutable: "WorkNookStaticExit") else {
            throw StaticExitFailure("静态出口组件不可用。")
        }
        guard !["connect", "latency", "startLatency"].contains(action) || core != nil else { throw StaticExitFailure("内置 Mihomo 不可用，请重新安装 WorkNook。") }
        var request = data.filter { ["url", "filename", "text", "subscriptionID", "relay", "exit", "chinaDirect", "bypass", "followTimezone", "enabled", "files", "system", "apps"].contains($0.key) }
        request["action"] = action
        if action == "connect" || action == "prewarm" { request["system"] = true }
        var bytes = try JSONSerialization.data(withJSONObject: request)
        guard bytes.count < 64 * 1024 * 1024 else { throw StaticExitFailure("静态出口请求过大。") }
        bytes.append(0x0a)
        let current: StaticExitWorker
        if let worker, worker.process.isRunning {
            current = worker
        } else {
            let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
                .appendingPathComponent(Bundle.main.bundleIdentifier ?? "local.nook.workspace", isDirectory: true)
                .appendingPathComponent("StaticExit", isDirectory: true)
            current = try StaticExitWorker(tool: tool, core: core, cache: cache, state: stateDirectory)
            worker = current
        }
        let chrome = action == "chromeLanguage" ? try await quitChromeIfRunning() : nil
        let result: Any
        do {
            result = try await exchange(bytes, with: current)
        } catch {
            if let chrome, !(await reopenChrome(chrome)) {
                throw StaticExitFailure(error.localizedDescription + " 请手动重新打开 Chrome。")
            }
            throw error
        }
        let reopened = if let chrome { await reopenChrome(chrome) } else { false }
        guard statusActions.contains(action), var status = result as? [String: Any] else { return result }
        status["serviceInstalled"] = ExitNetworkService.installed
        status["serviceNeedsUpdate"] = ExitNetworkService.needsUpdate
        if chrome != nil { status["chromeReopened"] = reopened }
        status.removeValue(forKey: "proxy")
        if action == "connect" {
            guard status["system"] as? Bool == true, status["dns"] as? Bool == true,
                  status["state"] as? String == "connected" else {
                current.close()
                worker = nil
                throw StaticExitFailure("系统出口和 DNS 接管尚未通过校验。")
            }
        }
        status["coreReady"] = core != nil
        return status
    }

    private func exchange(_ payload: Data, with current: StaticExitWorker) async throws -> Any {
        let response: Data
        do { response = try await Task.detached(priority: .userInitiated) { try current.exchange(payload) }.value }
        catch {
            current.close()
            worker = nil
            throw error
        }
        guard let reply = try JSONSerialization.jsonObject(with: response) as? [String: Any] else {
            throw StaticExitFailure("静态出口组件返回了无效结果。")
        }
        if let error = reply["error"] as? String { throw StaticExitFailure(error) }
        guard let result = reply["result"] else { throw StaticExitFailure("静态出口组件没有返回结果。") }
        return result
    }

    private func quitChromeIfRunning() async throws -> URL? {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome")
            .filter { !$0.isTerminated }
        guard let app = apps.first else { return nil }
        guard apps.count == 1, let url = app.bundleURL else {
            throw StaticExitFailure("无法确定要重启的 Chrome 实例，请退出 Chrome 后重试。")
        }
        guard app.terminate() else { throw StaticExitFailure("Chrome 拒绝退出，请检查浏览器提示。") }
        let deadline = ContinuousClock.now + .seconds(20)
        while !app.isTerminated {
            guard ContinuousClock.now < deadline else {
                throw StaticExitFailure("Chrome 尚未退出，请处理浏览器中的提示后重试。")
            }
            try await Task.sleep(for: .milliseconds(150))
        }
        return url
    }

    private func reopenChrome(_ url: URL) async -> Bool {
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.arguments = ["--restore-last-session"]
        do {
            _ = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
            return true
        } catch {
            return false
        }
    }

    func stop() {
        if !working { worker?.close() }
    }

    private func hasBackup(_ name: String) -> Bool {
        FileManager.default.fileExists(atPath: stateDirectory.appendingPathComponent(name).path)
    }

    func recoverSettings(window: NSWindow) async {
        guard hasBackup("timezone.json") else { return }
        _ = try? await perform("recoverSettings", data: [:], window: window)
    }
}
