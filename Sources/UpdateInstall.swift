import AppKit
import CryptoKit
import Darwin
import Security

enum UpdateInstall {
    static let helperArgument = "--worknook-install-update"
    static let failureArgument = "--worknook-update-failed"
    private static let stagingPrefix = ".WorkNook-update-"

    enum Failure: LocalizedError {
        case location, download, archive, signature, version

        var errorDescription: String? {
            switch self {
            case .location: return "当前安装位置不可写入。请将 WorkNook 放到有写入权限的文件夹后重试。"
            case .download: return "下载未完成，请检查网络连接后重试。"
            case .archive: return "更新包不完整或无法解压，请重新检查更新。"
            case .signature: return "更新包的签名校验失败，已保留当前版本。"
            case .version: return "更新包版本不匹配，或不支持当前的 macOS。"
            }
        }
    }

    private final class Download: NSObject, URLSessionDownloadDelegate, Sendable {
        private let destination: URL
        private let size: Int64
        private let progress: @Sendable (Double) -> Void
        private let completion: AsyncThrowingStream<Void, Error>.Continuation

        init(destination: URL, size: Int64, progress: @escaping @Sendable (Double) -> Void,
             completion: AsyncThrowingStream<Void, Error>.Continuation) {
            self.destination = destination
            self.size = size
            self.progress = progress
            self.completion = completion
        }

        static func allows(_ url: URL?) -> Bool {
            guard let url, url.scheme == "https", let host = url.host, url.port == nil,
                  url.user == nil, url.password == nil else { return false }
            return ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"].contains(host)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(Self.allows(request.url) ? request : nil)
        }

        func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                        totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
            if totalBytesWritten > size { downloadTask.cancel() }
            else { progress(Double(totalBytesWritten) / Double(size)) }
        }

        func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
            do {
                guard let response = downloadTask.response as? HTTPURLResponse, response.statusCode == 200,
                      Self.allows(response.url) else { throw Failure.download }
                try FileManager.default.moveItem(at: location, to: destination)
                completion.yield(())
                completion.finish()
            } catch { completion.finish(throwing: error) }
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            if error != nil { completion.finish(throwing: Failure.download) }
            else { completion.finish() }
        }
    }

    struct Prepared {
        let directory: URL
        let version: WorkNookVersion

        func handOff() throws {
            let process = Process()
            process.executableURL = Bundle.main.executableURL
            process.arguments = [UpdateInstall.helperArgument, String(getpid()), directory.lastPathComponent, version.description]
            try process.run()
        }

        func discard() { try? FileManager.default.removeItem(at: directory) }
    }

    static func prepare(_ release: WorkNookRelease, installation: URL, progress: @escaping @Sendable (Double) -> Void,
                        verifying: @Sendable () async -> Void) async throws -> Prepared {
        let installation = installation.resolvingSymlinksInPath()
        let parent = installation.deletingLastPathComponent()
        let files = FileManager.default
        guard installation.pathExtension == "app", files.isWritableFile(atPath: parent.path),
              files.isWritableFile(atPath: installation.path) else { throw Failure.location }

        // Stage alongside the installed bundle so the two directories can be exchanged atomically.
        let directory = parent.appendingPathComponent(stagingPrefix + UUID().uuidString, isDirectory: true)
        do { try files.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700]) }
        catch { throw Failure.location }
        let prepared = Prepared(directory: directory, version: release.version)
        let archive = directory.appendingPathComponent("update.zip")
        do {
            try await download(release, to: archive, progress: progress)
            try Task.checkCancellation()
            await verifying()
            try await Task.detached(priority: .userInitiated) {
                try unpack(archive, release: release, into: directory)
                try validate(candidate(in: directory), version: release.version)
            }.value
            try files.removeItem(at: archive)
            try Task.checkCancellation()
            return prepared
        } catch {
            prepared.discard()
            throw error
        }
    }

    private static func download(_ release: WorkNookRelease, to destination: URL,
                                 progress: @escaping @Sendable (Double) -> Void) async throws {
        let (result, completion) = AsyncThrowingStream<Void, Error>.makeStream()
        let delegate = Download(destination: destination, size: release.size, progress: progress, completion: completion)
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 300
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let task = session.downloadTask(with: release.download)
        try await withTaskCancellationHandler {
            var iterator = result.makeAsyncIterator()
            task.resume()
            let ready: Void? = try await iterator.next()
            try Task.checkCancellation()
            guard ready != nil else { throw Failure.download }
        } onCancel: {
            task.cancel()
        }
    }

    static func unpack(_ archive: URL, release: WorkNookRelease, into directory: URL) throws {
        let attributes = try archive.resourceValues(forKeys: [.fileSizeKey])
        guard let size = attributes.fileSize, Int64(size) == release.size else { throw Failure.archive }
        let contents = try Data(contentsOf: archive, options: .mappedIfSafe)
        let digest = SHA256.hash(data: contents).map { String(format: "%02x", $0) }.joined()
        guard digest == release.sha256 else { throw Failure.archive }

        // bsdtar's default path and symlink checks stay enabled. Extract only the bundle.
        let tar = Process()
        tar.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
        tar.arguments = ["-x", "--no-mac-metadata", "--no-xattrs", "--no-acls", "--no-fflags",
                         "-f", archive.path, "-C", directory.path, "WorkNook.app"]
        tar.standardOutput = FileHandle.nullDevice
        tar.standardError = FileHandle.nullDevice
        try tar.run()
        tar.waitUntilExit()
        guard tar.terminationStatus == 0 else { throw Failure.archive }
    }

    static func candidate(in directory: URL) -> URL {
        directory.appendingPathComponent("WorkNook.app", isDirectory: true)
    }

    static func validate(_ application: URL, version: WorkNookVersion) throws {
        guard application.resolvingSymlinksInPath().path == application.path else { throw Failure.signature }
        try validateSignature(application, identifier: NookSigning.client)
        let keys = application.appendingPathComponent("Contents/XPCServices/NookKeys.xpc", isDirectory: true)
        try validateSignature(keys, identifier: NookSigning.service)
        let info = try Data(contentsOf: application.appendingPathComponent("Contents/Info.plist"))
        guard let plist = try PropertyListSerialization.propertyList(from: info, format: nil) as? [String: Any],
              plist["CFBundleIdentifier"] as? String == NookSigning.client,
              let number = plist["CFBundleShortVersionString"] as? String,
              WorkNookVersion(number) == version,
              let minimum = plist["LSMinimumSystemVersion"] as? String else { throw Failure.version }
        let os = ProcessInfo.processInfo.operatingSystemVersion
        let current = "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)"
        guard current.compare(minimum, options: .numeric) != .orderedAscending else { throw Failure.version }
    }

    private static func validateSignature(_ url: URL, identifier: String) throws {
        var requirement: SecRequirement?
        var code: SecStaticCode?
        let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate)
        guard SecRequirementCreateWithString(NookSigning.requirement(identifier) as CFString, [], &requirement) == errSecSuccess,
              SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code, let requirement,
              SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess else { throw Failure.signature }
    }

    static func runHelper(_ arguments: [String]) -> Never {
        let bundle = Bundle.main
        let installed = bundle.bundleURL.resolvingSymlinksInPath()
        guard arguments.count == 4, let parent = Int32(arguments[1]), parent > 1,
              [1, parent].contains(getppid()), arguments[2].hasPrefix(stagingPrefix),
              UUID(uuidString: String(arguments[2].dropFirst(stagingPrefix.count))) != nil,
              let version = WorkNookVersion(arguments[3]), bundle.bundleIdentifier == NookSigning.client,
              let current = bundle.infoDictionary?["CFBundleShortVersionString"] as? String,
              let current = WorkNookVersion(current), version > current else { exit(2) }
        let directory = installed.deletingLastPathComponent().appendingPathComponent(arguments[2], isDirectory: true)
        while getppid() == parent {
            Thread.sleep(forTimeInterval: 0.1)
        }
        Task { @MainActor in await replaceAndRelaunch(installed: installed, directory: directory, current: current, version: version) }
        dispatchMain()
    }

    @MainActor
    private static func replaceAndRelaunch(installed: URL, directory: URL, current: WorkNookVersion,
                                           version: WorkNookVersion) async -> Never {
        let replacement = candidate(in: directory)
        var exchanged = false
        var preserveBackup = false
        do {
            try validate(installed, version: current)
            try validate(replacement, version: version)
            try exchange(installed, replacement)
            exchanged = true
            try await launch(installed, updateFailed: false)
        } catch {
            do {
                if exchanged {
                    try exchange(installed, replacement)
                    exchanged = false
                }
                try await launch(installed, updateFailed: true)
            } catch {
                preserveBackup = exchanged
                let alert = NSAlert()
                alert.messageText = "无法重新打开 WorkNook"
                alert.informativeText = "可尝试从以下位置打开原版本：\n\(exchanged ? replacement.path : installed.path)"
                alert.addButton(withTitle: "好")
                NSApplication.shared.setActivationPolicy(.accessory)
                NSApp.activate()
                alert.runModal()
            }
        }
        if !preserveBackup { try? FileManager.default.removeItem(at: directory) }
        exit(0)
    }

    private static func exchange(_ installed: URL, _ replacement: URL) throws {
        guard renamex_np(installed.path, replacement.path, UInt32(RENAME_SWAP)) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
    }

    @MainActor
    private static func launch(_ application: URL, updateFailed: Bool) async throws {
        let config = NSWorkspace.OpenConfiguration()
        if updateFailed { config.arguments = [failureArgument] }
        _ = try await NSWorkspace.shared.openApplication(at: application, configuration: config)
    }
}
