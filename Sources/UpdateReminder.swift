import AppKit

struct WorkNookVersion: Comparable, CustomStringConvertible {
    private let components: [Int]

    init?(_ value: String) {
        let version = value.hasPrefix("v") ? value.dropFirst() : value[...]
        let parts = version.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3,
              parts.allSatisfy({ $0.utf8.allSatisfy { (48...57).contains($0) } }) else { return nil }
        let numbers = parts.compactMap { Int($0) }
        guard numbers.count == 3 else { return nil }
        components = numbers
    }

    var description: String { components.map(String.init).joined(separator: ".") }

    static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.components.lexicographicallyPrecedes(rhs.components)
    }
}

struct WorkNookRelease {
    private static let endpoint = URL(string: "https://api.github.com/repos/Jiawang-Hu/WorkNook/releases")!
    private static let downloads = URL(string: "https://github.com/Jiawang-Hu/WorkNook/releases/download/")!
    let version: WorkNookVersion
    let download: URL
    let size: Int64
    let sha256: String

    enum Failure: LocalizedError {
        case missingPackage

        var errorDescription: String? { "正式版的更新包尚未就绪，请稍后再试。" }
    }

    private struct Metadata: Decodable {
        struct Asset: Decodable {
            let name: String
            let state: String
            let size: Int64
            let digest: String?

            var uploadedSHA256: String? {
                guard state == "uploaded", (1...(128 * 1024 * 1024)).contains(size),
                      let digest, digest.hasPrefix("sha256:") else { return nil }
                let sha256 = String(digest.dropFirst("sha256:".count)).lowercased()
                guard sha256.utf8.count == 64,
                      sha256.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
                    return nil
                }
                return sha256
            }
        }

        let tag_name: String
        let draft: Bool
        let prerelease: Bool
        let assets: [Asset]
    }

    static func newer(than installed: WorkNookVersion, using session: URLSession) async throws -> Self? {
        var latest: Self?
        var hasInvalidPackage = false
        var page = 1
        while true {
            let url = endpoint.appending(queryItems: [
                URLQueryItem(name: "per_page", value: "100"),
                URLQueryItem(name: "page", value: String(page))
            ])
            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
            request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
            request.setValue("WorkNook", forHTTPHeaderField: "User-Agent")
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == url else {
                throw URLError(.badServerResponse)
            }

            // Compare versions across pages because GitHub's listing need not be in version order.
            let releases = try JSONDecoder().decode([Metadata].self, from: data)
            for release in releases {
                guard !release.draft, !release.prerelease,
                      let version = WorkNookVersion(release.tag_name), version > installed,
                      latest.map({ version > $0.version }) ?? true else { continue }
                let name = "WorkNook-\(version)-macos-arm64.zip"
                guard let asset = release.assets.first(where: { $0.name == name }) else { continue }
                guard let sha256 = asset.uploadedSHA256 else {
                    hasInvalidPackage = true
                    continue
                }
                let download = downloads.appendingPathComponent(release.tag_name).appendingPathComponent(name)
                latest = Self(version: version, download: download, size: asset.size, sha256: sha256)
            }

            guard http.value(forHTTPHeaderField: "Link")?.contains("rel=\"next\"") == true else { break }
            page += 1
        }
        if let latest { return latest }
        if hasInvalidPackage { throw Failure.missingPackage }
        return nil
    }
}

@MainActor
final class UpdateReminder {
    weak var window: NSWindow?
    var canRestart: () -> Bool = { true }
    private let installed = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
        .flatMap(WorkNookVersion.init)
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 20
        return URLSession(configuration: config)
    }()

    private enum Notice {
        case available(WorkNookRelease, installed: WorkNookVersion)
        case upToDate(WorkNookVersion)
        case failed(String)
        case installationFailed(String)
        case networkServiceUpgradeFailed(String)
    }

    private let remindedKey = "lastRemindedUpdateVersion"
    private var reminded: WorkNookVersion? {
        UserDefaults.standard.string(forKey: remindedKey).flatMap(WorkNookVersion.init)
    }
    private var pending: Notice?
    private var manual = false
    private var task: Task<Void, Never>?
    private var installing: Task<Void, Never>?
    private var upgradeNetworkService: ((NSWindow) async throws -> Void)?
    private var timer: Timer?
    private var automatic = false

    func start(upgradeNetworkService: ((NSWindow) async throws -> Void)? = nil) {
        automatic = true
        if CommandLine.arguments.contains(UpdateInstall.failureArgument) {
            pending = .installationFailed("安装未能完成，已保留当前版本。请检查应用所在文件夹的权限后重试。")
        } else {
            self.upgradeNetworkService = upgradeNetworkService
        }
        check()
        showPending()
    }

    func stop() {
        automatic = false
        timer?.invalidate()
        task?.cancel()
        installing?.cancel()
    }

    func checkManually() async {
        guard installing == nil else { return }
        manual = true
        check()
        await task?.value
    }

    private func check() {
        guard task == nil else { return }
        guard let installed else {
            finish(.failed("无法识别当前版本。"))
            return
        }
        task = Task {
            let notice: Notice
            do {
                if let release = try await WorkNookRelease.newer(than: installed, using: session) {
                    notice = .available(release, installed: installed)
                } else {
                    notice = .upToDate(installed)
                }
            } catch let error as WorkNookRelease.Failure {
                notice = .failed(error.localizedDescription)
            } catch {
                notice = .failed("请检查网络连接，稍后重新检查更新。")
            }
            guard !Task.isCancelled else { return }
            task = nil
            finish(notice)
        }
    }

    private func finish(_ notice: Notice) {
        if automatic {
            timer?.invalidate()
            let interval: TimeInterval
            if case .failed = notice { interval = 3600 }
            else { interval = 24 * 3600 }
            let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.automatic else { return }
                    self.check()
                }
            }
            self.timer = timer
            RunLoop.main.add(timer, forMode: .common)
        }
        if manual {
            pending = notice
        } else if case .available(let release, _) = notice,
                  reminded.map({ release.version > $0 }) ?? true {
            pending = notice
        } else if case .upToDate = notice, case .available = pending {
            pending = nil
        }
        manual = false
        showPending()
    }

    func showPending() {
        guard installing == nil, let window, NSApp.isActive, window.isKeyWindow,
              window.attachedSheet == nil, NSApp.modalWindow == nil else { return }
        if let upgradeNetworkService {
            self.upgradeNetworkService = nil
            installing = Task {
                do {
                    try await upgradeNetworkService(window)
                } catch {
                    if !Task.isCancelled { pending = .networkServiceUpgradeFailed(error.localizedDescription) }
                }
                installing = nil
                showPending()
            }
            return
        }
        guard let pending else { return }
        self.pending = nil
        let alert = NSAlert()
        var update: WorkNookRelease?
        switch pending {
        case .available(let release, let installed):
            alert.messageText = "WorkNook \(release.version) 可更新"
            alert.informativeText = "当前版本为 \(installed)。更新完成后会自动重新启动 WorkNook。已安装的网络服务如需升级，新版启动时会请求管理员授权。"
            alert.addButton(withTitle: "立即更新")
            alert.addButton(withTitle: "稍后").keyEquivalent = "\u{1b}"
            update = release
            if reminded.map({ release.version > $0 }) ?? true {
                UserDefaults.standard.set(release.version.description, forKey: remindedKey)
            }
        case .upToDate(let installed):
            alert.messageText = "WorkNook 已是最新版本"
            alert.informativeText = "当前版本为 \(installed)。"
            alert.addButton(withTitle: "好")
        case .failed(let message):
            alert.messageText = "无法检查更新"
            alert.informativeText = message
            alert.addButton(withTitle: "好")
        case .installationFailed(let message):
            alert.messageText = "无法安装更新"
            alert.informativeText = message
            alert.addButton(withTitle: "好")
        case .networkServiceUpgradeFailed(let message):
            alert.messageText = "网络服务尚未更新"
            alert.informativeText = "\(message) 可继续使用 WorkNook，并在「静态出口」手动重试。如果服务仍是旧版，下次启动会再次请求授权。"
            alert.addButton(withTitle: "好")
        }
        alert.beginSheetModal(for: window) { [weak self] response in
            guard response == .alertFirstButtonReturn, let update else { return }
            DispatchQueue.main.async { [weak self] in self?.install(update, in: window) }
        }
    }

    private func install(_ release: WorkNookRelease, in window: NSWindow) {
        guard installing == nil else { return }
        let alert = NSAlert()
        alert.messageText = "正在更新 WorkNook"
        alert.informativeText = "更新到 \(release.version) 后将自动重新启动。"
        let cancel = alert.addButton(withTitle: "取消")
        cancel.keyEquivalent = "\u{1b}"
        let bar = NSProgressIndicator()
        bar.isIndeterminate = false
        bar.maxValue = 1
        let status = NSTextField(labelWithString: "正在下载… 0%")
        status.alignment = .left
        let accessory = NSStackView(views: [bar, status])
        accessory.orientation = .vertical
        accessory.alignment = .leading
        accessory.spacing = 8
        bar.widthAnchor.constraint(equalToConstant: 280).isActive = true
        accessory.setFrameSize(accessory.fittingSize)
        alert.accessoryView = accessory
        alert.beginSheetModal(for: window) { [weak self] response in
            if response == .alertFirstButtonReturn { self?.installing?.cancel() }
        }

        installing = Task {
            do {
                let prepared = try await UpdateInstall.prepare(release, installation: Bundle.main.bundleURL) { fraction in
                    Task { @MainActor in
                        guard !bar.isIndeterminate else { return }
                        bar.doubleValue = max(bar.doubleValue, fraction)
                        status.stringValue = "正在下载… \(Int(bar.doubleValue * 100))%"
                    }
                } verifying: {
                    await MainActor.run {
                        bar.isIndeterminate = true
                        bar.startAnimation(nil)
                        status.stringValue = "正在校验和解压更新包…"
                    }
                }
                do {
                    if !canRestart() { status.stringValue = "正在等待项目资料导入完成…" }
                    while !canRestart() { try await Task.sleep(for: .milliseconds(200)) }
                    try Task.checkCancellation()
                    cancel.isEnabled = false
                    status.stringValue = "正在安装并重新启动…"
                    try prepared.handOff()
                } catch {
                    prepared.discard()
                    throw error
                }
                // AppKit can defer termination while a sheet is still attached.
                window.endSheet(alert.window, returnCode: .OK)
                DispatchQueue.main.async { NSApp.terminate(nil) }
            } catch {
                if !Task.isCancelled { pending = .installationFailed(error.localizedDescription) }
                if alert.window.sheetParent === window { window.endSheet(alert.window) }
                installing = nil
                showPending()
            }
        }
    }
}
