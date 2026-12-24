import AppKit
import UniformTypeIdentifiers

private struct StaticExitFailure: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

// One exchange at a time. The Python backend stops the network service when its
// input pipe closes, including when the WorkNook process exits unexpectedly.
private final class StaticExitWorker: @unchecked Sendable {
    let process = Process()
    let input = Pipe()
    let output = Pipe()

    init(tool: URL, script: URL, cache: URL, state: URL, latencyReady: @escaping @Sendable () -> Void) throws {
        process.executableURL = tool
        process.arguments = ["-I", "-B", "-u", script.path, cache.path, state.path]
        process.environment = ["PATH":"/usr/bin:/bin:/usr/sbin:/sbin", "HOME":NSHomeDirectory(),
                               "LANG":"en_US.UTF-8", "SSL_CERT_FILE":"/etc/ssl/cert.pem",
                               "TMPDIR":FileManager.default.temporaryDirectory.path]
        process.standardInput = input
        process.standardOutput = output
        _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        do { try ExitNetworkService.launch(process, latencyReady: latencyReady) }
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
    var latencyReady: (() -> Void)?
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

    func perform(_ action: String, data: [String: Any], window: NSWindow, automaticServiceUpgrade: Bool = false) async throws -> Any {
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
            let message = await Task.detached { ExitNetworkService.install(automaticUpgrade: automaticServiceUpgrade) }.value
            if !message.isEmpty { throw StaticExitFailure(message) }
            return ["serviceInstalled":ExitNetworkService.installed, "serviceNeedsUpdate":ExitNetworkService.needsUpdate]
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
        let statusActions = ["status", "recoverSettings", "timezone", "chromeLanguage", "connect", "disconnect", "verify"]
        let latencyActions = ["latency", "startLatency", "startSelectionLatency"]
        guard (statusActions + latencyActions + ["prewarm", "subscription", "subscriptionUsage", "importVerge", "importCurrent", "csv", "validateExit", "validateBypass", "normalizeBypass", "cancelLatency", "latencyResult"]).contains(action),
              let script = Bundle.main.url(forResource:"bridge", withExtension:"py"),
              let tool = Bundle.main.resourceURL?.appendingPathComponent("python/bin/python3.12"),
              FileManager.default.isExecutableFile(atPath:tool.path) else {
            throw StaticExitFailure("静态出口组件不可用。")
        }
        guard action != "connect" && !latencyActions.contains(action) || core != nil else { throw StaticExitFailure("内置 Mihomo 不可用，请重新安装 WorkNook。") }
        var request = data.filter { ["url", "filename", "text", "subscriptionID", "relay", "exit", "chinaDirect", "bypass", "followTimezone", "enabled", "files", "system", "apps"].contains($0.key) }
        request["action"] = action
        if action == "connect" || action == "prewarm" { request["system"] = true }
        let current: StaticExitWorker
        if let worker, worker.process.isRunning {
            current = worker
        } else {
            #if TESTING
            let cache = stateDirectory.appendingPathComponent("cache", isDirectory:true)
            #else
            let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
                .appendingPathComponent(Bundle.main.bundleIdentifier ?? "local.nook.workspace", isDirectory: true)
                .appendingPathComponent("StaticExit", isDirectory: true)
            #endif
            current = try StaticExitWorker(tool: tool, script: script, cache: cache, state: stateDirectory) { [weak self] in
                Task { @MainActor in self?.latencyReady?() }
            }
            worker = current
        }
        let chrome = action == "chromeLanguage" ? try await quitChromeIfRunning() : nil
        if chrome != nil { request["restoreChromeSession"] = true }
        let result: Any
        do {
            var bytes = try JSONSerialization.data(withJSONObject: request)
            guard bytes.count < 64 * 1024 * 1024 else { throw StaticExitFailure("静态出口请求过大。") }
            bytes.append(0x0a)
            result = try await exchange(bytes, with: current)
        } catch {
            if let chrome, !(await reopenChrome(chrome)) {
                throw StaticExitFailure(error.localizedDescription + " 请手动重新打开 Chrome。")
            }
            throw error
        }
        let reopened = if let chrome { await reopenChrome(chrome) } else { false }
        guard statusActions.contains(action), var status = result as? [String: Any] else { return result }
        let installed = ExitNetworkService.installed
        status["serviceInstalled"] = installed
        status["serviceNeedsUpdate"] = ExitNetworkService.needsUpdate ||
            (installed && (status["coreStandbySupported"] as? Bool == false || status["coreStartReport"] as? Bool == false))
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
        configuration.createsNewApplicationInstance = true
        configuration.arguments = ["--restore-last-session"]
        do {
            _ = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
            return true
        } catch {
            return false
        }
    }

    func stop() {
        worker?.close()
    }

    private func hasBackup(_ name: String) -> Bool {
        FileManager.default.fileExists(atPath: stateDirectory.appendingPathComponent(name).path)
    }

    func recoverSettings(window: NSWindow) async {
        guard hasBackup("timezone.json") else { return }
        _ = try? await perform("recoverSettings", data: [:], window: window)
    }
}
