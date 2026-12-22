import Foundation
import Darwin

enum ExitNetworkService {
    typealias Service = NetworkInstallation

    private static var installedVersion: String? {
        var info = stat()
        guard lstat(Service.plist,&info) == 0, info.st_uid == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_mode & 0o022 == 0, let data = try? Data(contentsOf:URL(fileURLWithPath:Service.plist)),
              let plist = try? PropertyListSerialization.propertyList(from:data,format:nil) as? [String:Any],
              let arguments = plist["ProgramArguments"] as? [String], arguments.count == 4,
              Array(arguments.prefix(3)) == [Service.helper,"serve",String(getuid())],
              FileManager.default.isExecutableFile(atPath:Service.helper)
        else { return nil }
        return arguments[3]
    }

    static var installed: Bool { installedVersion == Service.version }
    static var needsUpdate: Bool { installedVersion.map { $0 != Service.version } ?? false }

    static func needsAutomaticUpgrade(from installed: String?, to bundled: String) -> Bool {
        guard let installed, let previous = Int(installed), let target = Int(bundled) else { return false }
        return previous > 0 && previous < target
    }

    static var shouldUpgradeAfterLaunch: Bool {
        #if TESTING
        false
        #else
        needsAutomaticUpgrade(from: installedVersion, to: Service.version)
        #endif
    }

    static func install(automaticUpgrade: Bool = false) -> String {
        #if TESTING
        return "测试版本不会安装系统网络服务。"
        #else
        guard !automaticUpgrade || shouldUpgradeAfterLaunch else { return "" }
        // An earlier compatible helper can still connect. Permit an explicit
        // update from Settings only when that helper is confirmed idle.
        if installed {
            let live = request(["op":"status"])
            guard live["ok"] as? Bool == true, live["state_known"] as? Bool == true,
                  live["running"] as? Bool == false else { return "请先断开连接，再更新网络服务。" }
            if live["core_standby"] as? Bool == true && live["core_start_report"] as? Bool == true { return "" }
        }
        guard let helper = Bundle.main.url(forAuxiliaryExecutable:"WorkNookNetwork") else { return "请重新安装完整的 WorkNook。" }
        let task = Process()
        task.executableURL = URL(fileURLWithPath:"/usr/bin/osascript")
        // Stage and verify the installer after authorization, before executing
        // anything from the writable app bundle with administrator rights.
        let script = """
        set -eu
        umask 077
        stage=$(/usr/bin/mktemp -d /private/var/tmp/worknook-install.XXXXXXXX)
        trap '/bin/rm -rf "$stage"' EXIT
        /usr/bin/install -m 700 "$1/WorkNookNetwork" "$stage/WorkNookNetwork"
        /usr/bin/codesign --verify --strict -R="$2" "$stage/WorkNookNetwork"
        "$stage/WorkNookNetwork" install "$3" "$1"
        """
        let prompt = automaticUpgrade
            ? "WorkNook 已更新。请授权将已安装的网络服务升级到新版，以继续使用静态出口。"
            : "WorkNook 需要安装网络服务，用于系统级连接和时区切换。安装后可重复使用。"
        task.arguments = ["-e","on run argv",
                          "-e",#"set cmd to "/bin/sh -c " & quoted form of item 1 of argv & " worknook " & quoted form of item 2 of argv & " " & quoted form of item 3 of argv & " " & quoted form of item 4 of argv"#,
                          "-e",#"do shell script cmd with prompt (item 5 of argv) with administrator privileges"#,
                          "-e","end run",script,helper.deletingLastPathComponent().path,NookSigning.requirement(Service.label),String(getuid()),prompt]
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        do { try task.run(); task.waitUntilExit() } catch { return "无法请求安装网络服务。" }
        guard task.terminationStatus == 0, installed else { return "网络服务安装已取消或失败，未启动系统连接。" }
        let status = request(["op":"status"])
        return status["ok"] as? Bool == true ? "" : (status["error"] as? String ?? "网络服务无法启动。")
        #endif
    }

    private final class Reply: @unchecked Sendable {
        private let lock = NSLock()
        private let ready = DispatchSemaphore(value:0)
        private var value: [String:Any]?

        func finish(_ result:[String:Any]) {
            lock.lock()
            defer { lock.unlock() }
            if value == nil { value = result; ready.signal() }
        }

        func wait() -> [String:Any] {
            guard ready.wait(timeout:.now() + 105) == .success else {
                return ["ok":false, "error":"网络服务响应超时。"]
            }
            lock.lock()
            defer { lock.unlock() }
            return value ?? ["ok":false, "error":"网络服务未响应。"]
        }
    }

    private static func request(_ payload:[String:Any]) -> [String:Any] {
        let operation = payload["op"] as? String
        #if TESTING
        let version: String? = nil
        #else
        let version = installedVersion
        #endif
        let legacy = ["1", "2"].contains(version ?? "") && operation == "restore_legacy_timezone"
        guard version == Service.version || legacy else {
            if operation == "status" {
                return ["ok":true, "running":false, "tun":false, "state_known":true]
            }
            return ["ok":false, "error":version == nil ? "请先在「设置」的「静态出口设置」中安装网络服务。" : "请先更新网络服务。"]
        }
        let connection = NSXPCConnection(machServiceName:Service.label, options:.privileged)
        connection.setCodeSigningRequirement(NookSigning.requirement(Service.label))
        connection.remoteObjectInterface = legacy ? NSXPCInterface(with:WorkNookNetworkProtocol.self)
                                                    : NSXPCInterface(with:StaticExitNetworkProtocol.self)
        let reply = Reply()
        let unavailable: [String:Any] = ["ok":false, "error":"无法联系 WorkNook 网络服务，请重新打开 WorkNook 后重试。"]
        connection.invalidationHandler = { reply.finish(unavailable) }
        connection.interruptionHandler = { reply.finish(unavailable) }
        connection.resume()
        defer { connection.invalidate() }
        let proxy = connection.remoteObjectProxyWithErrorHandler { _ in reply.finish(unavailable) }
        if legacy, let service = proxy as? WorkNookNetworkProtocol, let zone = payload["timezone"] as? String {
            service.perform(jsonData(["operation":"timezone","zone":zone])) { message in
                reply.finish(["ok":message.isEmpty,"error":message])
            }
        } else if let service = proxy as? StaticExitNetworkProtocol {
            service.request(jsonData(payload)) { data in
                reply.finish((try? JSONSerialization.jsonObject(with:data) as? [String:Any]) ?? unavailable)
            }
        } else { return unavailable }
        return reply.wait()
    }

    // Only the bundled worker inherits this socket. Keep slow node probes off
    // the command path so a stop or rollback can preempt them.
    static func launch(_ process:Process, latencyReady: @escaping @Sendable () -> Void = {}) throws {
        var fds = [Int32](repeating:-1,count:2)
        guard socketpair(AF_UNIX,SOCK_STREAM,0,&fds) == 0 else { throw POSIXError(.EIO) }
        for fd in fds {
            _ = fcntl(fd,F_SETFD,FD_CLOEXEC)
            _ = fcntl(fd,F_SETNOSIGPIPE,1)
        }
        let parent = FileHandle(fileDescriptor:fds[0],closeOnDealloc:true)
        let child = FileHandle(fileDescriptor:fds[1],closeOnDealloc:true)
        defer { try? child.close() }
        process.standardError = child
        try process.run()
        DispatchQueue.global(qos:.utility).async {
            let writer = NSLock()
            defer {
                writer.lock()
                try? parent.close()
                writer.unlock()
            }
            var buffer = Data()
            var chunk = [UInt8](repeating:0,count:65536)
            while true {
                let count = Darwin.read(parent.fileDescriptor,&chunk,chunk.count)
                if count < 0 && errno == EINTR { continue }
                guard count > 0 else { return }
                buffer.append(contentsOf:chunk.prefix(count))
                while let newline = buffer.firstIndex(of:10) {
                    let data = Data(buffer[..<newline])
                    buffer.removeSubrange(...newline)
                    guard data.count <= 4_100_000,
                          let envelope = try? JSONSerialization.jsonObject(with:data) as? [String:Any] else { return }
                    if envelope["event"] as? String == "latencyReady" {
                        latencyReady()
                        continue
                    }
                    guard let id = envelope["id"] as? Int, let body = envelope["body"] as? [String:Any] else { return }
                    DispatchQueue.global(qos:.utility).async {
                        let result = request(body)
                        var response = jsonData(["id":id, "body":result])
                        response.append(10)
                        writer.lock()
                        defer { writer.unlock() }
                        try? parent.write(contentsOf:response)
                    }
                }
                if buffer.count > 4_100_000 { return }
            }
        }
    }
}
