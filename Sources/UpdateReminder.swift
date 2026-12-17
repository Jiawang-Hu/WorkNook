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
    private static let endpoint = URL(string: "https://api.github.com/repos/Jiawang-Hu/WorkNook/releases/latest")!
    private static let releases = URL(string: "https://github.com/Jiawang-Hu/WorkNook/releases/tag/")!
    let version: WorkNookVersion
    let page: URL

    private struct Metadata: Decodable {
        let tag_name: String
        let draft: Bool
        let prerelease: Bool
    }

    static func newer(than installed: WorkNookVersion, using session: URLSession) async throws -> Self? {
        var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("WorkNook", forHTTPHeaderField: "User-Agent")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == endpoint else {
            throw URLError(.badServerResponse)
        }
        let release = try JSONDecoder().decode(Metadata.self, from: data)
        guard !release.draft, !release.prerelease else { return nil }
        guard let version = WorkNookVersion(release.tag_name) else { throw URLError(.cannotParseResponse) }
        guard version > installed else { return nil }
        return Self(version: version, page: releases.appendingPathComponent(release.tag_name))
    }
}

@MainActor
final class UpdateReminder {
    weak var window: NSWindow?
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
        case failed
    }

    private let remindedKey = "lastRemindedUpdateVersion"
    private var reminded: WorkNookVersion? {
        UserDefaults.standard.string(forKey: remindedKey).flatMap(WorkNookVersion.init)
    }
    private var pending: Notice?
    private var manual = false
    private var task: Task<Void, Never>?
    private var timer: Timer?
    private var automatic = false

    func start() {
        automatic = true
        check()
    }

    func stop() {
        automatic = false
        timer?.invalidate()
        task?.cancel()
    }

    func checkManually() {
        manual = true
        check()
    }

    private func check() {
        guard task == nil else { return }
        guard let installed else {
            finish(.failed)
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
            } catch {
                notice = .failed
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
        guard let pending, let window, NSApp.isActive, window.isKeyWindow,
              window.attachedSheet == nil, NSApp.modalWindow == nil else { return }
        self.pending = nil
        let alert = NSAlert()
        var releasePage: URL?
        switch pending {
        case .available(let release, let installed):
            alert.messageText = "WorkNook \(release.version) 可更新"
            alert.informativeText = "当前版本为 \(installed)。可前往 GitHub 发布页查看更新说明并下载安装。"
            alert.addButton(withTitle: "前往下载")
            alert.addButton(withTitle: "稍后").keyEquivalent = "\u{1b}"
            releasePage = release.page
            if reminded.map({ release.version > $0 }) ?? true {
                UserDefaults.standard.set(release.version.description, forKey: remindedKey)
            }
        case .upToDate(let installed):
            alert.messageText = "WorkNook 已是最新版本"
            alert.informativeText = "当前版本为 \(installed)。"
            alert.addButton(withTitle: "好")
        case .failed:
            alert.messageText = "无法检查更新"
            alert.informativeText = "请检查网络连接，稍后从 WorkNook 菜单再次检查。"
            alert.addButton(withTitle: "好")
        }
        alert.beginSheetModal(for: window) { response in
            if response == .alertFirstButtonReturn, let releasePage { NSWorkspace.shared.open(releasePage) }
        }
    }
}
