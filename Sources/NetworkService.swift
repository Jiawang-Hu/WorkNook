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
              [Service.helper,Service.worker].allSatisfy(FileManager.default.isExecutableFile(atPath:))
        else { return nil }
        return arguments[3]
    }

    static var installed: Bool { installedVersion == Service.version }
    static var needsUpdate: Bool { installedVersion.map { $0 != Service.version } ?? false }

    static func install() -> String {
        #if TESTING
        return "测试版本不会安装系统网络服务。"
        #else
        guard !installed else { return "" }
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
        task.arguments = ["-e","on run argv",
                          "-e",#"set cmd to "/bin/sh -c " & quoted form of item 1 of argv & " worknook " & quoted form of item 2 of argv & " " & quoted form of item 3 of argv & " " & quoted form of item 4 of argv"#,
                          "-e",#"do shell script cmd with prompt "WorkNook 需要安装网络服务，用于系统级连接和时区切换。安装后可重复使用。" with administrator privileges"#,
                          "-e","end run",script,helper.deletingLastPathComponent().path,NookSigning.requirement(Service.label),String(getuid())]
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        do { try task.run(); task.waitUntilExit() } catch { return "无法请求安装网络服务。" }
        guard task.terminationStatus == 0, installed else { return "网络服务安装已取消或失败，未启动系统连接。" }
        return request(Data(#"{"operation":"status"}"#.utf8))
        #endif
    }

    private final class Reply: @unchecked Sendable {
        private let lock = NSLock()
        private let ready = DispatchSemaphore(value:0)
        private var message: String?

        func finish(_ result:String) {
            lock.lock()
            defer { lock.unlock() }
            if message == nil { message = result; ready.signal() }
        }

        func wait() -> String {
            guard ready.wait(timeout:.now() + 20) == .success else { return "网络服务响应超时。" }
            lock.lock()
            defer { lock.unlock() }
            return message ?? "网络服务未响应。"
        }
    }

    private static func request(_ data: Data) -> String {
        #if TESTING
        return "测试版本不会安装网络服务。"
        #else
        let version = installedVersion
        let operation = (try? JSONSerialization.jsonObject(with:data) as? [String:Any])?["operation"] as? String
        // The first service version can still restore the user's saved time
        // zone, but new tunnels must launch the updated rule generator.
        guard version == Service.version || (version == "1" && ["timezone","status"].contains(operation ?? "")) else {
            return version == nil ? "请先在「设置」的「静态出口设置」中安装网络服务。" : "请先在「设置」的「静态出口设置」中更新网络服务。"
        }
        let connection = NSXPCConnection(machServiceName:Service.label,options:.privileged)
        connection.setCodeSigningRequirement(NookSigning.requirement(Service.label))
        connection.remoteObjectInterface = NSXPCInterface(with:WorkNookNetworkProtocol.self)
        let reply = Reply()
        let unavailable = "无法联系 WorkNook 网络服务，请重新打开 WorkNook 后重试。"
        connection.invalidationHandler = { reply.finish(unavailable) }
        connection.interruptionHandler = { reply.finish(unavailable) }
        connection.resume()
        defer { connection.invalidate() }
        guard let proxy = connection.remoteObjectProxyWithErrorHandler({ _ in reply.finish(unavailable) }) as? WorkNookNetworkProtocol else { return unavailable }
        proxy.perform(data,reply:reply.finish)
        return reply.wait()
        #endif
    }

    // Only the native component gets this socket. Web content has no XPC or
    // file-descriptor access. fd 2 is reserved for the private request channel.
    static func launch(_ process:Process) throws {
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
        process.arguments = (process.arguments ?? []) + ["-network-bridge"]
        try process.run()
        DispatchQueue.global(qos:.utility).async {
            defer { try? parent.close() }
            var buffer = Data()
            do {
                var chunk = [UInt8](repeating:0,count:8192)
                while true {
                    let count = Darwin.read(parent.fileDescriptor,&chunk,8192)
                    if count < 0 && errno == EINTR { continue }
                    guard count > 0 else { return }
                    buffer.append(contentsOf:chunk.prefix(count))
                    if buffer.count > 8192 { return }
                    guard buffer.last == 10 else { continue }
                    let message = request(buffer)
                    var response = try JSONSerialization.data(withJSONObject:["error":message])
                    response.append(10)
                    try parent.write(contentsOf:response)
                    buffer.removeAll(keepingCapacity:true)
                }
            } catch { return }
        }
    }
}
